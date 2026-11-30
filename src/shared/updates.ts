/**
 * Telling the user a newer Rezzo is out: which of GitHub's releases counts,
 * and when to ask again. The asking itself is in main/updates.ts.
 */
import { z } from 'zod';

/** Where the releases are; a new version's page is under it. */
export const RELEASES_PAGE = 'https://github.com/dzonyv/rezzo/releases';
/** GitHub's newest published release that isn't a prerelease. Needs no token. */
export const LATEST_RELEASE_API = 'https://api.github.com/repos/dzonyv/rezzo/releases/latest';
/** At most one question to GitHub in this long. */
export const CHECK_EVERY_MS = 24 * 60 * 60 * 1000;

/** A newer version: its number and the release page with its installer and notes. */
export interface NewVersion {
  version: string;
  url: string;
}

/** A plain x.y.z version, with or without a leading v; null for anything else (a prerelease, a model files tag). */
export function parseVersion(text: string): [number, number, number] | null {
  const m = /^v?(\d{1,6})\.(\d{1,6})\.(\d{1,6})$/.exec(text);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/** Negative when `a` is older than `b`, positive when newer, 0 when the same. Both must be versions. */
export function compareVersions(a: string, b: string): number {
  const x = parseVersion(a);
  const y = parseVersion(b);
  if (!x || !y) throw new Error(`not a version: ${x ? b : a}`);
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
}

/** The fields of GitHub's release that matter here; the rest is ignored. */
const releaseSchema = z.object({
  tag_name: z.string(),
  draft: z.boolean(),
  prerelease: z.boolean(),
});

/**
 * The version a release from GitHub's API stands for, or null when it isn't
 * one to offer: a draft, a prerelease (the "Model files" releases are
 * prereleases), or a tag that isn't vX.Y.Z. Throws when the answer isn't a
 * release at all. The page is built from the tag, not taken from the answer.
 */
export function versionOfRelease(answer: unknown): NewVersion | null {
  const release = releaseSchema.parse(answer);
  if (release.draft || release.prerelease) return null;
  const parsed = parseVersion(release.tag_name);
  if (!parsed) return null;
  return { version: parsed.join('.'), url: `${RELEASES_PAGE}/tag/${encodeURIComponent(release.tag_name)}` };
}

/**
 * What to show: the latest release when it's newer than this copy and wasn't
 * dismissed. Nothing when either isn't a plain version (a test build).
 */
export function versionToOffer(latest: NewVersion | null, current: string, dismissed: string | null): NewVersion | null {
  if (!latest || latest.version === dismissed || !parseVersion(latest.version) || !parseVersion(current)) return null;
  return compareVersions(latest.version, current) > 0 ? latest : null;
}

/** Whether to ask GitHub now: never asked, asked a day or more ago, or the clock went back since. */
export function checkDue(checkedAt: string | null, now: number): boolean {
  const last = checkedAt === null ? NaN : Date.parse(checkedAt);
  return !Number.isFinite(last) || now - last >= CHECK_EVERY_MS || last > now;
}

/** What main/updates.ts keeps between runs. */
export const updateStateSchema = z.object({
  /** When GitHub last answered. */
  checkedAt: z.string().nullable(),
  /** What it said was the latest release, so a restart within the day still knows. */
  latest: z.object({ version: z.string().refine((v) => parseVersion(v) !== null), url: z.string().startsWith(`${RELEASES_PAGE}/tag/`) }).nullable(),
  /** The version whose notice the user closed; a later one shows again. */
  dismissed: z.string().nullable(),
});
export type UpdateState = z.infer<typeof updateStateSchema>;
export const EMPTY_UPDATE_STATE: UpdateState = { checkedAt: null, latest: null, dismissed: null };

/**
 * Getting a newer version from inside the app (main/install.ts):
 * 'unavailable' when run from source, where there's no installer to update.
 */
export type InstallState =
  | { phase: 'unavailable' }
  | { phase: 'idle' }
  | { phase: 'downloading'; version: string; transferred: number; total: number; bytesPerSecond: number }
  | { phase: 'ready'; version: string }
  | { phase: 'failed'; version: string };

/** Seconds left at the current speed, or null while that isn't known yet. */
export function secondsLeft(state: Extract<InstallState, { phase: 'downloading' }>): number | null {
  if (state.total <= 0 || state.bytesPerSecond <= 0) return null;
  return Math.max(0, (state.total - state.transferred) / state.bytesPerSecond);
}
