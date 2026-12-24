/**
 * The transcript view and the player, without running whisper: the test
 * writes a made-up transcript into a saved project and opens it.
 */
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { ElectronApplication, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Segment } from '../src/shared/project.ts';
import { answerOpenDialog, launchApp, makeTestVideo, removeDir, saveAndClose, stopApp } from './helpers.ts';

let dir: string;
let app: ElectronApplication | undefined;
let page: Page;

/** Words spaced 0.5 s apart starting at `start`. */
function segment(start: number, text: string): Segment {
  const words = text.split(' ').map((t, i) => ({ text: t, start: start + i * 0.5, end: start + i * 0.5 + 0.4, p: t === 'najbolji.' ? 0.2 : 0.95 }));
  return { start, end: words.at(-1)!.end, words };
}

beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'rezzo-e2e-'));
  const video = await makeTestVideo(path.join(dir, 'show.mp4'), { seconds: 12 });

  ({ app, page } = await launchApp(dir));
  await answerOpenDialog(app, video);
  await page.getByRole('button', { name: 'New project' }).click();
  const file = path.join(dir, 'show.rezzo');
  await saveAndClose(app, page, file);

  const project = JSON.parse(await readFile(file, 'utf8'));
  project.transcript = {
    language: 'sr',
    model: 'test',
    createdAt: new Date().toISOString(),
    startShift: -0.1,
    segments: [
      segment(1, 'Dobro veče, danas pričamo o Đokoviću.'),
      segment(5, 'Ćevapi su najbolji.'),
      segment(8, 'A Đoković? Pričamo i o njemu.'),
    ],
  };
  await writeFile(file, JSON.stringify(project));
  await page.getByRole('button', { name: /show/ }).click();
  await page.locator('.transcript .w').first().waitFor();
  // The voices are told apart in the background. When they arrive, each segment gets its speaker's name and
  // the text under it moves down, which would leave a word somewhere else than a test just measured it.
  await page.locator('.segment-speaker').first().waitFor();
});

afterAll(async () => {
  await stopApp(app);
  await removeDir(dir);
});

const search = (page: Page) => page.getByRole('searchbox', { name: /Search the transcript/ });

