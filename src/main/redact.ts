/**
 * Takes local paths out of text on its way to the log. The log is a file
 * people attach to public bug reports, and folder and file names say who
 * made the recording, who is in it and for which client.
 *
 * What a report needs stays: the message, the error code, and of each path
 * its extension. Paths inside the app itself (stack traces, its tools) keep
 * the part below the app's folder.
 *
 * Where a path ends isn't always clear, since names have spaces, dots and
 * apostrophes in them. In doubt more is taken out rather than less.
 */

/** Extensions worth keeping. Anything else after a dot may be part of a name ("Dr.Name"). */
const EXTENSIONS =
  'mp4|m4v|mov|mkv|webm|avi|ts|mts|m2ts|mpg|mpeg|wmv|flv|wav|mp3|m4a|aac|ogg|opus|flac|png|jpg|jpeg|webp|gif|bmp|svg|json|lottie|zip|ttf|otf|woff|woff2|' +
  'rezzo|js|mjs|cjs|tsx|html|css|map|asar|exe|dll|node|bin|gguf|onnx|task|tflite|wasm|txt|log|srt|ass|part|tmp';
const EXTENSION = new RegExp(String.raw`\.(?:${EXTENSIONS})(?![\p{L}\p{N}])`, 'giu');

/** A drive: C:\, C:/, with \\?\ in front, after file:///, with the backslashes doubled as in JSON. */
const DRIVE = String.raw`(?:(?<!\\)\\{2,}[?.]\\+)?(?:(?<![\p{L}\p{N}])|(?<=\\[nrt]))[a-z]:[\\/]`;
/** A server's name. Not only letters and digits: Windows writes WebDAV as \\server@SSL@port\DavWWWRoot. */
const SERVER = String.raw`[^\s\\/<>:"|?*]+`;
/** A network share: \\server\share, also as \\?\UNC\server\share; and \\?\Volume{…}\, a drive without a letter. */
const SHARE = String.raw`(?<!\\)\\{2,}(?:\?\\+|\.\\+UNC\\+)?${SERVER}[\\/]+(?=[^\s\\/])`;
/** The same starting with forward slashes, and file://server/share. The lookbehind leaves https:// alone. */
const SHARE_URL = String.raw`(?:(?<=file:)/{2,}${SERVER}/|(?<![\p{L}\p{N}:/\\])//${SERVER}[\\/]+)(?=[^\s\\/])`;
/** A whole path encoded into a URL, as in rezzo-media://file/?path=C%3A%5C… Encoded forward slashes also need a folder after the server: they're in ordinary URLs too, as those of an encoded https:// are. */
const ENCODED = String.raw`(?:(?<![\p{L}\p{N}])[a-z]%3A|%5C%5C|(?:(?<!%3A)|(?<=file%3A))%2F%2F(?=(?:(?!%2F|%5C)[^\s"<>:&?=/])+(?:%2F|%5C)[^\s"<>:&]))[^\s"<>:&]*`;
/**
 * Where another path begins. A share only counts after a space or
 * punctuation: inside a path, doubled backslashes are just the separator.
 */
const NEXT = String.raw`${DRIVE}|(?<=[\s'\x60(\[{=,;])(?:${SHARE}|${SHARE_URL})|${ENCODED}`;
/** From there on, up to a character no Windows name can have, the end of the line, or the next path. */
const REST = String.raw`(?:(?!${NEXT})[^<>:"|?*\r\n])*`;

const PATHS = new RegExp(`${ENCODED}|(?:${DRIVE}|${SHARE}|${SHARE_URL})${REST}`, 'giu');

/** What Node writes after a program's path that isn't in quotes: spawn C:\…\ffmpeg.exe ENOENT. Only known codes, since anything else may be part of a name. */
const CODE = / (?:ENOENT|EACCES|EPERM|EBUSY|EMFILE|ENFILE|ENOMEM|ENOTDIR|EINVAL|ENAMETOOLONG|ETXTBSY|UNKNOWN)$/;

/** One spelling for comparing: single backslashes, no \\?\ in front, URL escapes undone. */
function plain(file: string): string {
  let text = file;
  try {
    text = decodeURIComponent(file);
  } catch {
    // A percent sign that's part of a name.
  }
  return text.replace(/[\\/]+/g, '\\').replace(/^\\[?.]\\/, '');
}

/**
 * The part of `found` that is the path; what follows it on the line was
 * only taken along because names can have spaces. `cut`: the message was
 * cut off at the end of `found`.
 */
function pathLength(found: string, before: string, cut: boolean): number {
  // In quotes, it ends at the last one that isn't an apostrophe inside a name. In a message
  // that was cut off, the closing quote may be missing, and then all of the rest can be the name.
  if (!cut && (before === "'" || before === '`')) {
    for (let at = found.lastIndexOf(before); at >= 0; at = found.lastIndexOf(before, at - 1)) {
      const after = found.slice(at + 1);
      if (/[\\/]/.test(after)) break;
      if (!/^[\p{L}\p{N}]/u.test(after)) return at;
      if (at === 0) break;
    }
  }
  // Step by step from the end: a regex with $ tries again from every dot of a long row of them.
  let end = found.length;
  while (end > 0 && /[\s'`()[\]{},.;…]/.test(found[end - 1]!)) end--;
  return end - (CODE.exec(found.slice(Math.max(0, end - 20), end))?.[0].length ?? 0);
}

/** `text` without local paths; `appFolders` are the app's own, whose files keep their place in it. */
export function redactPaths(text: string, appFolders: readonly string[] = []): string {
  const roots = appFolders.map((f) => `${plain(f).replace(/\\$/, '')}\\`);
  return text.replace(PATHS, (found: string, at: number) => {
    const cut = found.endsWith('…') && /^(?:[\r\n]|$)/.test(text.slice(at + found.length, at + found.length + 1));
    const length = pathLength(found, text[at - 1] ?? '', cut);
    const file = plain(found.slice(0, length));
    const tail = found.slice(length);
    const root = roots.find((r) => file.toLowerCase().startsWith(r.toLowerCase()));
    if (root && !file.includes('\\..\\')) return `[app]\\${file.slice(root.length)}${tail}`;
    const extension = file.slice(file.lastIndexOf('\\') + 1).match(EXTENSION)?.at(-1) ?? '';
    return `[path]${extension}${tail}`;
  });
}
