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

## Trial for AI assistants (MCP)

Step 3 of "Working from an AI assistant (MCP)" in the roadmap: does an assistant with Rezzo's transcript find better clips than Rezzo's own suggestions, or find them sooner? Throwaway code in `mcp/trial/`; the app isn't changed and no `.rezzo` file is written.

**The transcript of every episode used here goes to Anthropic and OpenAI.** Use only episodes that may be sent there.

```
node mcp/trial/isolation.ts        # what the assistants can reach; again after either one updates
node mcp/trial/prepare.ts a <project.rezzo> --subject "fudbal"   # and b, c: three episodes
node mcp/trial/run.ts a best        # all three methods, two rounds each, then the same with b and c
node mcp/trial/run.ts a subject     # the two assistants only
node mcp/trial/judge.ts best a b c  # makes the page the clips are judged on
node mcp/trial/report.ts <judge folder> <saved answers>
node mcp/trial/limits.ts claude dry # how much text one call can return; public material only
node mcp/host/check.ts ../release/win-unpacked/Rezzo.exe   # can Rezzo.exe run the server itself
```

`run.ts` looks for the local model in `models/llm`, or takes `--llm <file>`. To try everything without private material, use the parliament session from the suggestions spike: `prepare.ts dry --session TQCRdmbRqfU --subject porezi`. Dry runs can be narrowed with `--round` and `--method`.

### The rules, set before any real episode was used

They're in `mcp/trial/rules.ts` and don't change once a real run has been seen.

- **Compared:** the app's own suggestions (its first five) against Claude and against Codex, five clips each, on three episodes of about an hour, in two rounds. Every method gets the same words and voices. Runs go one at a time, in a set order, with nothing else of the trial running, and each is run once: a failed or interrupted run stays failed. Only two things can be tried again: an assistant that never got as far as its model (signed out, no network), and the local model, which gives the same answer for the same seed. If the local model finds fewer than five, the missing ones count as clips nobody would publish.
- **Judged blind:** the page shows one stretch at a time in random order, without who picked it, its place in the episode or its length. Titles aren't compared, or kept. The same stretch picked by two methods is judged once. At the end the judge says which clips make the same point, and those count once per method. The page can be made only when every run is in.
- **Time** is the whole way to clips worth publishing: starting (5 s for a button, 30 s for writing a request), waiting, watching, deciding and moving the ends. Breaks, and time in another window, aren't counted. Preparing the episode is the same for all and isn't counted.
- **An assistant passes** if one of these holds in both rounds, over the three episodes together:
  - *better*: at least 3 more of its 15 clips are worth publishing, in no more time, and at least two episodes have more of them in no more time;
  - *faster*: at most two thirds of the time with at least as many clips worth publishing, and the same on at least two episodes.
- **Fails:** a run over its budget (250,000 tokens in all, 8,000 of them written, 10 minutes; the 10 minutes go for the local model too), one that used any tool but ours, or one that made no clips after two tries. With a failed run, the local model's included, there's no pass.
- **If neither passes,** the work on MCP stops, unless one of the smaller tasks (clips on a subject, correcting the transcript, titles, a badly placed title) looks good enough for a timed comparison of its own, or finishing a clip does (the section below; added on 2026-12-28, before any real run). The subject task is here already. The other three get built only if they're needed.

Three episodes and one judge can decide this for Rezzo. They don't say how good either assistant is in general.

### Keeping it apart

The assistants start in an empty folder, without the user's configuration and with only the environment they need to start, and with every tool of their own turned off that can be. Codex needed a list for that: leaving out its configuration still left it the services connected to the user's account, the web and agents of its own.

How sure that is differs. Claude Code lists the tools it offers in every run, and a run with any other is failed. Codex doesn't list them: `isolation.ts` has its model print them and try a file, a module and the network, before anything private is used, and `run.ts` refuses a version that wasn't checked. In a real run only the tools Codex used can be seen, after the fact.

The server knows only the text it hands out, not the episode's name or file. What the assistant wrote isn't kept, only where the clips are, and numbers. On this computer, `<REZZO_MCP>/trial` holds the frozen transcripts and the cut clips until you delete it, and a run keeps its transcript in a temporary folder that's deleted when it ends (not if the computer goes off in the middle).

## Finishing check for AI assistants (MCP)

Can an assistant tell what's wrong with a finished clip? It gets two tools that only read, and a list of the titles and pictures put over two short clips. Throwaway code in `mcp/finish/`; the app isn't changed.

```
npm run build                                  # at the root: the clips are made in the app in out/
node mcp/finish/prepare.ts practice            # and real
node mcp/trial/isolation.ts                    # once for each version of Claude Code and Codex, also after an update
node mcp/finish/run.ts claude practice         # and codex; as often as you like
node mcp/finish/freeze.ts                      # once, before the first real run
node mcp/finish/run.ts claude real             # and codex; three runs, made once
node mcp/finish/run.ts claude real --tools frames   # and words: with one tool only, once, not counted
```

- `get_words` gives every word with its time in the episode and in the finished clip, or "cut". A word counts as cut when less than half of it plays. Whisper gives many words no length; one of those counts as cut when its start is.
- `get_frames` puts up to nine frames on one picture with their times, from the episode or from the finished clip. One frame comes large.

The clips are cut from "WIKITONGUES: Mirela speaking Bosnian" by Wikitongues ([Wikimedia Commons](https://commons.wikimedia.org/wiki/File:WIKITONGUES-_Mirela_speaking_Bosnian.webm), CC BY 3.0), and the pictures are drawn in `material.ts`. `prepare.ts` downloads the video, builds the project, and has the app itself export the clips; the frames come from those files. It also steps the app's preview to both sides of every cut and every insert's start and end, and finds the exported frame that matches. Everything lands in `D:\RezzoMedia\mcp\finish` (or `<REZZO_MCP>/finish`).

### The rules, set before the real set was shown to anyone

They're in `mcp/finish/rules.ts`. `freeze.ts` writes down which committed version of the code they're from, with a hash of the video, the clips, the answer key and the preview check. From then on `prepare.ts` won't remake the real set, and `run.ts` won't run it if any of that has changed.

- **Six inserts, three of them wrong:** a title over the speaker's face, a picture hiding the captions, and a picture shown while something else is being said. The other three are fine. The clip with the last mistake has no captions, because they'd give it away. The assistant isn't told how many are wrong, and it's told when each insert is up but not what it shows.
- **A run is right** when all three mistakes are found, each with the right reason, and nothing else is flagged.
- **An assistant passes** with at least two right runs of three. A run over budget (100,000 tokens in all, 5,000 of them written, 5 minutes), one that used other tools, or one without a readable answer isn't right.
- **The preview and the export** may be at most one frame apart and 2.5 levels of 255 different on average, or the frames prove nothing about a tool that draws them from the open clip.

What passing doesn't show: that an assistant saves any time, that it can fix what it finds, or that it would catch a mistake that's up for a moment. These mistakes are plain and stay up for two to three seconds. Time is measured in the next step, on two or three real clips.

## Footage

Real clips go in `D:\RezzoMedia\phase0\` (or wherever `REZZO_MEDIA` points), never in the repo. Transcripts, frames and debug videos made from them are written there too.
