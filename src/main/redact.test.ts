import { describe, expect, it } from 'vitest';
import { redactPaths } from './redact.ts';

/** Made-up names; none of them may be left in the text. */
const LEAKS = /Tajni|Gost|Šećer|Ćirić|klijent|nas01|Korisnik/iu;

describe('redactPaths', () => {
  it.each([
    // Node: quoted, spaces, letters outside ASCII, two paths on a line.
    ["ENOENT: no such file or directory, open 'C:\\Users\\Korisnik\\Tajni Šećer\\ep 1.rezzo'", "ENOENT: no such file or directory, open '[path].rezzo'"],
    ["EPERM: operation not permitted, rename 'D:\\Tajni gost\\a.mp4.12.3.tmp' -> 'D:\\Tajni gost\\a.mp4'", "EPERM: operation not permitted, rename '[path].tmp' -> '[path].mp4'"],
    ["ENOENT: mkdir 'C:\\Tajni Gost'", "ENOENT: mkdir '[path]'"],
    // No quotes, with the code after the path.
    ['Error: spawn C:\\Tajni gost\\ffmpeg.exe ENOENT\n    at x', 'Error: spawn [path].exe ENOENT\n    at x'],
    ['spawn C:\\Klijent\\Tajni EMINA', 'spawn [path]'],
    // Apostrophes, dots and brackets in names.
    ["open 'C:\\Gost's videos\\Dr.Gost (1).mp4' failed", "open '[path].mp4' failed"],
    ["open 'C:\\a\\Tajni' Gost\\x.mp4'", "open '[path].mp4'"],
    ["scandir 'C:\\a\\Dr.Gost'", "scandir '[path]'"],
    // FFmpeg: no quotes, the message after a colon; forward slashes.
    ['[in#0 @ 000001f0] Error opening input: C:\\Tajni folder\\Ćirić ep. 2.mp4: No such file or directory', '[in#0 @ 000001f0] Error opening input: [path].mp4: No such file or directory'],
    ['Error opening output file D:/Tajni folder/out.mp4.\nError opening output files: No such file or directory', 'Error opening output file [path].mp4.\nError opening output files: No such file or directory'],
    ["Output #0, mp4, to 'D:/Tajni/Gost.mp4':", "Output #0, mp4, to '[path].mp4':"],
    // A list, and a path the line ends in the middle of.
    ['never opened: C:\\Tajni a\\x.png, D:\\Gost.png', 'never opened: [path].png, [path].png'],
    ["open 'C:\\Tajni\\Gost's vid…", "open '[path]…"],
    // Cut off before the closing quote, so the last one there is may be an apostrophe.
    ["open 'C:\\Video\\Smiths' Tajni Gost.mp…", "open '[path]…"],
    ["open 'C:\\Video\\Smiths' Tajni Gost.mp…\n2026 warn", "open '[path]…\n2026 warn"],
    ["rename 'C:\\Gost\\a.mp4' -> 'D:\\Smiths' Tajni…", "rename '[path].mp4' -> '[path]…"],
    ["open 'C:\\Tajni\\Gost.mp4'…", "open '[path].mp4'…"],
    // Network shares, long-path prefixes.
    ['\\\\nas01\\Tajni klijent\\ep.mov: Permission denied', '[path].mov: Permission denied'],
    ["open '\\\\?\\UNC\\nas01\\Tajni\\ep.mov'", "open '[path].mov'"],
    ["open '\\\\?\\C:\\Tajni gost\\ep.mov'", "open '[path].mov'"],
    ['//nas01/Tajni/ep.mov: Permission denied', '[path].mov: Permission denied'],
    // Windows takes either slash, also mixed.
    ['\\\\nas01/Tajni/Gost.mp4: gone', '[path].mp4: gone'],
    ['//nas01\\Tajni\\Gost.mp4: gone', '[path].mp4: gone'],
    // WebDAV as Windows writes it, and a volume without a letter.
    ['\\\\files.gost.example@SSL\\DavWWWRoot\\Klijent\\Interview.mp4: gone', '[path].mp4: gone'],
    ["open '\\\\files.gost.example@SSL@8443\\DavWWWRoot\\Klijent\\Interview.mp4'", "open '[path].mp4'"],
    ['//files.gost.example@SSL/DavWWWRoot/Klijent/Interview.mp4: gone', '[path].mp4: gone'],
    ['"\\\\\\\\files.gost.example@8080\\\\DavWWWRoot\\\\Klijent\\\\Interview.mp4"', '"[path].mp4"'],
    ["open '\\\\?\\Volume{0a1b-2c}\\Tajni\\x.mp4'", "open '[path].mp4'"],
    // URLs.
    ['at file:///C:/Users/Korisnik/Tajni%20gost/%C5%A0e%C4%87er/x.mjs:12:3', 'at file:///[path].mjs:12:3'],
    ['at file:///C:/Users/Korisnik/Tajni gost/x.mjs:12:3', 'at file:///[path].mjs:12:3'],
    ['load file://nas01/Tajni/x.mp4', 'load file:[path].mp4'],
    ['GET rezzo-media://file/?path=C%3A%5CTajni%20gost%5C%C5%A0e%C4%87er.mp4 404 (index.js:3)', 'GET rezzo-media://file/?path=[path].mp4 404 (index.js:3)'],
    ['GET rezzo-media://file/?path=%5C%5Cnas01%5CTajni%5Cx.mp4 404', 'GET rezzo-media://file/?path=[path].mp4 404'],
    ['GET rezzo-media://file/?path=%2F%2Fnas01%2FTajni%2FGost.mp4 404', 'GET rezzo-media://file/?path=[path].mp4 404'],
    ['GET rezzo-media://file/?path=%5C%5Cnas01%2FTajni%2FGost.mp4 404', 'GET rezzo-media://file/?path=[path].mp4 404'],
    ['load file%3A%2F%2Fnas01%2FTajni%2FGost.mp4', 'load file%3A[path].mp4'],
    // Text inside JSON: doubled backslashes, an escaped line break right before the drive.
    ['{"path":"C:\\\\Tajni gost\\\\x.png","line":"a\\nC:\\\\Tajni\\\\y.png"}', '{"path":"[path].png","line":"a\\n[path].png"}'],
  ])('%s', (text, expected) => {
    const out = redactPaths(text);
    expect(out).toBe(expected);
    expect(out).not.toMatch(LEAKS);
    // The log is gone over again at the next start.
    expect(redactPaths(out)).toBe(out);
  });

  it.each([
    'net::ERR_CONNECTION_RESET https://github.com/dzonyv/rezzo/releases and http://127.0.0.1:5173/src/main.tsx',
    'Rezzo 0.1.1, Electron 45.1.0, Windows_NT 10.0.26300 x64',
    'ANGLE (NVIDIA, NVIDIA GeForce GTX 1660 (0x00002184) Direct3D11 vs_5_0 ps_5_0, D3D11), driver 32.0.15.9000',
    'rendered 3/4 of the frames at 12:30:05, ratio 9:16 and/or 1:1',
    'at node:internal/fs/promises:633:25',
    'left 0a1b2c.mp4 for the next clean-up: EBUSY',
    'speed=1.2x // done',
    'GET https://example.com/?next=https%3A%2F%2Fexample.com%2Fa 404',
    'GET https://example.com/search?q=100%2F%2F2 404',
    'GET https://example.com/search?term=%2F%2F 404',
  ])('leaves alone: %s', (text) => expect(redactPaths(text)).toBe(text));

  describe("the app's own files", () => {
    const roots = ['C:\\Users\\Korisnik\\Tajni apps\\Rezzo\\resources'];
    it.each([
      ['    at open (C:\\Users\\Korisnik\\Tajni apps\\Rezzo\\resources\\app.asar\\out\\main\\index.js:12:3)', '    at open ([app]\\app.asar\\out\\main\\index.js:12:3)'],
      ['at file:///c:/Users/Korisnik/Tajni%20apps/Rezzo/resources/app.asar/out/main/index.js:12:3', 'at file:///[app]\\app.asar\\out\\main\\index.js:12:3'],
      ['spawn C:\\Users\\Korisnik\\Tajni apps\\Rezzo\\resources\\tools\\ffmpeg\\bin\\ffmpeg.exe ENOENT', 'spawn [app]\\tools\\ffmpeg\\bin\\ffmpeg.exe ENOENT'],
      ['"C:\\\\Users\\\\Korisnik\\\\Tajni apps\\\\Rezzo\\\\resources\\\\tools"', '"[app]\\tools"'],
      // Another path on the same line isn't the app's.
      ['spawn C:\\Users\\Korisnik\\Tajni apps\\Rezzo\\resources\\ffmpeg.exe -i \\\\nas01\\Tajni\\Gost.mp4', 'spawn [app]\\ffmpeg.exe -i [path].mp4'],
      ["C:\\Users\\Korisnik\\Tajni apps\\Rezzo\\resources\\ffmpeg.exe -i '\\\\?\\UNC\\nas01\\Tajni\\Gost.mp4'", "[app]\\ffmpeg.exe -i '[path].mp4'"],
      ['C:\\Users\\Korisnik\\Tajni apps\\Rezzo\\resources\\ffmpeg.exe -i //nas01/Tajni/Gost.mp4 -y D:\\Gost\\b.mp4', '[app]\\ffmpeg.exe -i [path].mp4 [path].mp4'],
      ['C:\\Users\\Korisnik\\Tajni apps\\Rezzo\\resources\\ffmpeg.exe -i \\\\gost@SSL@443\\DavWWWRoot\\x.mp4', '[app]\\ffmpeg.exe -i [path].mp4'],
      ['C:\\Users\\Korisnik\\Tajni apps\\Rezzo\\resources\\ffmpeg.exe -i \\\\?\\D:\\Tajni\\Gost.mp4', '[app]\\ffmpeg.exe -i [path].mp4'],
      ['C:\\Users\\Korisnik\\Tajni apps\\Rezzo\\resources\\ffmpeg.exe path=C%3A%5CTajni%5CGost.mp4', '[app]\\ffmpeg.exe path=[path].mp4'],
      ['"C:\\\\Users\\\\Korisnik\\\\Tajni apps\\\\Rezzo\\\\resources\\\\x.exe \\\\\\\\nas01\\\\Tajni\\\\Gost.mp4"', '"[app]\\x.exe [path].mp4"'],
      // Next to it, or out of it again.
      ['C:\\Users\\Korisnik\\Tajni apps\\Rezzo\\resources Gost\\x.js:1', '[path].js:1'],
      ['C:\\Users\\Korisnik\\Tajni apps\\Rezzo\\resources\\..\\Gost\\x.js:1', '[path].js:1'],
    ])('%s', (text, expected) => {
      const out = redactPaths(text, roots);
      expect(out).toBe(expected);
      expect(redactPaths(out, roots)).toBe(out);
    });
  });

  it('is quick with long text', () => {
    const line = "at open 'C:\\Tajni gost\\a b c\\x.mp4' (index.js:1:2) https://example.com/a/b ";
    const started = performance.now();
    expect(redactPaths(line.repeat(15_000))).not.toMatch(LEAKS);
    expect(redactPaths('\\'.repeat(50_000) + 'a:'.repeat(50_000))).toBeTruthy();
    expect(performance.now() - started).toBeLessThan(2000);
  });

  it.each([
    ['dots inside a name', `C:\\${'.'.repeat(40_000)}end`],
    ['spaces inside a name', `C:\\${' '.repeat(40_000)}end`],
    ['quotes before a folder', `'C:\\${"'a".repeat(20_000)}\\x`],
  ])('is quick with a message full of %s', (_, text) => {
    const started = performance.now();
    expect(redactPaths(text)).toMatch(/^'?\[path\]$/);
    expect(performance.now() - started).toBeLessThan(300);
  });
});
