# Rezzo — project rules

Rezzo is a free, open-source (GPL-3.0) desktop app for making vertical short-form clips (9:16) from podcast and talk-show footage. A free alternative to CapCut: no watermark, nothing behind a subscription.

## Language

- Code, comments, commit messages and documentation: **English**.
- The UI is localized from day one: English and Serbian (Latin script; locale code `sh`). No hard-coded UI strings.
- Conversation with the maintainer is in Serbian.

## Content and users

- Source material is in Serbian, Croatian and Bosnian.
- Footage varies: single wide shot, multi-camera with cuts, small faces, segments with no faces.
- Transcript text is **always Latin script**. Cyrillic output is transliterated to Latin (Љ→Lj, Њ→Nj, Џ→Dž, with correct casing).

## Hard rules

- **Never commit podcast or show footage**, nor transcripts or frames derived from it. Real footage lives outside the repo. Reports in the repo contain only aggregate numbers.
- Tests and fixtures use only openly licensed material (e.g. CC0, CC BY), with source and license recorded next to the fixture.
- Caption fonts must support č, ć, ž, š, đ and have a free license (e.g. OFL). Keep the license file with each bundled font.
- Bundled third-party binaries and models must be redistributable alongside a GPL-3.0 app (e.g. FFmpeg build without `--enable-nonfree`). Record each one's version, source and license.

## Target machine (reference)

Windows 11, NVIDIA GTX 1660 6 GB (Turing NVENC: H.264/HEVC, no AV1), Ryzen 7 5700X, 32 GB RAM, Node 24. Windows only for now; macOS and Linux later.

## Architecture decisions

- **Electron + React + TypeScript.**
- **FFmpeg is bundled** with the app (not expected on the system). It handles decoding, cutting, audio and muxing the final file. Export encodes with **NVENC**, falling back to a software encoder.
- **whisper.cpp with CUDA** for transcription with per-word timestamps. Whisper is always given `sr`. In a small check it kept Croatian and Bosnian ijekavian as spoken; if users report ekavian in their transcripts, test longer Croatian or Bosnian audio before changing it. It does write some ekavian speech as ijekavian, which Rezzo turns back after transcription from a dictionary-made word list, per voice (`src/shared/ekavian.ts`).
- **MediaPipe** (JS/WASM, in Electron) for faces and lip movement. **No Python.**
- **Everything is a layer on the timeline with keyframes:** video with framing, captions, images, video effects.
- **One WebGL renderer** draws both the preview and the export, so the export looks exactly like the preview.
- **Working file:** when a clip is selected, FFmpeg converts that segment once into a working file of a known format; everything downstream operates on it.
- **Framing layouts:** Follow (the speaker), Split (two speakers stacked), Full frame with blurred background. The layout can change during a clip.
- **Editing operations stay independent of the UI** where practical. Commands take explicit project or clip ids and inputs, so the editor, MCP and batch operations can share the same logic without needing an open panel or changing the active clip. Introduce shared abstractions only when a concrete use case needs them.

## Settled in Phase 0

Details and numbers in `spikes/REPORT.md`.

- Transcription: whisper.cpp **large-v3-turbo q5_0** with DTW word timings (`-dtw`, flash attention off). Whisper always gets `sr`; no language picker (removed after the 2026-11-15 check), no auto-detect, no initial prompts.
- Export: WebGL renders, a shader converts to BT.709 YUV 4:2:0, pixels are read back asynchronously and piped to FFmpeg (`h264_nvenc`, `libx264` fallback). Not WebCodecs.
- Working file: H.264, no B-frames, keyframe every 15 frames, constant frame rate, BT.709 tags, first video stream only.
- WebCodecs decoding: close every decoded frame you don't keep right away; the hardware decoder's pool is small.
- People: MediaPipe Pose for heads, Face Landmarker on head crops for faces and lips. Face/pose analysis runs on the selected clip only.
- Who is talking: not from lips alone; camera cuts and audio first, manual correction by clicking.

## Settled in Phase 5

- Cutting inside a clip: a clip has a list of skips and every time stays in source seconds. Only the player, the export and the timeline know about skips. Video layers and Lottie count kept time, so they don't jump at a cut; keyframes, captions and effects stay on source time.
- Pauses come from the sound, with a limit set per clip. Gaps between words aren't pauses: most of them aren't quiet. Words only make sure no word is cut.

## Workflow

- Each phase (see ROADMAP.md) is developed on its own branch and merged via a PR.
- Every PR description includes testing instructions for the maintainer and explains the key parts of the code (the maintainer knows TypeScript and React basics).
- Run `/code-review` before merging.
- Subagents are only for broad research and reviews, not for writing core code.
