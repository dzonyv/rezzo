import { readFile } from 'node:fs/promises';

/** Electron writes its build-time switches ("fuses") after this mark: version, count, then one character each. */
const MARK = 'dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX';

/** Whether ELECTRON_RUN_AS_NODE works in this program; it's the first switch. */
export async function runsAsNode(program: string): Promise<boolean> {
  const file = await readFile(program);
  const at = file.indexOf(MARK);
  if (at < 0) return false;
  return file[at + MARK.length] === 1 && file[at + MARK.length + 2] === '1'.charCodeAt(0);
}
