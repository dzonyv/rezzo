/**
 * What the page may ask of project files: only the files the user chose,
 * and only projects naming files the app gave it. The page here is one
 * that asks for more than it should.
 */
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ImageAsset } from '../shared/assets.ts';
import { newProject, serializeProject, type Project } from '../shared/project.ts';

let dir: string;
/** What the next open or save dialog answers. */
let picked: string | null = null;
vi.mock('electron', () => ({
  app: { getPath: () => path.join(dir, 'profile'), getLocale: () => 'en-US' },
  dialog: {
    showOpenDialog: async () => ({ canceled: picked === null, filePaths: picked ? [picked] : [] }),
    showSaveDialog: async () => ({ canceled: picked === null, filePath: picked ?? undefined }),
  },
  protocol: {},
}));

type Files = typeof import('./project-files.ts');
type Media = typeof import('./media-protocol.ts');
let files: Files;
let media: Media;
const win = {} as Parameters<Files['chooseProjectToOpen']>[0];

const image = (file: string): ImageAsset => ({
  id: crypto.randomUUID(),
  kind: 'image',
  path: file,
  name: path.basename(file),
  size: 1,
  fingerprint: 'c'.repeat(64),
  width: 10,
  height: 10,
});
const withAsset = (file: string): Project => ({ ...newProject('p'), assets: [image(file)] });

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'rezzo-projects-'));
  // Electron makes the profile folder itself.
  await mkdir(path.join(dir, 'profile'));
  picked = null;
  // A fresh main process each time: nothing chosen, nothing known.
  vi.resetModules();
  files = await import('./project-files.ts');
  media = await import('./media-protocol.ts');
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('project files', () => {
  it('keeps recovery separate across Save As, including a legacy copy with the same id', async () => {
    const project = newProject('episode');
    const a = path.join(dir, 'a.rezzo');
    const b = path.join(dir, 'b.rezzo');
    for (const file of [a, b]) {
      picked = file;
      await files.chooseWhereToSave(win, project.name);
    }
    await files.autosave(project, null);
    await files.saveProject(project, a, null);
    expect(await files.recoveredProjects()).toEqual([]);
    await files.autosave(project, a);
    await files.saveProject(project, b, a);
    expect(await files.recoveredProjects()).toEqual([]);

    const legacy = path.join(dir, 'profile', 'recovery', `${project.id}.json`);
    await writeFile(legacy, JSON.stringify({ filePath: b, pathChecked: true, savedAt: '2025-01-01', project }));
    await files.autosave(project, a);
    expect(await files.recoveredProjects()).toHaveLength(2);
    await files.saveProject(project, a);
    expect(await files.recoveredProjects()).toMatchObject([{ filePath: b }]);
    await files.autosave({ ...project, name: 'new B' }, b);
    await files.autosave(project, a);
    await files.discardRecovery(project.id, a.toUpperCase());
    expect(await files.recoveredProjects()).toMatchObject([{ filePath: b, project: { name: 'new B' } }]);
    await files.saveProject(project, b);
    expect(await files.recoveredProjects()).toEqual([]);
  });

  it('saves where the user chose, and opens that file again', async () => {
    picked = path.join(dir, 'a.rezzo');
    const target = (await files.chooseWhereToSave(win, 'a'))!;
    const project = newProject('a');
    expect(await files.saveProject(project, target)).toEqual({ ok: true, path: target });
    expect(await files.openProject(target)).toMatchObject({ ok: true, project: { id: project.id } });
  });

  it('hands the page full paths, which it compares by', async () => {
    const full = path.join(dir, 'a.rezzo');
    picked = `${dir}/sub/../a.rezzo`;
    const target = (await files.chooseWhereToSave(win, 'a'))!;
    const project = newProject('a');
    expect(await files.saveProject(project, target)).toEqual({ ok: true, path: full });
    expect(await files.openProject(target)).toMatchObject({ ok: true, path: full });
    await files.autosave(project, target);
    expect(await files.recoveredProjects()).toMatchObject([{ filePath: full }]);
    // Another spelling is the same copy.
    await files.discardRecovery(project.id, full.toUpperCase());
    expect(await files.recoveredProjects()).toEqual([]);
  });

  it('reads a file that is being saved only once that is done, however its path is spelled', async () => {
    const file = path.join(dir, 'a.rezzo');
    picked = file;
    await files.chooseWhereToSave(win, 'a');
    const project = newProject('old');
    await files.saveProject(project, file);
    const saving = files.saveProject({ ...project, name: 'new' }, file);
    const opened = files.openProject(path.join(dir, 'x', '..', 'A.REZZO'));
    expect(await opened).toMatchObject({ ok: true, project: { name: 'new' } });
    expect(await saving).toMatchObject({ ok: true });
    // One that fails doesn't hold up the next read.
    await expect(files.saveProject({ nonsense: true }, file)).rejects.toThrow();
    expect(await files.openProject(file)).toMatchObject({ ok: true, project: { name: 'new' } });
  });

  it('knows when everything being saved is in its file, also when one save fails', async () => {
    await files.savesWritten();
    const a = path.join(dir, 'a.rezzo');
    const gone = path.join(dir, 'no-such-folder', 'b.rezzo');
    for (picked of [a, gone]) await files.chooseWhereToSave(win, 'x');
    const failing = files.saveProject(newProject('b'), gone);
    void files.saveProject(newProject('a'), a);
    await files.savesWritten();
    expect(JSON.parse(await readFile(a, 'utf8'))).toMatchObject({ name: 'a' });
    expect(await failing).toMatchObject({ ok: false, error: 'write-failed' });
  });

  it('opens a recent project after a restart', async () => {
    picked = path.join(dir, 'a.rezzo');
    await files.saveProject(newProject('a'), (await files.chooseWhereToSave(win, 'a'))!);
    vi.resetModules();
    files = await import('./project-files.ts');
    expect(await files.openProject(picked)).toMatchObject({ ok: true });
  });

  it("saves and opens although the recent list can't be written, and says so in the log", async () => {
    // A folder in the way of recent.json.
    await mkdir(path.join(dir, 'profile', 'recent.json'));
    picked = path.join(dir, 'a.rezzo');
    const target = (await files.chooseWhereToSave(win, 'a'))!;
    const project = newProject('a');
    await files.autosave(project, target);
    expect(await files.saveProject(project, target)).toEqual({ ok: true, path: target });
    expect(JSON.parse(await readFile(target, 'utf8'))).toMatchObject({ id: project.id });
    // Saved work isn't offered again after a restart.
    expect(await files.recoveredProjects()).toEqual([]);
    expect(await files.openProject(target)).toMatchObject({ ok: true, project: { id: project.id } });
    expect(await readFile(path.join(dir, 'profile', 'logs', 'rezzo.log'), 'utf8')).toMatch(/warn {2}\[recent projects\] .+ E[A-Z]+/);
  });

  it("saves although the recovery copy can't be removed, and says so in the log", async () => {
    picked = path.join(dir, 'a.rezzo');
    const target = (await files.chooseWhereToSave(win, 'a'))!;
    const project = newProject('a');
    await files.autosave(project, target);
    // A folder in place of the copy: removing a file fails there.
    const recovery = path.join(dir, 'profile', 'recovery');
    const copy = path.join(recovery, (await readdir(recovery))[0]!);
    await rm(copy);
    await mkdir(copy);
    expect(await files.saveProject(project, target)).toEqual({ ok: true, path: target });
    expect(JSON.parse(await readFile(target, 'utf8'))).toMatchObject({ id: project.id });
    expect(await readFile(path.join(dir, 'profile', 'logs', 'rezzo.log'), 'utf8')).toMatch(/warn {2}\[recovery\] /);
    // The page asks again on its own, and hears whether it worked.
    await expect(files.discardRecovery(project.id, target)).rejects.toThrow();
  });

  it('refuses to open or save a path nobody chose', async () => {
    const file = path.join(dir, 'elsewhere.rezzo');
    await writeFile(file, serializeProject(newProject('x')));
    await expect(files.openProject(file)).rejects.toThrow('user chose');
    await expect(files.saveProject(newProject('x'), file)).rejects.toThrow('user chose');
    await expect(files.autosave(newProject('x'), file)).rejects.toThrow('user chose');
  });

  it("refuses to write a project naming a file the app never gave the page, so opening it can't hand that file out", async () => {
    const secret = path.join(dir, 'secret.png');
    picked = path.join(dir, 'a.rezzo');
    const target = (await files.chooseWhereToSave(win, 'a'))!;
    await expect(files.saveProject(withAsset(secret), target)).rejects.toThrow('never opened');
    await expect(files.autosave(withAsset(secret), null)).rejects.toThrow('never opened');
    expect(await files.recoveredProjects()).toEqual([]);
    expect(() => media.assetUrl(secret)).toThrow();
  });

  it('writes a project naming files that were picked, or that came with a project it opened', async () => {
    const logo = path.join(dir, 'logo.png');
    picked = path.join(dir, 'a.rezzo');
    const target = (await files.chooseWhereToSave(win, 'a'))!;
    media.rememberAsset(logo);
    const project = withAsset(logo);
    expect(await files.saveProject(project, target)).toMatchObject({ ok: true });

    // After a restart the file is known again from the project itself.
    vi.resetModules();
    files = await import('./project-files.ts');
    media = await import('./media-protocol.ts');
    expect(await files.openProject(target)).toMatchObject({ ok: true });
    expect(media.assetUrl(logo)).toContain('rezzo-media://');
    expect(await files.saveProject(project, target)).toMatchObject({ ok: true });
    await files.autosave(project, target);
    expect(await files.recoveredProjects()).toMatchObject([{ filePath: target }]);
  });

  it("doesn't let a recovery copy from an older version name the file to save over", async () => {
    const project = newProject('old');
    const elsewhere = path.join(dir, 'elsewhere.rezzo');
    await mkdir(path.join(dir, 'profile', 'recovery'));
    await writeFile(path.join(dir, 'profile', 'recovery', `${project.id}.json`), JSON.stringify({ filePath: elsewhere, savedAt: new Date().toISOString(), project }));
    expect(await files.recoveredProjects()).toMatchObject([{ filePath: null, project: { id: project.id } }]);
    await expect(files.saveProject(project, elsewhere)).rejects.toThrow('user chose');
  });

  it("doesn't hand out a layer's file that isn't named like one of its kind, but keeps it in the project", async () => {
    const odd = path.join(dir, 'passwords.txt');
    picked = path.join(dir, 'handmade.rezzo');
    await writeFile(picked, serializeProject(withAsset(odd)));
    const opened = await files.openProject((await files.chooseProjectToOpen(win))!);
    expect(opened.ok).toBe(true);
    expect(() => media.assetUrl(odd)).toThrow();
    // Saving the project as it was opened still works.
    if (opened.ok) expect(await files.saveProject(opened.project, picked)).toMatchObject({ ok: true });
  });
});
