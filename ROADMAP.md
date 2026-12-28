# Roadmap

Each phase is developed on its own branch and merged through a pull request that includes testing instructions.

## Phase 0 — Risk check (spikes) ✓

Prove the riskiest parts work before building the app. Done; results and decisions are in [spikes/REPORT.md](spikes/REPORT.md).

- **0a — Transcription:** whisper.cpp on Serbian, Croatian and Bosnian: accuracy, script (Cyrillic → Latin), word timestamp accuracy, speed on a GTX 1660.
- **0b — Faces and lips:** MediaPipe face detection and mouth movement on 3–4 kinds of footage (wide shot, multi-camera with cuts, small faces, segments without faces).
- **0c — GPU export from Electron:** WebGL-rendered frames encoded with NVENC (software fallback), frame-accurate, preview identical to export.

## Phase 1 — Foundation ✓

Built in three parts, each with its own pull request: 1a (app skeleton, projects, import, transcription, transcript and search), 1b (choosing a clip, framing, preview) and 1c (export and the installer).

- Import an episode; transcript with search.
- Select a clip by highlighting transcript text.
- Manual 9:16 framing with all three layouts (Follow, Split, Full frame with blurred background); layout can change during the clip.
- Export 1080×1920.
- Save/open project; undo/redo.

## Phase 2 — Captions ✓

Built in two parts: 2a (correcting the transcript, word timing, the replacement list) and 2b (captions on the video, styles, fonts).

