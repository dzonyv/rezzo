/** tools.json: the third-party binaries and models, with pinned sizes and checksums. */
import path from 'node:path';
import { z } from 'zod';
import manifest from '../../../tools.json' with { type: 'json' };

export const toolSchema = z.object({
  id: z.string(),
  /** "bundled" ships in the installer; "download" is fetched by the app when first needed. */
  kind: z.enum(['bundled', 'download']),
  name: z.string(),
  url: z.url(),
  size: z.number().int().positive(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  extract: z.boolean().optional(),
  /** The name of a file an unpacked tool can't run without, wherever in its folder it is. */
  entry: z.string().optional(),
  license: z.string(),
  source: z.url(),
});
export type Tool = z.infer<typeof toolSchema>;

export const TOOLS: readonly Tool[] = z.array(toolSchema).parse(manifest.items);

export function tool(id: string): Tool {
  const found = TOOLS.find((t) => t.id === id);
  if (!found) throw new Error(`No tool "${id}" in tools.json`);
  return found;
}

/** The folder FFmpeg's pinned zip unpacks into: it is named after the build, as the zip is. */
export const ffmpegBuild = (): string => path.basename(new URL(tool('ffmpeg').url).pathname, '.zip');
