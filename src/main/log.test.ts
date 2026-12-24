import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let dir: string;
vi.mock('electron', () => ({ app: { getPath: () => dir }, shell: {} }));

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'rezzo-log-'));
  vi.resetModules();
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const lines = async () => (await readFile(path.join(dir, 'logs', 'rezzo.log'), 'utf8')).trim().split('\n');

describe('log', () => {
  it('writes a line with when, how bad and where from, a longer message indented under it', async () => {
    const { formatLine } = await import('./log.ts');
    expect(formatLine(new Date('2026-11-18T10:00:00Z'), 'warn', 'page', 'one\r\ntwo')).toBe('2026-11-18T10:00:00.000Z warn  [page] one\n    two\n');
    expect(formatLine(new Date(0), 'error', 'x', 'a'.repeat(5000)).length).toBeLessThan(4100);
  });

  it('appends to rezzo.log, and starts over past a megabyte, keeping the last one', async () => {
    const logs = path.join(dir, 'logs');
    await mkdir(logs);
    await writeFile(path.join(logs, 'rezzo.log'), 'x'.repeat(1_000_001));
    const { log } = await import('./log.ts');
    log('error', 'export', 'it failed');
    expect(await readFile(path.join(logs, 'rezzo.log'), 'utf8')).toMatch(/error \[export\] it failed\n$/);
    expect((await stat(path.join(logs, 'rezzo.old.log'))).size).toBe(1_000_001);
    log('info', 'app', 'again');
    expect(await lines()).toHaveLength(2);
  });

  it('writes a line that repeats once, with how many times it came', async () => {
    const { log } = await import('./log.ts');
    for (let i = 0; i < 5; i++) log('warn', 'page', 'same thing');
    log('error', 'export', 'something else');
    const written = await lines();
    expect(written).toHaveLength(3);
    expect(written[1]).toMatch(/info {2}\[log\] the line above came 4 more time\(s\)$/);
    expect(written[2]).toMatch(/error \[export\] something else$/);
  });

  it('leaves out lines past twenty a second, and says how many', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-11-18T10:00:00.100Z'));
      const { log } = await import('./log.ts');
      for (let i = 0; i < 30; i++) log('warn', 'page', `frame ${i}`);
      vi.setSystemTime(new Date('2026-11-18T10:00:01.100Z'));
      log('warn', 'page', 'later');
      const written = await lines();
      expect(written).toHaveLength(22);
      expect(written[20]).toMatch(/\[log\] 10 line\(s\) left out, too many at once$/);
      expect(written[21]).toMatch(/later$/);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps writing when the old file can't be replaced", async () => {
    const logs = path.join(dir, 'logs');
    // A folder with something in it where rezzo.old.log would go: the rename fails.
    await mkdir(path.join(logs, 'rezzo.old.log'), { recursive: true });
    await writeFile(path.join(logs, 'rezzo.old.log', 'x'), 'x');
    await writeFile(path.join(logs, 'rezzo.log'), 'x'.repeat(1_000_001));
    const { log } = await import('./log.ts');
    log('error', 'export', 'first');
    log('error', 'export', 'second');
    expect(await readFile(path.join(logs, 'rezzo.log'), 'utf8')).toMatch(/first\n.*second\n$/);
  });

  it('leaves the paths out of what it writes, whatever the message is cut to', async () => {
    const { errorText, log } = await import('./log.ts');
    const error = new Error("ENOENT: no such file or directory, open 'C:\\Tajni Šećer\\a.mp4'");
    log('error', 'export', errorText(error));
    log('error', 'page', `${'a '.repeat(1990)}C:\\Tajni Šećer\\${'b'.repeat(100)}.mp4`);
    const text = await readFile(path.join(dir, 'logs', 'rezzo.log'), 'utf8');
    expect(text).toContain("ENOENT: no such file or directory, open '[path].mp4'");
    // The stack still says where in the app it happened.
    expect(text).toMatch(/\[app\]\\src\\main\\log\.test\.ts:\d+:\d+/);
    expect(text).not.toMatch(/Tajni|bbb/);
  });

  it('leaves out the rest of a path that a runaway message is cut in the middle of', async () => {
    const { log } = await import('./log.ts');
    const end = `" open 'C:\\Video\\Smiths' Tajni`;
    log('error', 'page', `"C:\\${'a'.repeat(40_000 - 4 - end.length)}${end} Gost.mp4'`);
    const [line] = await lines();
    expect(line).toContain('open');
    expect(line).not.toMatch(/Tajni|Gost/);
  });

  it('takes a runaway message without holding things up', async () => {
    const { log } = await import('./log.ts');
    const started = performance.now();
    log('error', 'page', `C:\\${'Tajni gost '.repeat(3_000_000)}`);
    expect(performance.now() - started).toBeLessThan(1000);
    expect((await lines())[0]).toMatch(/\[page\] \[path\]…$/);
  });

  it('goes over the files of older versions once, and keeps the rest of them', async () => {
    const logs = path.join(dir, 'logs');
    await mkdir(logs);
    const line = (file: string) => `2026-11-18T10:00:00.000Z error [export] ffmpeg.exe exited with 1: ${file}: No such file or directory\n`;
    for (const name of ['rezzo.log', 'rezzo.old.log']) await writeFile(path.join(logs, name), line('D:\\Tajni gost\\a.mp4'));
    const { log } = await import('./log.ts');
    log('info', 'app', 'started');
    expect(await readFile(path.join(logs, 'rezzo.old.log'), 'utf8')).toBe(line('[path].mp4'));
    const text = await readFile(path.join(logs, 'rezzo.log'), 'utf8');
    expect(text.startsWith(line('[path].mp4'))).toBe(true);
    expect(text).toMatch(/info {2}\[app\] started\n$/);
    expect((await readdir(logs)).sort()).toEqual(['rezzo.log', 'rezzo.old.log']);
  });

  it("says so when an older file can't be gone over, and goes on writing", async () => {
    const logs = path.join(dir, 'logs');
    // A folder where the rewritten copy would go.
    await mkdir(path.join(logs, 'rezzo.old.log.tmp'), { recursive: true });
    await writeFile(path.join(logs, 'rezzo.old.log'), 'D:\\Tajni gost\\a.mp4');
    const { log } = await import('./log.ts');
    log('info', 'app', 'started');
    const written = await lines();
    expect(written[0]).toMatch(/warn {2}\[log\] rezzo\.old\.log may still have file paths in it: E[A-Z]+$/);
    expect(written[1]).toMatch(/started$/);
  });

  it('tells a cancel from a failure', async () => {
    const { isCancel } = await import('./log.ts');
    expect(isCancel(Object.assign(new Error('stopped'), { code: 'cancelled' }))).toBe(true);
    expect(isCancel(new DOMException('aborted', 'AbortError'))).toBe(true);
    expect(isCancel(new Error('ffmpeg exited with 1'))).toBe(false);
    expect(isCancel(null)).toBe(false);
  });
});
