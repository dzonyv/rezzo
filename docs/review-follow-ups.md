# Rezzo 0.1.1 review follow-ups

Reviewed on 2026-12-12 against `e7a6812`. The numbers match the original review.
Items 1–5 were addressed first and are no longer listed. The rest are addressed
too, and marked so below, except item 14, which waits for a certificate. Use synthetic media and temporary profiles for reproductions.

## Transcript and project behavior

### 6. Word editor stops accepting changes at the same index

**Addressed:** every start of the editor gets a fresh text box.

In one segment, place the caret at the end of “danas” in “danas pričamo” and
press Delete. The joined word is stored, but the input still shows “danas” and
Enter ignores the next correction. Clearing the word and pressing Tab can also
reuse the same input. Start a new editing session even when the index stays
the same. Verify the new text, Enter and Escape in both cases.

`src/renderer/src/transcript/TranscriptView.tsx` and `WordEditor.tsx`

### 7. Retiming short words can reverse their order

**Addressed:** a neighbour already under the minimum keeps its length, and a
move with no room for it stops at the neighbours.

Split an 80 ms word into “a i a i”, then move the second start to 40 ms.
The third word now spans 80–80 ms while the fourth starts at 60 ms.
Reject impossible moves or adjust the surrounding words without reversing
their order. Test intervals too short for the 40 ms minimum.

`src/shared/transcript-edit.ts` · `setWordTiming`

### 8. Recent list failures mask successful reads and writes

**Addressed:** a recent list that can't be written goes to the log, and the
project still opens or saves.

In a temporary profile, place a directory at the path reserved for
`recent.json`. Saving reports failure even after the project reached disk.
Opening the valid file also fails. Report the history failure separately and
keep the successful operation's result.

`src/main/project-files.ts` · `remember`, `saveProject`, `openProject`

### 9. Undo to the saved state leaves the unsaved indicator on

**Addressed:** the history numbers every version and knows which one is in the
file. A recovery copy goes as soon as nothing is unsaved.

Rename a saved project and undo. The serialized document matches the saved
one, but the unsaved dot remains. Track the saved revision in history and
check undo, redo and a new edit after undo.

`src/renderer/src/project/store.ts` and `history.ts`

### 10. Mixed spellings of đ miss search results

**Addressed:** each đ, dj and d in the query is matched on its own.

For “Đorđe Đurić”, both `djordje djuric` and `dorde duric` match.
`djordje duric` and `dorde djuric` do not. Let each occurrence accept either
spelling and check that the results still point at the right words.

`src/renderer/src/transcript/search.ts` · `fold`, `search`

### 11. Damaged older projects fail during migration

**Addressed:** a migration leaves data it can't read as it is, and the schema
rejects it. A test damages every field of a project in older formats.

A format 2 transcript segment missing its words array raises a TypeError
before schema validation. Validate the data a migration consumes and return
the usual invalid-project message. Keep valid older projects readable.

`src/shared/project.ts` · `upgradeTranscript`, `parseProject`

## Interface

### 12. Search input collapses at the minimum window size

**Addressed:** beside an open clip the search has a row to itself, with its
buttons under it.

At 1000 × 640 in the English clip editor, open Text and search for `djoko`
in a transcript with two matches. The counter appears and the input width
drops to 0 px. Keep the query visible, moving the counter or Replacements
button to another row if necessary. Check English and Serbian.

`src/renderer/src/styles.css` · `.transcript-search`, `.search-box`

## Privacy and distribution

### 13. Diagnostic logs include full local paths

**Addressed:** paths are taken out as the log is written, and out of files
older versions left behind. The texts ask people to look through the file first.

An export to a missing folder left its absolute path in the test profile's
`rezzo.log`. The app invites users to attach this file manually to bug
reports. Offer a redacted copy and a chance to review it before sharing.
Verify with a synthetic path containing a distinctive folder name.

`src/main/log.ts`, `src/workers/media/exec.ts`, `src/shared/locales/`

### 14. Windows release signing is still pending

The local 0.1.0 installer returned `NotSigned` in Windows. The 0.1.1 installer
was unavailable for inspection. This is already documented in the README.
Sign release artifacts, enforce the intended publisher for updates and check
the signature in the release workflow.

`electron-builder.yml`, `src/main/install.ts`, `.github/workflows/release.yml`

## Local build observations

### 15. A previous FFmpeg build can win directory selection

**Addressed:** the app, the tests and the installer take the build named in
`tools.json`. An older one stays on disk until someone deletes it, but none of
them use it.

The local vendor directory and unpacked app contained builds `-36` and
`-39`. The first directory returned was `-36`, while the manifest pins `-39`.
Select and package only the pinned build. Test upgrading an existing vendor
directory as well as a clean install.

`tools.json`, `src/main/paths.ts`, `src/node/tools/download.ts`, `electron-builder.yml`

### 16. Incomplete local dependency installation

**Addressed:** a fresh `npm ci` brought it back, with no version changed. Types,
tests and the build pass there. Lint also read the worktrees in `.claude/`, so
it now skips that folder.

The original checkout lacked `electron-updater@6.8.11` even though both
manifests specify it. TypeScript reported TS2307 and the build stopped.
The standard build succeeded in an isolated workspace with dependencies
matching the same lockfile. Refresh the affected local install and repeat
`npm run check` and `npm run build` before changing any dependency versions.

`package.json`, `package-lock.json`, `src/main/install.ts`
