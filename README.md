# SnapOtter for Dopame OS

[中文说明](README.zh-CN.md)

A port of [SnapOtter](https://github.com/snapotter-hq/SnapOtter), the open-source file toolkit, to Dopame OS: compress and convert pictures, merge PDFs, convert videos, all on the computer, with live progress for every job and for whole batches.

It is a lean rewrite, not a copy of the upstream code base. Upstream needs Postgres, Redis and a worker fleet (about 95k lines of API and 118k lines of web code); a Dopame app lives in one 1 GiB memory scope, so this port keeps the tools and their settings and replaces the infrastructure with a small Bun backend (an in-process queue, one JSON state file, server-sent events).

![Batch of pictures with an overall bar](docs/batch-images.png)

## Core features and how to check them

Open the app. The left column has the tools, the right column the jobs. A green "Live updates on" shows the backend is connected.

| # | Feature | How to check it |
|---|---------|-----------------|
| 1 | **Upload a picture, compress it, convert its format** | Tool *Compress & convert images* → *Choose files…* (or drop pictures on the window) → pick *Output format* (JPEG, PNG, WebP, AVIF, GIF, TIFF, or keep) and either *Quality* or *To a size limit* (KB) and an optional *Maximum width* → *Start*. The job shows the size before and after and the saving; *Save* writes it where you choose, or into Downloads. |
| 2 | **Merge two (or more) PDFs** | Tool *Merge PDFs* → add two or more PDFs → put them in order with *Move up / Move down* → *Merge into one PDF*. The result shows the page count. One file is refused with a note; a damaged PDF fails that job with the file's name. |
| 3 | **Convert a video to another format** | Tool *Convert video* → choose a video → *Output format* (MP4, MOV, WebM, AVI, MKV) and *Quality* (High, Balanced, Small) → *Start*. The bar follows ffmpeg's real progress and shows the time left. |
| 4 | **Live progress of batch jobs** | Choose several files at once and *Start*. They run as one batch: an overall bar for the batch plus one bar and one status per file; a failing file does not stop the others. Filter the list with *Show* (All jobs, Waiting and working, Done, Failed or cancelled). |

![Merging two PDFs in a chosen order](docs/merge-pdf-order.png)
![Merged PDF, done](docs/merge-pdf-done.png)
![Video conversion with live progress](docs/batch-video-progress.png)

Details that matter in use:

- Pictures: JPEG gets a white background where the source was transparent; a result is never larger than the original when the format stays the same (the original is kept and the job says so); a size limit is met with a binary search over quality, then by shrinking if needed; EXIF orientation is applied.
- Video: bundled static ffmpeg 6.0. MP4/MOV/AVI/MKV use H.264 (CRF 18/23/28), WebM uses VP9 (CRF 24/32/40) with Opus; settings follow upstream's *convert-video* tool. Progress comes from ffmpeg's `-progress` output, the duration from its banner, so no ffprobe is needed.
- Cancel a waiting or running job at any time; a failed or cancelled job can be tried again (*Retry*), which keeps its file and settings.

## Recordings

Recorded in the real runtime (Dopame OS session on Linux x86_64) by the scripts in `demo/` (`acdev test demo/ui.e2e.ts demo/agent.e2e.ts`; they are not part of CI).

| Pictures, one batch | Merge two PDFs | Video with live progress |
|---|---|---|
| ![](docs/demo-images.gif) | ![](docs/demo-merge-pdf.gif) | ![](docs/demo-video.gif) |

The assistant's way in: the same window while the 13 actions are called one after another (`list_files`, `convert_batch`, `merge_pdfs`, `convert_video`, `list_jobs`). These calls are scripted, exactly as `acdev action` makes them; the note at the bottom names the action.

![Assistant actions](docs/demo-assistant-actions.gif)

## Extra features (beyond the four core ones)

Each can be checked in the window and is covered by an end-to-end test.

1. **Time left per job.** A running job shows "about 40 s left" next to its bar (from the job's own speed); a batch shows the time for the rest. Check: start a video conversion and watch the line under the bar. Unit tests: `tests/eta.test.ts`.
2. **Retry.** A failed or cancelled job has a *Retry* button; it replaces the entry by a new job with the same file and settings. Check: add a text file renamed `x.png`, *Start*, then *Retry x.png*. Also the assistant action `retry_job`.
3. **Status filter.** *Show* above the list: All jobs, Waiting and working, Done, Failed or cancelled; the empty case says "No jobs match this filter."
4. **Automatic saving.** The switch *Save results to Downloads automatically* saves every finished result into Downloads (a taken name becomes `name (2).ext`), remembers its setting across restarts, and the job says "Saved to Downloads as …".

## Assistant (总管) support

**It can operate the window.** Every control is a native, labelled element (buttons, tabs, selects, switches), progress bars are `role="progressbar"` with values, file chooser and drop work through the normal browser paths, and dialogs are labelled. The assistant can open a tool, pick settings, add files and press *Start*.

**It can call the app.** The app declares 13 actions in `acde.config.jsonc`, generated from `src/action-defs.js` by `bun scripts/gen-actions.js` (a test checks the two never drift apart). The assistant never needs a file path: it names a folder (*documents, pictures, videos, downloads*, the roots the app declares) and a path inside it.

| Action | What it does |
|--------|--------------|
| `get_status` | Open tool, staged files, job counts, connection |
| `list_files` | Lists a folder with each file's kind (image, pdf, video) |
| `compress_image` | One picture: compress and/or convert, saved to Downloads |
| `merge_pdfs` | Merge the listed PDFs in order |
| `convert_video` | Convert one video; reports progress while it waits |
| `convert_batch` | Many files as one batch, one result per file |
| `list_jobs`, `get_job` | Read jobs (with status filter, progress, time left) |
| `save_result` | Save a finished job into Downloads |
| `retry_job`, `cancel_job` | Try a failed job again, stop a running one |
| `remove_job`, `clear_finished` | Remove jobs and their stored result (annotated destructive, so the system asks first) |

Things to say to the assistant:

- "Compress `holiday/beach.png` in Pictures to under 200 KB as WebP."
- "Merge `contract-a.pdf` and `contract-b.pdf` from Documents into one PDF."
- "Convert `clip.mov` in Videos to WebM, small."
- "Convert everything in Pictures/trip to JPEG at quality 70, no wider than 1600 px."
- "How is the video conversion going?"
- "Retry the failed one" / "Clear the finished jobs".

Numbers may arrive as text from smaller models ("80"); the schemas accept both and the page converts them. Unknown arguments and missing files give a clear error instead of a crash.

## Why it is built this way

Facts found by testing on Dopame OS (acdev 1.2.3, a guest of the newest image), which shaped the design:

- **Memory.** An app, its page, its backend and every process it starts share 1 GiB. A 1080p conversion with default libvpx settings reached 961 MB. This port runs ffmpeg with `-threads 2`, x264 `veryfast`, VP9 `-cpu-used 4 -row-mt 1 -lag-in-frames 10` and one video at a time; a 1080p, 20 s clip peaks at **549 MB** in the guest. If ffmpeg is killed anyway, the job fails with a message instead of taking the app down.
- **Idle timeout.** Bun cuts a connection that is quiet for 10 s. The backend sets `idleTimeout: 0`, sends a heartbeat on the event stream every 4 s, and never holds a request open for a long job: a conversion returns a job id at once and reports through `GET /api/events`.
- **Big files.** A single upload of 200 MB or more fails in the runtime; files go up in 8 MiB chunks with retries (300 MB in under a second). Results are saved in 8 MiB chunks through `acde:fs` (whole-file limit 64 MiB, chunk limit 16 MiB), or through the save dialog.
- **Video preview.** `<video>` plays WebM but not H.264 MP4 in the runtime (GStreamer plug-in missing), so the app does not preview videos; it shows what the job did.
- **Progress bars.** The renderer does not style `<progress>`, so bars are drawn `div`s with `role="progressbar"`, `aria-valuenow` and a text label.
- **State.** Jobs and uploads are kept in `state.json` in the app's data folder; a job that was running when the app stopped comes back as failed (with a Retry button) rather than hanging.

```
index.html, src/        page: vanilla JS, no framework, en + zh locales (97 keys each)
server.ts               boots the store and the HTTP app
server/app.ts           routes: /api/health, /api/events (SSE), /api/uploads, /api/jobs, /api/batches, ...
server/queue.ts         job store: queue (2 at once, 1 video), SSE fan-out, persistence
server/convert.ts       sharp (images), pdf-lib (PDF), ffmpeg (video) and their error mapping
server/formats.ts       formats, file names, ffmpeg arguments, progress parsing
bin/ffmpeg              static ffmpeg 6.0 for Linux x86_64 (see THIRD_PARTY_NOTICES.md)
```

## Tests

- `bun test`: 46 unit and API tests (formats and ffmpeg arguments, settings, progress parsing, the HTTP API end to end with real images and PDFs, ETA). Three video tests run only on Linux x86_64, where the bundled ffmpeg runs.
- `acdev test`: 26 end-to-end tests that drive the real window in a fresh, empty Dopame session: each tool, drop and picker, ordering PDFs, batches and a failing file, auto-save, filter, retry, remove/clear, a narrow window and dark mode, real MP4→WebM conversion with progress, every output container, cancelling a running conversion, every assistant action, and the error cases.
- CI (`.github/workflows`): `Check and build` (unit tests, `acdev check`, `acdev build`) and `End-to-end tests` on every push.

## Develop

```sh
bun install
acdev dev                       # run in the acdev runtime
bun test                        # unit and API tests
acdev test --timeout 90000      # end-to-end tests
bun scripts/gen-actions.js      # after editing src/action-defs.js
acdev check --platform linux
acdev build
```

## Licence

AGPL-3.0, like the upstream project (see `LICENSE`). The bundled FFmpeg build is GPL; sources, checksum and the other third-party components are listed in `THIRD_PARTY_NOTICES.md`.
