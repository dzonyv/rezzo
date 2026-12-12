import { stat } from 'node:fs/promises';
import path from 'node:path';
import { translate } from '../shared/translate.ts';
import { isKnownAsset, isKnownSource } from './media-protocol.ts';
import { getSettings } from './settings.ts';

/** The chosen file is one the project reads. The message is for the user; it isn't a failure to log. */
export class InputConflictError extends Error {}

const key = (file: string) => path.resolve(file).toLowerCase();

async function identity(file: string) {
  try {
    return await stat(file, { bigint: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

/** Refuse the project's inputs even after the native dialog confirmed an overwrite. */
export async function assertOutputPath(out: string, inputs: readonly string[]): Promise<void> {
  const target = key(out);
  const conflict = async () => {
    throw new InputConflictError(translate((await getSettings()).uiLanguage, 'files.inputConflict'));
  };
  if (inputs.some((file) => key(file) === target)) return conflict();
  const existing = await identity(out);
  if (!existing) return;
  // The same file can have two names (links or a different spelling of a directory).
  for (const file of inputs) {
    if (!isKnownSource(file) && !isKnownAsset(file)) continue;
    const input = await identity(file);
    if (input && existing.ino !== 0n && existing.dev === input.dev && existing.ino === input.ino) return conflict();
  }
}