describe('transcript', () => {
  it('shows every word, marking the uncertain ones', async () => {
    expect(await page.locator('.transcript .w').count()).toBe(15);
    expect(await page.locator('.w.unsure').textContent()).toBe('najbolji. ');
  });

  it('plays the source through rezzo-media://', async () => {
    await expect.poll(() => page.locator('video').evaluate((v: { videoWidth: number }) => v.videoWidth)).toBe(640);
  });

  it('seeks the player to a clicked word', async () => {
    await page.locator('.w', { hasText: 'Ćevapi' }).click();
    await expect.poll(() => page.locator('video').evaluate((v: { currentTime: number }) => v.currentTime)).toBeCloseTo(5, 1);
    await expect.poll(() => page.locator('.w.active').textContent()).toBe('Ćevapi ');
  });

  it('plays, pauses and mutes from the transport under the picture', async () => {
    const video = page.locator('video');
    await page.getByRole('button', { name: 'Play', exact: true }).click();
    await expect.poll(() => video.evaluate((v: { paused: boolean }) => v.paused)).toBe(false);
    await page.getByRole('button', { name: 'Pause', exact: true }).click();
    await expect.poll(() => video.evaluate((v: { paused: boolean }) => v.paused)).toBe(true);

    await page.getByRole('button', { name: 'Sound off' }).click();
    await expect.poll(() => video.evaluate((v: { muted: boolean }) => v.muted)).toBe(true);
    await page.getByRole('button', { name: 'Sound off' }).click();
    await expect.poll(() => video.evaluate((v: { muted: boolean }) => v.muted)).toBe(false);
  });

  it('goes where the episode strip is pressed, and steps along it with the arrow keys', async () => {
    const strip = page.getByRole('slider', { name: 'Whole episode' });
    const box = (await strip.boundingBox())!;
    // Three quarters of a 12 s episode.
    await page.mouse.click(box.x + box.width * 0.75, box.y + box.height / 2);
    await expect.poll(() => page.locator('video').evaluate((v: { currentTime: number }) => v.currentTime)).toBeCloseTo(9, 0);
    await strip.press('ArrowLeft');
    await expect.poll(() => page.locator('video').evaluate((v: { currentTime: number }) => v.currentTime)).toBeCloseTo(4, 0);
    expect(await strip.getAttribute('aria-valuetext')).toBe('0:04');
  });

  it('searches without diacritics and steps through results', async () => {
    await page.keyboard.press('Control+F');
    await page.keyboard.type('djokovic');
    await expect.poll(() => page.locator('.transcript-search .count').textContent()).toBe('1 of 2');
    expect(await page.locator('.w.hit.current').textContent()).toBe('Đokoviću. ');

    // The episode strip marks both, the one shown more strongly.
    await expect.poll(() => page.locator('.episode-strip .hit').count()).toBe(2);
    await expect.poll(() => page.locator('.episode-strip .hit').nth(0).getAttribute('class')).toBe('hit current');

    await search(page).press('Enter');
    await expect.poll(() => page.locator('.transcript-search .count').textContent()).toBe('2 of 2');
    expect(await page.locator('.w.hit.current').textContent()).toBe('Đoković? ');
    await expect.poll(() => page.locator('.episode-strip .hit').nth(1).getAttribute('class')).toBe('hit current');

    await search(page).fill('pricamo o');
    await expect.poll(() => page.locator('.transcript-search .count').textContent()).toBe('1 of 1');
    await search(page).fill('zzz');
    await expect.poll(() => page.locator('.transcript-search .count').textContent()).toBe('No matches');
  });

  it('corrects words from the keyboard, one undo step each', async () => {
    await search(page).fill('');
    await page.locator('.w', { hasText: 'Ćevapi' }).dblclick();
    const editor = page.getByRole('textbox', { name: 'Correct the word' });
    expect(await editor.inputValue()).toBe('Ćevapi');
    await page.keyboard.type('Čevapi');
    await page.keyboard.press('Tab');
    expect(await editor.inputValue()).toBe('su');
    await page.keyboard.press('Tab');
    // Passing over a word that was right keeps the offer from the correction before it.
    expect(await page.getByText('Always replace “ćevapi” with “čevapi”?').count()).toBe(1);
    await page.keyboard.type('najbolji!');
    await page.keyboard.press('Enter');
    expect(await editor.count()).toBe(0);
    expect(await words(page)).toContain('Čevapi su najbolji!');
    // A corrected word is no longer marked as unsure.
    expect(await page.locator('.w.unsure').count()).toBe(0);

    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    expect(await words(page)).toContain('Čevapi su najbolji.');
    expect(await page.locator('.w.unsure').count()).toBe(1);
  });

  it('splits, joins and deletes words', async () => {
    const editor = page.getByRole('textbox', { name: 'Correct the word' });
    await page.locator('.w', { hasText: 'Dobro' }).dblclick();
    await page.keyboard.type('Do bro');
    await page.keyboard.press('Enter');
    expect(await words(page)).toContain('Do bro veče,');

    await page.locator('.w', { hasText: /^bro $/ }).dblclick();
    await page.keyboard.press('Home');
    await page.keyboard.press('Backspace');
    expect(await editor.inputValue()).toBe('Dobro');
    await page.keyboard.press('Escape');
    expect(await words(page)).toContain('Dobro veče,');

    await page.locator('.w', { hasText: 'danas' }).dblclick();
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Enter');
    expect(await words(page)).toContain('veče, pričamo');

    // Backspace again on the emptied box deletes the word and leaves its neighbours apart.
    await page.locator('.w', { hasText: /^o $/ }).first().dblclick();
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Backspace');
    expect(await editor.inputValue()).toBe('pričamo');
    await page.keyboard.press('Escape');
    expect(await words(page)).toContain('veče, pričamo Đokoviću.');
  });

  it('starts afresh when the next word to correct has the same number as the last', async () => {
    const before = await words(page);
    const editor = page.getByRole('textbox', { name: 'Correct the word' });
    const undo = page.getByRole('button', { name: 'Undo', exact: true });

    // Delete at the end joins the next word on; the editor stays at the same number, now with the joined word.
    await page.locator('.w', { hasText: 'Dobro' }).dblclick();
    await page.keyboard.press('End');
    await page.keyboard.press('Delete');
    await expect.poll(() => editor.inputValue()).toBe('Dobroveče,');
    await page.keyboard.type('Zdravo,');
    await page.keyboard.press('Enter');
    await expect.poll(() => editor.count()).toBe(0);
    expect(await words(page)).toContain('Zdravo, pričamo');
    await undo.click();
    await undo.click();
    expect(await words(page)).toBe(before);

    // A word cleared with Tab is deleted, and the word after it takes its number.
    for (const key of ['Enter', 'Escape']) {
      await page.locator('.w', { hasText: 'Dobro' }).dblclick();
      await page.keyboard.press('Backspace');
      await page.keyboard.press('Tab');
      await expect.poll(() => editor.inputValue()).toBe('veče,');
      await page.keyboard.type('jutro,');
      await page.keyboard.press(key);
      await expect.poll(() => editor.count()).toBe(0);
      expect(await words(page)).toContain(key === 'Enter' ? 'jutro, pričamo' : 'veče, pričamo');
      if (key === 'Enter') await undo.click();
      await undo.click();
      expect(await words(page)).toBe(before);
    }

    // Two words that read the same: the text in the box doesn't change, but it's another word.
    await page.locator('.w', { hasText: 'Dobro' }).dblclick();
    await page.keyboard.type('ma ma');
    await page.keyboard.press('Enter');
    await page.locator('.w', { hasText: /^ma $/ }).first().dblclick();
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Tab');
    await expect.poll(() => editor.inputValue()).toBe('ma');
    await page.keyboard.type('Dobro');
    await page.keyboard.press('Enter');
    await expect.poll(() => editor.count()).toBe(0);
    expect(await words(page)).toBe(before);

    // Nothing to join after the last word: the editor stays on it and still listens.
    await page.locator('.segment-text .w').last().dblclick();
    await page.keyboard.press('End');
    await page.keyboard.press('Delete');
    await page.keyboard.press('Escape');
    await expect.poll(() => editor.count()).toBe(0);
    expect(await words(page)).toBe(before);
  });

  it('jumps to the next unsure word', async () => {
    await page.locator('.w', { hasText: 'veče,' }).click();
    await page.keyboard.press('Control+ArrowDown');
    const editor = page.getByRole('textbox', { name: 'Correct the word' });
    expect(await editor.inputValue()).toBe('najbolji.');
    // Left as it was, the word counts as checked.
    await page.keyboard.press('Enter');
    expect(await page.locator('.w.unsure').count()).toBe(0);
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    expect(await page.locator('.w.unsure').count()).toBe(1);
  });

  it('learns a replacement from a correction and applies the list as one step', async () => {
    // Typed into the editor once it's open on this word, so no key can land anywhere else.
    const editor = page.getByRole('textbox', { name: 'Correct the word' });
    await page.locator('.w', { hasText: 'njemu.' }).dblclick();
    await expect.poll(() => editor.inputValue()).toBe('njemu.');
    await editor.fill('njima.');
    await editor.press('Enter');
    await page.getByText('Always replace “njemu” with “njima”?').waitFor();
    await page.getByRole('button', { name: 'Always replace' }).click();
    // The rule is saved in the settings a moment later; the list read before that would lack it.
    await page.getByText('Added “njemu” → “njima” to the replacement list.').waitFor();

    await page.getByRole('button', { name: 'Replacements' }).click();
    const dialog = page.getByRole('dialog', { name: 'Replacement list' });
    await expect.poll(() => dialog.getByRole('textbox', { name: 'Whisper writes' }).count()).toBe(1);
    expect(await dialog.getByRole('textbox', { name: 'Replace with' }).inputValue()).toBe('njima');
    await dialog.getByRole('button', { name: 'Add a word' }).click();
    await dialog.getByRole('textbox', { name: 'Whisper writes' }).nth(1).fill('pričamo*');
    await dialog.getByRole('textbox', { name: 'Replace with' }).nth(1).fill('govorimo*');
    await dialog.getByRole('button', { name: 'Apply to this transcript' }).click();
    await page.getByText('Words replaced: 2').waitFor();
    await dialog.getByRole('button', { name: 'Done' }).click();

    let text = await words(page);
    expect(text).toContain('veče, govorimo Đokoviću.');
    expect(text).toContain('Govorimo i o njima.');
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    text = await words(page);
    expect(text).toContain('veče, pričamo Đokoviću.');
    expect(text).toContain('Pričamo i o njima.');
  });

  it('clears a selection beyond the new end of the transcript on undo', async () => {
    const before = await words(page);
    await page.locator('.segment-text .w').last().dblclick();
    const editor = page.getByRole('textbox', { name: 'Correct the word' });
    await editor.fill('zadnje dve reci');
    await editor.press('Enter');
    const from = await page.locator('.w', { hasText: /^dve $/ }).boundingBox();
    const to = await page.locator('.w', { hasText: /^reci $/ }).boundingBox();
    await page.mouse.move(from!.x + 4, from!.y + 6);
    await page.mouse.down();
    await page.mouse.move(to!.x + 4, to!.y + 6);
    await page.mouse.up();
    await expect.poll(() => page.locator('.w.selected').count()).toBe(2);
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect.poll(() => words(page)).toBe(before);
    expect(await page.locator('.w.selected').count()).toBe(0);
  });

  it('saves the word still being corrected with Ctrl+S', async () => {
    await page.locator('.w', { hasText: /^A $/ }).dblclick();
    await page.keyboard.type('I');
    await page.keyboard.press('Control+S');
    await expect.poll(() => page.locator('.topbar .dirty').count()).toBe(0);
    const saved = JSON.parse(await readFile(path.join(dir, 'show.rezzo'), 'utf8')) as { transcript: { segments: Segment[] } };
    expect(saved.transcript.segments.at(-1)!.words[0]!.text).toBe('I');
  });

  // Last: it closes the app.
  it('asks to save a word still being corrected when the window closes, and saves it', async () => {
    await page.locator('.w', { hasText: /^Dobro\s*$/ }).dblclick();
    await page.keyboard.type('Govorimo');
    // Nothing else is unsaved: the word in the editor is the only change.
    expect(await page.locator('.topbar .dirty').count()).toBe(0);
    const closed = app!.waitForEvent('close');
    await app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.close());
    await page.getByRole('heading', { name: /^Save changes to/ }).waitFor();
    await page.locator('dialog[open]').getByRole('button', { name: 'Save', exact: true }).click();
    await closed;
    app = undefined;
    const saved = JSON.parse(await readFile(path.join(dir, 'show.rezzo'), 'utf8')) as { transcript: { segments: Segment[] } };
    expect(saved.transcript.segments[0]!.words[0]!.text).toBe('Govorimo');
  });
});

/** The transcript's text as shown, one line per segment. */
const words = (page: Page) => page.locator('.segment-text').allTextContents().then((lines) => lines.map((l) => l.trim()).join('\n'));
