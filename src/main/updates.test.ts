import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let dir: string;
const fetch = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
vi.mock('electron', () => ({
  app: { getPath: () => dir, getLocale: () => 'en-US' },
  net: { fetch: (url: string, init?: RequestInit) => fetch(url, init) },
}));

const answer = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status }));
const newer = { tag_name: 'v99.0.0', draft: false, prerelease: false };

/** A fresh start of the app: modules loaded again, files kept. */
async function start(updateCheck: 'ask' | 'on' | 'off' = 'on') {
  vi.resetModules();
  await writeFile(path.join(dir, 'settings.json'), JSON.stringify({ uiLanguage: 'en', updateCheck }));
  return import('./updates.ts');
}

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'rezzo-updates-'));
  fetch.mockReset();
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('update check', () => {
  it('asks nobody until the user says yes', async () => {
    fetch.mockImplementation(() => answer(newer));
    for (const check of ['ask', 'off'] as const) expect(await (await start(check)).newVersion()).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('offers a newer release and asks GitHub once a day', async () => {
    fetch.mockImplementation(() => answer(newer));
    const updates = await start();
    const offer = { version: '99.0.0', url: 'https://github.com/dzonyv/rezzo/releases/tag/v99.0.0' };
    expect(await updates.newVersion()).toEqual(offer);
    expect(await updates.newVersion()).toEqual(offer);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0]![0]).toBe('https://api.github.com/repos/dzonyv/rezzo/releases/latest');
    // Started again the same day: the answer is remembered, GitHub isn't asked.
    expect(await (await start()).newVersion()).toEqual(offer);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('asks again when the last answer is a day old', async () => {
    const yesterday = new Date(Date.now() - 25 * 3600_000).toISOString();
    await writeFile(path.join(dir, 'update-check.json'), JSON.stringify({ checkedAt: yesterday, latest: null, dismissed: null }));
    fetch.mockImplementation(() => answer(newer));
    expect(await (await start()).newVersion()).toMatchObject({ version: '99.0.0' });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('stays quiet when the check fails, and writes it to the log', async () => {
    fetch.mockImplementationOnce(() => Promise.reject(new TypeError('net::ERR_INTERNET_DISCONNECTED')));
    const offline = await start();
    expect(await offline.newVersion()).toBeNull();
    // Back online in the same run: the next visit to the home screen asks again.
    fetch.mockImplementationOnce(() => answer(newer));
    expect(await offline.newVersion()).toMatchObject({ version: '99.0.0' });
    await rm(path.join(dir, 'update-check.json'));
    fetch.mockImplementationOnce(() => answer({ message: 'API rate limit exceeded' }, 403));
    expect(await (await start()).newVersion()).toBeNull();
    const logged = await readFile(path.join(dir, 'logs', 'rezzo.log'), 'utf8');
    expect(logged).toContain('ERR_INTERNET_DISCONNECTED');
    expect(logged).toContain('HTTP 403');
    // A failed check isn't counted as one: the next start tries again.
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('offers nothing for a prerelease or the same version', async () => {
    fetch.mockImplementationOnce(() => answer({ ...newer, tag_name: 'models-voice-embeddings-1', prerelease: true }));
    expect(await (await start()).newVersion()).toBeNull();
    await rm(path.join(dir, 'update-check.json'));
    const { version } = JSON.parse(await readFile('package.json', 'utf8')) as { version: string };
    fetch.mockImplementationOnce(() => answer({ ...newer, tag_name: `v${version}` }));
    expect(await (await start()).newVersion()).toBeNull();
  });

  it('keeps a dismissed version hidden across starts', async () => {
    fetch.mockImplementation(() => answer(newer));
    const updates = await start();
    expect(await updates.newVersion()).not.toBeNull();
    await updates.dismissVersion('99.0.0');
    expect(await updates.newVersion()).toBeNull();
    expect(await (await start()).newVersion()).toBeNull();
  });

  it('ignores a damaged file', async () => {
    await writeFile(path.join(dir, 'update-check.json'), '{"latest": {"version": "99.0.0", "url": "https://evil.example/"}}');
    fetch.mockImplementation(() => answer({ ...newer, tag_name: 'v0.0.1' }));
    expect(await (await start()).newVersion()).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
