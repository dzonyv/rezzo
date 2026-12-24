# Phase 0 spikes

Throwaway experiments that answer one question each before we build the app: does this part work well enough on our footage and our hardware? The results and the decisions go into `REPORT.md`.

- `whisper/` — 0a, transcription of Serbian, Croatian and Bosnian with word timing
- `faces/` — 0b, faces and lip movement (MediaPipe)
- `export/` — 0c, WebGL rendering and GPU export from Electron

## Setup

Requires Node 24.

```
cd spikes
npm install
npm run fetch-tools          # or e.g. `npm run fetch-tools -- ffmpeg models`
npm test
```

`fetch-tools` downloads everything listed in `tools.json` into `vendor/` and `models/` at the repo root (both ignored by git) and checks each file's size and checksum.

## 0c: export

```
npm run make-source          # synthetic test source + working files
npm run lab                  # preview, seek and export measurements (opens a window)
npm run lab -- --run=export --only=A-yuv-nvenc
npm run verify               # checks the exported files, prints a table
```

Raw numbers land in `<media>/export/results.json` and `verify.json`.

## Phase 1 checks: IPC and working files

```
npm run ipc:working          # converts the real clips to working files, times it
npm run ipc:lab              # sandboxed renderer -> utility process -> FFmpeg (opens a window)
npm run ipc:lab -- --link=direct --run=export
```

`--link=relay` (default) posts frames from a Web Worker, `--link=direct` from the page itself. Results land in `<media>/ipc/`.

## Phase 3b check: video layers with alpha

```
npm run layers:formats       # which overlay formats keep alpha in our FFmpeg
npm run layers:stacked       # quality of the stacked H.264 layout, plus the lab's overlay files
npm run layers:convert       # how long the conversion takes, and where the time goes
npm run layers:lab           # WebCodecs + WebGL: alpha check, playback and seeks with 0-8 overlays
npm run layers:lab -- --accel=hw --run=play,seek
```

Everything is synthetic (made with FFmpeg from a generated test pattern) except the main video in the lab, which is real clip A's working file from `ipc:working`. Results land in `<media>/layers/`.

## 0a: transcription

```
npm run whisper:run          # every clip x model x language (resumable)
npm run whisper:speed        # speed per model, with and without DTW
node whisper/precheck.ts     # script, word counts, loops (no ground truth needed)
npm run whisper:review       # drafts + Audacity labels for hand correction
npm run whisper:metrics -- --clips <id>,<id>   # score corrected clips only
```

Corrected transcripts and labels live in `<media>/whisper/review/`, with instructions for whoever corrects them in `UPUTSTVO.txt`.

## 0b: faces and lips

```
npm run faces:lab            # MediaPipe on every clip, writes <clip>.json and <clip>.debug.mp4
node faces/summarize.ts      # detection rates, sizes, timings, cuts
node faces/who.ts            # who to look at in shots with several people (needs the app's analysis of clips C and D)
node faces/frame.ts          # automatic framing on the same clips
npm run faces:speakers       # active-speaker accuracy against speaker labels
```

## Phase 4 checks: voices, seats, faces across shots

```
npm run fetch-tools -- voices   # pyannote segmentation + six speaker embedding models
npm run voices:diarize          # sherpa-onnx's own diarization (segmentation + clustering)
npm run voices:words            # pieces cut from the transcript at pauses, our own clustering
npm run voices:words -- --gap 0.3 --max 3
npm run voices:score            # both against the speaker labels, one table per audio file
npm run voices:speed            # embeddings for an hour of audio, by thread count
npm run voices:episode          # whole episodes from <phase4>/episodes.json: transcript, voices, labels to listen to
npm run voices:electron -- <wav> <segmentation.onnx> <embedding.onnx>   # inside an Electron utility process
npm run faces:track             # head tracks and seats from the face lab output (run faces:lab first)
npm run faces:appearance        # clip D: same person in close-up and two-shot, by clothing colour
```

Runs, embeddings and scores land in `<media>/voices/`.

## Phase 5 check: suggesting clips

```
node suggest/parla.ts <ParlaSpeech-RS shard.parquet>     # an hour of CC BY speech, transcribed like the app
node suggest/ask.ts <id> --model <file.gguf> --backend vulkan|cuda|cpu [--times]
node suggest/heuristics.ts <id>                          # the no-model baseline
node suggest/score.ts <id> [--fit]                       # every picks file against reference.json
```

llama.cpp (Vulkan, CUDA and CPU builds of b12847) goes in `vendor/bin/llama-<backend>/`, GGUF models in `models/llm/`; neither is in `tools.json` yet. Everything made from speech lands in `D:\RezzoMedia\suggest` (or `REZZO_SUGGEST`).

## Picture check for AI assistants (MCP)

A small MCP server whose one tool returns a random picture, to see whether the model in each assistant gets to see it.

```
node mcp/run.ts claude [--model sonnet] [--size small|large|both] [--calls 6]
node mcp/run.ts codex --model <name>
node mcp/run.ts claude --withhold      # control: no picture is sent, the right reply is "not seen"
node mcp/prompt.ts                     # the same question with a run id, for pasting into Claude Desktop
node mcp/score.ts <reply.txt> <run id> # scores a reply copied from there
```

`claude` and `codex` have to be installed and signed in, and every run uses some of your plan. Neither one's configuration is changed. What the pictures showed and the raw output land in `D:\RezzoMedia\mcp` (or `REZZO_MCP`), away from where an assistant would come across them.

## Footage

Real clips go in `D:\RezzoMedia\phase0\` (or wherever `REZZO_MEDIA` points), never in the repo. Transcripts, frames and debug videos made from them are written there too.