- Word-by-word captions with the spoken word highlighted.
- Built-in and custom styles.
- Editing caption text and timing, fast enough to fix one word in five.
- A user-editable replacement list for words Whisper always gets wrong (e.g. "futbal" → "fudbal"), applied without losing word timings.
- Tune word timings (Whisper's DTW times run slightly late).

## Phase 3 — Layers ✓

Built in three parts: 3a (layers over the picture, the multi-layer timeline, images with animations), 3b (video layers and green screen) and 3c (Lottie and effects).

- Images with animations: pop, slide, zoom, bounce, shake, Ken Burns.
- Green screen with adjustable keying.
- Videos with transparent background.
- Lottie animations.
- Effects library.
- Multi-layer timeline.

## Phase 4 — Speaker tracking ✓

Built in three parts: 4a (clip analysis: voices, camera cuts, people), 4b (who talks, corrected by clicking) and 4c (automatic framing).

- Short spike first: telling voices apart from the audio (speaker diarization), without Python.
- Camera cut detection.
- People found with pose detection, faces and lips on close shots.
- Active speaker mainly from camera cuts and audio; lips only help on close shots (Phase 0 showed they aren't reliable on their own).
- Smooth reframing.
- Automatic split layout.
- Manual corrections by clicking: a main tool for single-camera wide shots, not just a fallback.

## Phase 5 — Later

- Silence removal, and cutting words out of a clip ✓
- Sound, before the first release: sound effects (a click, a camera shutter, a whoosh…) and music as audio layers on the clip timeline, with volume and fades. A small library of freely licensed effects comes with the app, and your own files work too. Loudness evened out, sounds that go with a layer's entrance or exit, and music that gets quieter while someone talks. ✓
- Fixes from the audit of 2026-11-08, before the first release (details below). ✓ Some smaller items are still open, listed below under "Also from the audit".
- Thumbnails: a cover picture for each clip, with a title, effects and the speaker cut out in front (details below). ✓
- Working from an AI assistant through MCP, if a trial shows it helps (details below).
- AI suggestions for interesting moments (details below). ✓
- macOS and Linux.

## Suggested clips

Rezzo reads the episode's transcript and proposes stretches that would stand alone as a clip, each with a short title. A suggestion is one click from a clip: it selects those words in the transcript, and Make clip makes it, with the title as its name. Nothing is made without the user's click. The spike is in [spikes/REPORT.md](spikes/REPORT.md) under "Suggesting clips".

- **A local model, nothing in the cloud.** Qwen3.5 4B (Q4_K_M, 2.7 GB, Apache-2.0) through llama.cpp's `llama-server`, downloaded the first time it's used, like whisper.cpp, and pinned in `tools.json`. The Vulkan build of llama.cpp (39 MB, MIT) was faster than the CUDA one on the GTX 1660 and works on any recent GPU; with no usable GPU the CPU build runs it, at about 7 minutes per hour of episode instead of 1.5.
- **How it asks.** Sentences from the words and voices, in windows of 8 minutes with a minute of overlap, answered into a JSON schema: up to 3 clips per window with the first and last sentence and a title.
- **Code does the rest.** The models ignore the requested length and score nearly everything 8 to 10, so code fits each pick to 15–90 s on sentence edges (a long one keeps its opening), drops overlaps, ranks with a second short call on the titles, and shows at most 10 per hour of episode.
- **Where it shows.** The episode screen's right column gets Clips and Suggestions tabs. A card has the title, start, length and voices, Make clip and a dismiss button; clicking it selects the words in the transcript. Dashed marks on the episode strip. If the transcript or the voices change afterwards, a line offers to suggest again.
- **What's kept.** Suggestions live in the episode's cache, like voices. The project keeps only the clips made and the suggestions dismissed, so those don't come back.

Two pull requests: the engine first (download, worker job, cache, a plain list to try it, an end-to-end test with a tiny model) ✓, then the look (cards, selection, strip marks, dismissing, the stale warning, the first-run card) ✓. The cache keeps every pick in order, so dismissing one brings up the next; Again reads the episode with another seed for different ones. The engine ships the Vulkan build in the installer and downloads the CPU build only where Vulkan finds no GPU. On the spike's session the ranking call put one more good pick in the top 10 than the scores did, and cutting on sentence edges cost a few; the numbers are in the spike report.

## Thumbnails

A clip gets a cover picture: a frame from the clip with a big title, a few effects, maybe a sticker, and the speaker cut out in front of the text. It isn't a separate tool. A cover is a scene of its own, 1080×1920, held at one moment and drawn by the same WebGL compositor as the preview and the export, so the PNG looks exactly like the editor.

The cover lives on the clip (`cover`: the moment in source seconds, an optional framing change, its own list of layers). Its layers use the same schemas as the timeline's, each with a single key instead of an animation, so the layer panel and the on-picture handles work on it with small changes.

Built in four parts:

- **Thumbnails a1 — text layer:** a new layer for text you type yourself: big title with outline, shadow, a band behind it and a second colour for chosen words, painted the way captions are. It works on the clip timeline like images do, with a start, an end, entrance and exit animations, and it's exported with the video. A hook title in the first seconds of a clip is the usual use. ✓ Words between asterisks get the second colour.
- **Thumbnails a2 — the cover:** pick the moment, framing taken from the clip there and adjustable for the picture. Text and image layers on it. Saved as PNG 1080×1920 (and a JPG under 2 MB). Its own tab in the clip editor. ✓ The Cover tool turns the editor to the cover; it's made with its first edit, and its framing follows the clip's until you change it there.
- **Thumbnails b — the look:** the speaker cut out with MediaPipe's image segmenter (WASM, no Python), with an outline or glow, so the title can sit behind them. The background darkened, blurred or graded with the existing effects, and a gradient so the text reads. Built-in templates and your own, the way caption styles work.
  - b1, the cutout: ✓ A Cutout layer on the cover draws the people again where it sits in the stack. They're found once for the cover's moment, in the part of the frame the framing shows, with the selfie multiclass model.
  - b2, the background: effects on the cover and a gradient effect. ✓ The cover takes the effects that suit a still picture, one of each, with one key; a new one goes under the cutout and the title. The gradient is in the clip's library too.
  - b3, templates. ✓ Four built in and your own, saved in the settings like caption styles. A template has titles, the cutout and effects, no images; putting one on keeps the words of the cover's titles and leaves its images.
- **Thumbnails c — help:** a handful of suggested frames, scored from what the analysis already knows (camera cuts, faces) plus sharpness. A title made by marking words in the transcript. The cover put on the first frames of the exported video, for platforms that only let you pick a frame. Safe zones shown in the editor (Instagram's 4:5 grid crop, TikTok's buttons). In two pull requests: the suggested frames and the title first ✓ (four suggestions in the Cover drawer, picked from the analysis' best moments by sharpness; Cover title in the transcript's selection bar), then the cover in the video and the safe zones ✓ (a checkbox in the Cover drawer puts the cover on the first tenth of a second of the export, in place of those frames, with the sound playing on; a Safe zones choice under the preview shades what TikTok, Reels or Shorts cover, and on a Reel's cover outlines the profile grid, which Instagram has cut to 3:4 rather than 4:5 since 2025).

Platforms: TikTok, Instagram Reels and YouTube Shorts, all three. Nothing here is urgent, so part c is worth doing in full, the cover in the first frames and the safe zones included.

## Working from an AI assistant (MCP)

People who already use Claude, Codex or another assistant that speaks MCP could ask it to work in Rezzo: "find five moments about football and make clips of them", "fix the names Whisper got wrong", "give every clip a title". They watch it happen in the open app and carry on by hand whenever they want. It does nothing for people who don't use such an assistant, so it stays optional, and it only goes ahead if the trial below shows it's worth it.

### How it works

- **Off by default.** Suggested clips stay local. With this on, whatever the assistant asks for goes to its provider, which usually means a company's servers. The setting says so before it's turned on, and the app's line "the transcript goes nowhere" can't be shown as it is while it's on. Claude Code and Codex can also have their own access to files on the computer, which Rezzo's permissions don't cover; the setup page says that too.
- **Two modes.** In the first the assistant only proposes, and the user accepts or turns down each change. In the second it edits. Editing works with nobody at the computer too, as long as Rezzo is open, so the project is copied before the assistant's first change. If the copy can't be made, nothing is changed.
- **Four permissions:** reading, pictures and sound, editing, export. The app shows which assistant is connected and what it's doing, and can cut it off at any time.
- **How it connects.** The assistant starts a small stdio program that comes with Rezzo. It reaches the main process through a named pipe with a token, main checks permissions and files and passes the call to the page, and the page runs the same functions the buttons do. No HTTP port, because any website open in a browser could try to reach it.
- **One renderer, one copy of the app.** The bridge never writes a .rezzo file, and there's no second program without Electron: export and auto framing need the page and its WebGL renderer.
- **Edits.** Each call names the project it's for by an id made anew every time a project is opened, and is refused once another one is open, also after waiting. The project's own id isn't enough, because a copy made with Save As keeps it. Saving under a different path also invalidates outstanding calls. The transcript and each clip get a revision of their own, so the user's work on one clip doesn't make a call about another one stale. A stale call is refused and the assistant reads again. A group of changes is checked first and then applied whole, as one undo step, or not at all. Each call has an id, so one sent twice doesn't make everything twice. A call that arrives while the user is dragging or typing waits, and is checked again before it runs. The wait has a limit: after about half a minute the call is refused, nothing is changed, and the assistant is told the user is still editing.
- **Files.** Only the folders the user picked in the settings: one for exports, and the ones episodes and files for layers may be opened from. An export never replaces a file, even one that appears while it's rendering; today the last rename would.
- **What's in the material is data.** Nothing said in a transcript or written in a file name can allow an action.

### The trial

First a check without any of Rezzo's code: a tiny MCP server that returns a picture with a random number, colours and shapes, tried in each assistant we'd support. Codex's source passes pictures from tools to models that take them, but that isn't the same as seeing it work.

Then a throwaway prototype, not the real bridge, with three tools: `get_transcript`, `create_clips` and `get_frame`. It's tried on at least three real episodes with Claude and with Codex. The first row decides, against Rezzo's own suggestions, by rules set beforehand in [spikes/README.md](spikes/README.md); the second is counted along the way. The other three, and `get_frame` with them, are built only if they're needed after that:

| Task | What's measured |
| --- | --- |
| Five best clips | How many would be published, judged blind against the local model's |
| Five clips on a given subject | Whether they're about it, repeat each other, and make sense on their own |
| Correcting the transcript | Right, missed and wrong corrections on a stretch checked by hand; a list is enough |
| Titles | How many are kept |
| A frame with a badly placed title | Whether it notices |

Each task gets a token budget set beforehand. Where the client reports token usage, going over budget counts as a failed try. The prototype limits what it sends in any case: the transcript in parts, small pictures, and a few frames per clip.

Also written down: tokens, number of calls, errors and waiting time. It answers two technical questions as well: whether the installed Rezzo.exe can run the bridge itself, so nobody needs Node, and how much of a long transcript can be read at once. The report has only totals, as with every test on real footage.

It goes ahead if, on repeated tries, one common task takes at least a third less time in all, checking and fixing included, or comes out better in the same time when judged blind. Otherwise it stops here, with one exception.

**Finishing a clip counts on its own.** The trial is about picking clips, and the clip Claude finished on 2026-12-28 was about something else: titles, pictures and layers on a clip that was already chosen. So it was decided that day, before any result, that if the assistants turn out no better at picking but good at finishing, the work goes on. Two things have to hold: they pass the finishing check in [spikes/README.md](spikes/README.md), which only asks whether they notice what's wrong with a clip, and then finishing two or three real clips with an assistant saves the maintainer time. How much time is enough is written down before that comparison. Both Claude and Codex passed the check the same day ("Finishing check for AI assistants" in [spikes/REPORT.md](spikes/REPORT.md)), so the real clips are what's left.

### Preparing clips that aren't open

Finding pauses and auto framing work only on the open clip today. Auto framing is nearly separate already, since both the analysis and the framing take any clip; finding pauses reads the sound from the player. Both need the same thing first, and so do pictures of a clip and batch work in the editor: a working file for a clip that isn't open. Now a new request from a window cancels the one before it, so an assistant could stop the clip the user is waiting for. One shared piece takes care of it:

- the clip the user is working on goes first, and nothing the assistant asks for stops it;
- requests for the same stretch share one conversion;
- cancelling one job leaves the others alone;
- the assistant gets one conversion at a time to begin with;
- a long batch doesn't push the open clip's file out of the cache, which keeps 20 per episode.

### Order

1. The picture check. ✓
2. Items 6–9 and 13 in [docs/review-follow-ups.md](docs/review-follow-ups.md): the transcript and undo bugs an assistant would run into, and full paths in the log. ✓
3. The trial. **This is where it's decided whether the rest happens.** The prototype for the first two tasks is ready; next are three real episodes. The finishing check beside it is done, and both assistants passed.
4. The bridge, permissions and reading: the project, the clips, search, and the transcript in parts, as numbered sentences, with times, or word by word. Word times come both in the episode and in the finished clip, after its cuts.
5. Looking at the open clip: one frame, a sheet of frames with their times, from the source and from the result, and a check that text stays inside the platforms' safe zones. Pictures of the result come from the same renderer as the export. Movement and sound are checked by the user, in Rezzo.
6. Layers on the open clip: adding files from the folders the user picked, placing images, videos, Lottie animations, text, effects and sounds, entrance, exit and loop animations, keyframes, green screen, and framing. The copy before the first change comes with this step, since it's the first one that edits. Until step 8 there's only the mode that edits.
7. Exporting the open clip, with progress and a way to cancel.
8. Making several clips at once, corrections, trimming, and the mode that only proposes, for layers too.
9. Preparing clips that aren't open. The next step needs it.
10. Pictures, layers, pauses and auto framing for clips that aren't open.
11. Caption styles, titles and covers, with the templates there are.
12. Setting it up: an .mcpb file for Claude Desktop, instructions for Claude Code and Codex, texts in both languages, README and the site. **The first version for other people.**
13. Transcription and exporting several clips, by the same rule as every other long job. Only an episode without a transcript can be transcribed, and Rezzo refuses the call itself: a new transcript would replace the user's corrections, and it clears undo. This is checked both before transcription starts and before its result is applied.
14. In the background: when Rezzo isn't running, the bridge starts it with a hidden window, and it quits after a few idle minutes. A tray icon shows it's working and can stop it. It saves the project by itself, and opening Rezzo shows that same window with the project it's working on. To check first: that export and auto framing are as fast and come out the same in a window that's never shown. Updating and quitting wait for the work or stop it.

Steps 5 to 7 were moved up on 2026-12-28. Claude finished a real clip by editing a copy of the project file, with no bridge, and those were the things it needed. It caught two of its own mistakes only by looking at frames of the export, so pictures come before layers.

### In the editor first

These are useful without an assistant, so they're planned as features of the editor and get a tool once they exist: templates for a whole clip (now there are only caption styles and cover templates), working on several clips at once, volume that changes over time, checking a clip before export (missing files, text over a face, black frames), and more control over animation.

## Fixes from the audit of 2026-11-08

An outside review of `f6cf25e` found sixteen bugs. Each one was checked against the code and all of them are real. They're grouped into four pull requests, in the order below. Each PR adds tests for the races it fixes; the current unit and end-to-end tests don't exercise any of these orderings.

### Saving and opening ✓

- A save that finishes after another project was opened gives that project the first one's file, and the next Save overwrites it (`project/actions.ts` `save()`). Saves need to know which open project they belong to, and two saves shouldn't run at once.
- Opening the project that's already open, and choosing Save in the unsaved-changes prompt, loads the file as it was read *before* the save. The new work disappears from the screen and the old version counts as saved (`openProject()` reads the file before `settleUnsaved()`).
- Closing the window while a word is being corrected can skip the save prompt and lose that word: `settleUnsaved()` doesn't make the word editor hand its text over first, the way `save()` does.
- A recovery copy that fails to write isn't tried again until the next edit (`useProjectChrome.ts`: `written` is set before the write succeeds, and the failure is ignored). A persistent failure should be shown.
- Two settings changes at the same time can lose one of them (`main/settings.ts`): read, merge and write have to happen one after another.
- Changing a layer's missing file to the same file at its new place keeps the old path, for images, videos, Lottie and sound (`replaceImage/Video/Lottie/Sound` in `project/layers.ts`). Adding a layer already updates the path; replacing should too.

### Preview playback ✓

- Trimming a clip past its working file and quickly back again leaves the preview stuck on "preparing" with Play disabled (`ClipPreview.tsx`: reusing the player doesn't set the status back to ready).
- Changing the start or end of a clip while it plays keeps playing the old range until the loop comes round (`clip-player.ts` `setRange()` restarts only for changed skips).
- The loop goes back to the start about a frame and a half early and cuts the last ~50 ms of sound. Preview only; exported files aren't affected.

### Cancelling long jobs ✓

- Cancelling an export while a video layer's working file is being made doesn't stop that conversion. FFmpeg keeps running and no other export can start until it finishes (`loadScene()` has no abort signal).
- Cancelling during the final frame count can still put the exported file in place, over the one chosen in the save dialog (`workers/media/export.ts`: `countFrames()` and the rename don't check the signal).
- Every time FFmpeg's input fills up, the export leaves two more listeners on the FFmpeg process until it exits (`Promise.race` of two `once()` calls).
- A worker call whose signal was already cancelled still runs, and its abort listener is never removed (`main/worker-host.ts` `callWorker()`).

This group also settles one cancellation rule for main, the page, the media worker and FFmpeg, so the next long job doesn't need its own.

### Main process hardening ✓

- The page can read any file on disk by saving a project that points to it and opening it again: `project:save` and `project:open` accept any path from the page, and opening a project trusts every path in it. Only matters if someone already runs code in the page, but the page is sandboxed so that this exact thing stays impossible. Main should only open and save where the user chose in a dialog (or through recent projects), and check that a project's files exist and are media before handing out URLs for them.
- A small .lottie package can unpack to a thousand times its size (65 KB became 64 MB in the audit), synchronously in the main process (`main/lottie-file.ts`). Cap the unpacked size and do it off the main thread.
- A tool or model counts as installed as long as its `.installed` marker is there, even if the program or model next to it was deleted (antivirus does this). Transcription then fails every time instead of downloading again (`node/tools/download.ts` `isInstalled()`). Also stop a download that grows past its declared size.

### Also from the audit

- `npm audit` lists 16 moderate advisories, none high or critical, mostly in build tools. Go through them by whether the app actually uses the affected code; don't run `npm audit fix --force`. ✓ All of them were in build and lint tools, none in the app. `fast-uri` was updated, and `minimatch` is pinned to a fixed version through `overrides`.
- One lint warning: `react-hooks/incompatible-library` for `useVirtualizer()` in `TranscriptView.tsx`. ✓ It only matters to the React Compiler, which the app doesn't use; the line says so.
- End-to-end tests for the orderings the fixes above are about, which so far only have unit tests: a word being corrected when the window closes, undoing a trim before its working file is ready, opening another project while a save is running, and cancelling an export at each of its stages. The "stuck on preparing" fix has no test at all. The packaged build, and the software and GPU encoders, should each get a run. ✓ Each of these orderings now has an end-to-end test, and each test was checked to fail without its fix. Cancelling while preparing gets its own test; while rendering, the existing one covers it. The final frame count lasts a moment too short to catch from the outside, so two unit tests cover it (`encode-export.test.ts`). CI already runs the packaged build and the software encoder. The GPU encoder needs an NVIDIA card, so it's checked in the test run before the release.
- Storage the user can see and clean: how much disk the cache takes, and a way to empty it. Tidying the cache must not fail a conversion that already finished, or delete a file that's in use. ✓ "Disk space" on the home screen shows what each video and downloaded tool takes, named after the recent project it belongs to, and deletes one or all. A folder the media worker is working in stays, and so does a file Windows won't let go of; thumbnails are made again after a clear.
- Every long job checked against the one cancellation rule (`callWorker()` in `main/worker-host.ts`): transcription, telling voices apart, the episode preview and thumbnails haven't been gone through. Waits that could hang get a limit. ✓ Transcription and voices already followed it. The episode preview and thumbnails now stop when the episode is closed, and asking for the same preview twice shares one FFmpeg. Thumbnails, reading a file when it's imported, and a model download that stops arriving each get a time limit.
