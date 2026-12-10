<div align="center">

# SnapOtter for Dopame OS

**Compress and convert pictures · merge, split and number PDFs · convert, trim and GIF videos · all on your own computer, with live progress for every job.**

[Quick check](#quick-check-for-the-acceptance-run) • [Self-assessment](#self-assessment) • [Features](#features-and-how-to-check-them) • [Assistant](#assistant-总管) • [Design](#how-it-is-built) • [Verification](#verification) • [Known issues](#known-issues-and-differences-from-upstream) • [中文](README.zh-CN.md)

[![Check and build](https://github.com/0x00-Migration/app-snapotter-TJUEZ/actions/workflows/check.yml/badge.svg)](https://github.com/0x00-Migration/app-snapotter-TJUEZ/actions/workflows/check.yml)
[![End-to-end tests](https://github.com/0x00-Migration/app-snapotter-TJUEZ/actions/workflows/e2e.yml/badge.svg)](https://github.com/0x00-Migration/app-snapotter-TJUEZ/actions/workflows/e2e.yml)
![Tests](https://img.shields.io/badge/tests-109%20unit%20%2B%2039%20end--to--end-1b7f3b)
![Licence](https://img.shields.io/badge/licence-AGPL--3.0-blue)

<img src="docs/demo-images.gif" alt="A batch of four pictures converted to WebP, with an overall progress bar" width="860">

</div>

A port of [SnapOtter](https://github.com/snapotter-hq/SnapOtter), the open-source file toolkit, to Dopame OS. It is a **lean rewrite, not a copy**: upstream needs Postgres, Redis and a worker fleet (about 95k lines of API and 118k lines of web code); a Dopame app lives in one 1 GiB memory scope, so this port keeps the tools and their settings and replaces the infrastructure with a small Bun backend (an in-process queue, one JSON state file, server-sent events).

**Platform:** Dopame OS, Linux x86_64 · **Built and tested with:** acdev `1.2.3-ces.2` (CI also passes with the organisers' `1.2.3-ces.7`) · **Licence:** AGPL-3.0

## Quick check (for the acceptance run)

Nothing to install or configure: open the app and it works. If the machine has no pictures, PDFs or videos of its own, press **Use sample files** (next to *Choose files…*): it adds the bundled samples the open tool takes (three pictures, two PDFs or a short video). The assistant can use them too: `list_files` with root `samples`, then any action with `{"root":"samples","path":"sample-a.pdf"}`.

| # | Core feature | Do this | You should see |
|---|---|---|---|
| 1 | Upload a picture, compress it, convert its format | Tab *Compress & convert images* → **Use sample files** → *Output format* **WebP** → **Start** | Three jobs finish, each with its size before and after and the saving in %, e.g. `sample-photo-1.png → sample-photo-1.webp` |
| 2 | Merge two PDFs | Tab *Merge PDFs* → **Use sample files** → **Merge into one PDF** | One job *Done*: 2 files, 5 pages |
| 3 | Convert a video to another format | Tab *Convert video* → **Use sample files** → *Output format* **WebM** → **Start** | The bar follows ffmpeg's progress with the time left, then *Done* with the new size |
| 4 | Live progress of batch jobs | Step 1 already runs three files as one batch | One overall bar, plus one bar and one status line per file, updating while they run |

Close the window and open the app again: the jobs are still listed. Every action is also callable from a terminal, for example `acdev action snapotter list_files '{"root":"samples"}'`.

## Self-assessment

Scored against the rules on the [Star Hunter page](https://0x00.community/zh-CN/events/star-hunter/). **Met** means checked, with the evidence in the last column. The two assistant items rest on a real run of Dopame's assistant (MiniMax-M4) in the guest: [see the run](#a-real-run-with-the-assistant).

### 1. Migration succeeds (all three needed)

| Condition | Status | Evidence |
|---|:-:|---|
| Fully packaged | Met | Front end, Bun backend, `sharp`, `pdf-lib` and a static `ffmpeg` (`bin/ffmpeg`) are all in the package; no database, no network, nothing installed on the machine. `acdev build` + `acdev check --platform linux` run in CI on every push. |
| Runs alone on a clean Dopame OS | Met | Built from a fresh `git clone` and pushed into a new guest on the newest published image (`20261205T020004Z`, acdev `1.2.3-ces.2`, Linux x86_64): every tool ran, and `ffmpeg` runs inside the app sandbox. See [Verification](#verification). |
| Every core feature works | Met | The four core features below, each with steps; 39 end-to-end tests drive the real window. |

### 2. Quality "excellent" (all four needed)

| Condition | Status | Evidence |
|---|:-:|---|
| Installs in one go | Met | No dependency to add, no file to edit, no command to type; the package opens and works (above). The only thing an installer sees is the app. |
| Data is not lost | Met | Jobs, results and settings survive closing and reopening: in the guest, 24 finished jobs were all listed again after a reopen and the *Save automatically* switch stayed on. The backend keeps its data in a disk-backed folder, because the sandbox's usual data folder is memory-backed ([How it is built](#how-it-is-built)). |
| Runs steadily | Met | The whole feature list ran twice in a row on the newest image: 24 calls, 24 jobs done, none failed, and no error or out-of-memory line in the guest log. The 39 end-to-end tests pass (three runs in a row), a 1080p conversion peaks at **569 MiB** of the 1 GiB limit, and a broken file fails only its own job, with a readable message. |
| README tells the truth | Met | How to use it, how it differs from upstream and the known problems are below. Nothing is listed that does not work. |

### 3. Points

| Item | Possible | Self-score | Basis |
|---|:-:|:-:|---|
| Difficulty tier (A) | 30 | **30** | Tier fixed by the organisers; counts because the project is "excellent". |
| Assistant can operate the app (总管能操作) | +10 | **+10** | Every control is a native, labelled element; progress bars are `role="progressbar"` with values; sliders and fields read out as text. The 39 end-to-end tests find everything by role and label only, the same view the assistant gets. The window followed the assistant's calls live (tab switched, jobs and the batch bar appeared) in the [real run](#a-real-run-with-the-assistant). |
| Assistant can call the app (总管能调用) | +15 | **+15** | 19 declared actions cover all four core features and every added tool. In the guest the real assistant, given plain-English tasks, found and called them itself (`list_files`, `compress_image`, `merge_pdfs`, `convert_video`, `convert_batch`, `get_status`, `list_jobs`; all ended *ok*); `acdev action` also ran all 19 (24 calls, two rounds). |
| New features (+5 each, at most +20) | +20 | **+20** | Seven features beyond the core list (below), each with steps and a test; **only four are needed for the cap**. |
| **Total** | **75** | **75** | |

## Features and how to check them

Open the app. The tool tabs are at the top left, the jobs on the right; the line at the top right says *Live updates on* when the backend is connected. The interface follows the system language (English and 简体中文).

### Core features

| # | Feature | How to check it |
|---|---|---|
| 1 | **Upload a picture, compress it, convert its format** | Tab *Compress & convert images* → *Choose files…* (or drop pictures on the window) → *Output format* (JPEG, PNG, WebP, AVIF, GIF, TIFF, or keep) and either *Quality* or *To a size limit* (KB), optionally *Maximum width* → *Start*. The job shows the size before and after and the saving; *Save as…* picks a place, *Save to Downloads* uses the Downloads folder. |
| 2 | **Merge two (or more) PDFs** | Tab *Merge PDFs* → add two or more PDFs → order them with *Move up / Move down* → *Merge into one PDF*. The result shows the page count. One file is refused with a note; a damaged PDF fails that job and names the file. |
| 3 | **Convert a video to another format** | Tab *Convert video* → choose a video → *Output format* (MP4, MOV, WebM, AVI, MKV) and *Quality* (High, Balanced, Small) → *Start*. The bar follows ffmpeg's real progress and shows the time left. |
| 4 | **Live progress of batch jobs** | Choose several files at once and press *Start*. They run as one batch: one overall bar plus one bar and one status per file; a failing file does not stop the others. *Show* filters the list (All jobs, Waiting and working, Done, Failed or cancelled). |

<table>
<tr>
<td width="50%" align="center"><img src="docs/demo-merge-pdf.gif" alt="Two PDFs put in order and merged"><br><sub>Merge two PDFs in a chosen order</sub></td>
<td width="50%" align="center"><img src="docs/demo-video.gif" alt="A video converted to WebM with a moving progress bar"><br><sub>Video conversion with live progress and time left</sub></td>
</tr>
</table>

### Added features (beyond the core list)

Each one can be tried in the window, is covered by an end-to-end test and has its own assistant action.

| # | Feature | How to check it |
|---|---|---|
| 5 | **Picture preview with a before/after slider** | Add a picture in the picture tab → *Preview the first picture…*. A window shows the result as it would be saved, with both sizes; the *Compare* slider (arrow keys, *End*) moves between original and result; change *Quality* and the preview is redone; *Use this quality* puts it back into the settings. Pictures up to 32 MB. |
| 6 | **Images to PDF** | Tab *Images to PDF* → add pictures → order them → *Page size* (same as the picture, A4, Letter; a wide picture turns the page) → *Make one PDF*. |
| 7 | **Split a PDF** | Tab *Split PDF* → add a PDF → *Pages to keep*, e.g. `6, 2-3` or `8-` (the order written is the order kept) → *Start*. A page past the end fails with the real page count. |
| 8 | **Number the pages of a PDF** | Tab *Number PDF pages* → *Where* (six places), *Style* (`3` or `3 of 12`), *First page number* → *Start*. |
| 9 | **Trim a video** | Tab *Trim video* → *Start* and *End* as seconds (`90`) or clock time (`1:30`; empty end = to the end) → format and quality → *Start*. The cut is exact (the part is encoded again); a start past the end says how long the video is. |
| 10 | **Video to GIF** | Tab *Video to GIF* → start, length (1–30 s), width, frames per second → *Start*. The animated result is shown in the list. |
| 11 | **Extract audio** | Tab *Extract audio* → MP3, M4A, Ogg (Opus) or WAV and a quality → *Start*. A video without sound says so. |

Also in the window, from earlier: **time left** per job and per batch, **Retry** for failed or cancelled jobs, the **status filter**, and **Save results to Downloads automatically** (remembered across restarts).

<table>
<tr>
<td width="50%" align="center"><img src="docs/demo-preview.gif" alt="The preview window with the before/after slider"><br><sub>Preview with the before/after slider</sub></td>
<td width="50%" align="center"><img src="docs/demo-tools.gif" alt="Split PDF, video to GIF and trim video"><br><sub>Split PDF, video to GIF, trim video</sub></td>
</tr>
</table>

## Recordings

Recorded in the real runtime (a Dopame OS session on Linux x86_64) by the scripts in `demo/` (`acdev test demo/ui.e2e.ts demo/tools.e2e.ts demo/agent.e2e.ts`; not part of CI), using the picture in `demo/assets/chibi.png`.

## Assistant (总管)

**It can operate the window.** Every control is a native, labelled element (buttons, tabs, selects, switches, number and text fields), progress bars are `role="progressbar"` with values, file choosing and dropping use the normal browser paths, and dialogs are labelled. The assistant can open a tool, set options, add files and press *Start*.

**It can call the app.** 19 actions are declared in `acde.config.jsonc`, generated from `src/action-defs.js` by `bun scripts/gen-actions.js` (a test checks the two never drift apart). The assistant needs no file path: it names a folder (*documents, pictures, videos, downloads*, the roots the app declares) and a path inside it.

| Action | What it does |
|---|---|
| `get_status`, `list_files` | State of the app; list a folder with each file's kind (image, pdf, video) |
| `compress_image` | One picture: compress and/or convert |
| `merge_pdfs`, `split_pdf`, `number_pdf`, `images_to_pdf` | The PDF tools |
| `convert_video`, `trim_video`, `video_to_gif`, `extract_audio` | The video tools; they report progress while they wait |
| `convert_batch` | Any one-file tool on many files as one batch, one result per file |
| `list_jobs`, `get_job`, `save_result` | Read jobs (status filter, progress, time left); save a result into Downloads |
| `retry_job`, `cancel_job` | Try a failed job again; stop a running one |
| `remove_job`, `clear_finished` | Remove jobs and their stored result (marked destructive, so the system asks first) |

<div align="center">
<img src="docs/demo-assistant-actions.gif" alt="The window while the assistant's actions run one after another" width="860">
</div>

> [!NOTE]
> The recording above shows scripted calls, made exactly as `acdev action` makes them; no language model decided them. The note at the bottom of the window names the running action. The next section is the real assistant.

### A real run with the assistant

Four plain-English tasks were typed into Dopame's assistant (model **MiniMax-M4**) in a fresh Dopame OS guest (image `20261203T130147Z`, Linux x86_64) with this exact build. Nothing was prepared for it: it listed the folders, read each action's description, filled in the arguments and called the action. The app window followed along. The model key was typed into the guest's settings only and is not in this repository.

| # | What was typed | What the assistant did | Result in the app |
|---|---|---|---|
| 1 | "In SnapOtter compress hero.png from my Pictures folder to webp at quality 60 and tell me the before and after sizes." | `list_files` → `compress_image` → `get_job` | 106 KB → 9.3 KB (−91 %), 341×210 |
| 2 | "Now merge a.pdf and b.pdf from my Documents folder into one PDF … a.pdf first, and tell me the page count." | `list_files` → `merge_pdfs` | one PDF, 5 pages (3 + 2), `a.pdf` first |
| 3 | "Next convert holiday.mp4 from my Videos folder to webm with small quality … and tell me the sizes." | `list_files` → `convert_video` | 4.1 MB → 2.6 MB, 1280×720, 12 s |
| 4 | "Finally compress b0.png, b1.png and b2.png … together as one batch to jpg at quality 70 … tell me the batch progress and how many finished." | `convert_batch` → `get_status` → `list_jobs` | batch bar *3 / 3 finished*, about 524 KB → 74 KB (−86 %) |

All 10 calls ended *ok* (the system log lists each `apps.operate … snapotter.<action> … ended: ok`), no job failed, and the guest log shows no error for the app. The assistant said where its numbers came from (the app's own job list) when the page could not be read back, instead of guessing.

<details>
<summary>Screenshots of the four tasks</summary>

<img src="docs/assistant-real-compress.png" alt="Task 1: the assistant reports the compression; the job is listed in the app" width="860">

<img src="docs/assistant-real-merge.png" alt="Task 2: the assistant merged two PDFs into five pages; the app switched to the Merge PDF tab" width="860">

<img src="docs/assistant-real-video.png" alt="Task 3: the assistant converted a video; the job is listed in the app" width="860">

<img src="docs/assistant-real-batch.png" alt="Task 4: the assistant ran a three-file batch; the batch bar shows 3 of 3 finished" width="860">

</details>

#### Second run: the newest image, and the approval prompt

On 2026-12-07 the repository was cloned fresh from GitHub (commit `e8b6de7`), `bun install --frozen-lockfile` was run as CI does, and `acdev push` (acdev `1.2.3-ces.2`) sent it into a new guest booted from the newest published image `20261205T020004Z`. The list of 12 calls ran twice (24 jobs, all done, none failed; all 24 still listed after closing and reopening the app). Then four more plain-English tasks went to the real assistant (MiniMax-M4, key typed into the guest's settings only, deleted afterwards):

| # | What was typed | What happened |
|---|---|---|
| 5 | "use snapotter to compress hero.png from the pictures folder to webp with quality 70" | Done: 108,734 → 9,980 bytes (−91 %). Saved as `hero (3).webp` because earlier calls had left two; the assistant said so itself. |
| 6 | "please clear all the finished jobs in snapotter" | The system asked for a confirmation (`app.operate`, app `snapotter`, action `clear_finished`, risk `destructive`, default *only this time*). **Deny** was pressed: nothing was removed (25 jobs still listed), the assistant did not try again, listed the jobs once more and explained what had happened. |
| 7 | "ok i changed my mind, please clear the finished jobs in snapotter now" | The same confirmation; **Allow** was pressed: the 25 finished jobs were removed, the window showed *no jobs*, and the assistant said the results already saved in *Downloads* were not touched. |
| 8 | "merge b.pdf and then a.pdf from the documents folder into one pdf using snapotter" | Done: 5 pages, `b.pdf` first, 1,656 bytes. |

So both ways of the approval work with a real assistant: refused means nothing changes, allowed means it happens. One thing to know: the small notice in the assistant's panel says only *app.operate, an agent's request*; the action name and its risk kind are on the confirm page that *go to confirm* opens. That text is the system's, not the app's. On this image the user's folders have Chinese names (图片, 文档, 视频); the `pictures`, `documents` and `videos` roots point to them and the assistant named them that way.

<details>
<summary>Screenshots of the second run</summary>

<img src="docs/assistant-approval-confirm.png" alt="The system's confirm page: app snapotter, action clear_finished, risk destructive, buttons Deny and Allow" width="860">

<img src="docs/assistant-approval-denied.png" alt="After Deny: all 25 finished jobs are still listed in SnapOtter" width="860">

<img src="docs/assistant-approval-allowed.png" alt="After Allow: the assistant reports that 25 jobs were removed and the list is empty" width="860">

<img src="docs/assistant-real-merge-2.png" alt="The assistant merged b.pdf and a.pdf into five pages" width="860">

</details>

Not covered: a very long task (the model was asked short ones), and the approval's *remember this answer* choices (only *this time* was used).

Things to say to the assistant:

- "Compress `holiday/beach.png` in Pictures to under 200 KB as WebP."
- "Merge `contract-a.pdf` and `contract-b.pdf` from Documents, then number the pages."
- "Keep pages 3 to 5 of `report.pdf`."
- "Turn seconds 10 to 15 of `clip.mov` in Videos into a GIF, 400 pixels wide."
- "Save the sound of `talk.mp4` as MP3."
- "Convert everything in Pictures/trip to JPEG at quality 70, no wider than 1600 px."
- "How is the video conversion going?" / "Retry the failed one" / "Clear the finished jobs."

Numbers may arrive as text from smaller models ("80"); the schemas accept both. Unknown arguments and missing files give a clear error instead of a crash.

## How it is built

```mermaid
flowchart LR
  subgraph Page["Page (vanilla JS, en + 简体中文)"]
    UI["tools, staged files,<br/>job list, preview"]
    ACT["assistant actions<br/>(acde:actions)"]
  end
  subgraph Backend["Bun backend (server.ts)"]
    API["HTTP + SSE<br/>/api/*"]
    Q["job queue<br/>2 at once, 1 video"]
    S[("state.json<br/>uploads, results")]
  end
  UI -- "8 MiB chunks, fetch" --> API
  ACT --> UI
  API -- "/api/events (SSE)" --> UI
  API --> Q --> S
  Q --> SH["sharp<br/>pictures"]
  Q --> PD["pdf-lib<br/>PDFs"]
  Q --> FF["bin/ffmpeg 6.0<br/>video, audio, GIF"]
```

Facts found by testing on Dopame OS (acdev 1.2.3, a guest of the newest image) that shaped the design:

- **Memory.** The app, its page, its backend and every process it starts share 1 GiB. A 1080p conversion with default libvpx settings reached 961 MB. ffmpeg now runs with `-threads 2`, x264 `veryfast`, VP9 `-cpu-used 4 -row-mt 1 -lag-in-frames 10`, one video at a time; a 1080p conversion peaks at **569 MiB** in the guest. If ffmpeg is killed anyway, the job fails with a message, the app stays up.
- **Where data lives.** In the app sandbox of the guest `/home/<user>` is a tmpfs and `ACDE_APP_DATA` (`~/.local/share/acde/apps/<id>`) is not bound from the disk: data written there is gone when the app closes. The backend reads `/proc/self/mountinfo`, and when `ACDE_APP_DATA` is memory-backed it uses the app's private folder (`~/.local/share/acde/files/<id>`) instead (`server/datadir.ts`, unit-tested with a mount table of the real sandbox). On `acdev dev` nothing changes.
- **Idle timeout.** Bun cuts a connection that is quiet for 10 s. The backend sets `idleTimeout: 0`, sends a heartbeat on the event stream every 4 s and never holds a request open for a long job: a conversion returns a job id at once and reports through `GET /api/events`.
- **Big files.** A single upload of 200 MB or more fails in the runtime; files go up in 8 MiB chunks with retries (300 MB in under a second). Results are saved in 8 MiB chunks through `acde:fs`, or through the save dialog.
- **Video preview.** `<video>` plays WebM but not H.264 MP4 in the runtime (GStreamer plug-in missing), so the app shows what a job did instead of playing videos. Animated GIF results are shown.
- **Progress bars.** The renderer does not style `<progress>`, so bars are drawn `div`s with `role="progressbar"`, `aria-valuenow` and a text label.
- **Requests that are never answered.** Now and then the runtime does not answer a request (seen with this app and with jan). Every request from the page therefore has a 30 s limit and is sent again up to three times; requests that create a job carry an id, so a repeat gets the first answer and never makes a second job (unit-tested).
- **Sliders.** `fill()` cannot set a range input in this runtime; the preview's quality is a number field, and the compare slider works with the keyboard.

<details>
<summary><b>Files</b></summary>

```
index.html, src/        page: vanilla JS, no framework, en + zh locales
server.ts               boots the store and the HTTP app
server/app.ts           routes: /api/health, /api/events (SSE), /api/uploads, /api/jobs, /api/batches, /api/preview
server/queue.ts         job store: queue (2 at once, 1 video), SSE fan-out, persistence
server/convert.ts       sharp, pdf-lib and ffmpeg converters and their error mapping
server/formats.ts       formats, file names, ffmpeg arguments, time and page-range parsing
server/tools.ts         the nine tools: what each takes, which run ffmpeg
server/datadir.ts       picks a disk-backed data folder
bin/ffmpeg              static ffmpeg 6.0, Linux x86_64 (see THIRD_PARTY_NOTICES.md)
demo/                   scripts that record the GIFs above
```
</details>

## Verification

| What | Result |
|---|---|
| `bun test` | 109 unit and API tests: formats, ffmpeg arguments, time and page-range parsing, settings, the HTTP API with real pictures, PDFs and videos, the preview, data-folder choice, ETA, action list. 7 video tests run only on Linux x86_64, where the bundled ffmpeg runs. |
| `acdev test e2e` | 39 end-to-end tests drive the real window in a fresh, empty session: every tool, drop and picker, PDF ordering, batches and a failing file, auto-save, filter, retry, remove/clear, preview and slider, narrow window and dark mode, real conversions with progress, cancelling, every assistant action, the error cases. Three runs in a row without a failure. |
| CI | `Check and build` (unit tests, `acdev check --platform linux`, `acdev build`) and `End-to-end tests` on every push. |
| Dopame OS guest | Package pushed into a fresh guest; 24 action calls in two rounds all succeeded; the real assistant (MiniMax-M4) did four plain-English tasks with 10 calls, all ok, and on 2026-12-07 four more on the newest image, including the approval for a destructive action, denied once and allowed once; close and reopen kept jobs and settings; 1080p conversion peak 569 MiB; no errors for the app in the guest log. |

## Independent review

Four reviewers each worked on a read-only copy of the code with a checklist taken from open review skills: [zrack/security-audit-skill](https://github.com/zrack/security-audit-skill) (evidence first, a severity and a confidence for every finding, say what was not covered), [tmthang86/testing-skills](https://github.com/tmthang86/testing-skills) ("false greens": tests that pass while proving nothing) and [saizul/testing-qa-skills](https://github.com/saizul/testing-qa-skills) (coverage gaps, mutation checks). Two looked for security and robustness problems, two for weak tests. Every finding was read in the code before it was fixed; none was taken on trust. (The skills themselves were not installed; only their method was used.)

| Found | Fixed |
|---|---|
| A file name longer than 120 characters lost its `.png` and was then refused as "not an image" | Names are shortened in the middle, the extension stays, and the name stays under 200 bytes (Chinese and emoji take up to 4 each) |
| A `state.json` that could not be read was replaced by an empty history at the next save | The file is kept as `state.damaged-*.json` and a line says so in the log |
| A huge picture (the limit was 400 megapixels) could use more than the 1 GiB | The limit is 100 megapixels, with a clear message |
| Repeated page ranges in *Split PDF* could ask for tens of thousands of pages | At most 5,000 pages |
| An upload could announce any size, a piece far ahead made it look complete, `offset=abc` broke it | At most 8 GB, whole-number offsets, *complete* only when every byte is written; a body that says it is too big is refused before it is read |
| An unexpected error showed the folder path in its message | A general message; the detail stays in the log |
| Result folders left by a crash stayed for ever | Swept at start; results are sent with `nosniff` |

**The tests were checked by breaking the code.** 26 deliberate bugs (a wrong comparison, an ignored setting, a reversed merge, a missing clean-up ...) were put in one at a time: the old tests noticed **4** (one of the others turned out to be harmless). After adding 31 tests (108 in all, 7 of them video tests that run only on Linux), the 21 bugs tried again, most of them ones the old tests had missed, are all noticed.

**Seen and not changed:** cancelling a picture or PDF job lets it finish its step (it is then marked cancelled, but keeps its slot until it ends); there is no *Origin* check on the local API (whether another web page can reach the backend depends on the runtime, which this review could not see); a hostile video is not limited by size or by what ffmpeg may open, and the bundled ffmpeg is 6.0; two automatic saves at the same moment could choose the same file name; acdev is installed in CI with a pinned version but without a checksum. The review did not run on a real Dopame OS guest and did not read the runtime itself.

## Known issues and differences from upstream

- **Much smaller than upstream.** SnapOtter has more than 200 tools, accounts, an API, pipelines and local AI (background removal, upscaling, OCR). This port has the four core features and seven more tools; there is no sign-in, no REST API for other programs, no pipelines and no AI.
- **Video playback.** The window does not play videos (H.264 is not available in the runtime); it reports sizes and times, and GIFs are shown.
- **Large files.** Preview is limited to 32 MB pictures. A conversion has no size limit of its own, but a very large video takes long, and one video runs at a time to stay inside 1 GiB.
- **Assistant run is small.** One model (MiniMax-M4) did eight short tasks in two guests; other models may phrase or fill arguments differently (numbers sent as text are accepted). The approval prompt for the destructive actions was tried once each way (deny, allow) with the real assistant; the *remember this answer* choices were not.
- **PDF to images, OCR, compressing a PDF** are not included (no renderer fits in the memory limit).
- **Results are copies.** Converted files stay inside the app until saved; *Remove* deletes them there (files already saved stay).

## Develop

Use acdev `1.2.3-ces.2`, the version the Star Hunter guide names (`curl -fsSL https://dl.0x00.community/ces/acdev/ces-2/install.sh | sh -s -- --version 1.2.3-ces.2`). All tests below pass with it.

```sh
bun install
acdev dev                       # run in the acdev runtime
bun test                        # unit and API tests
acdev test e2e --timeout 90000  # end-to-end tests
bun scripts/gen-actions.js      # after editing src/action-defs.js
acdev check --platform linux
acdev build
```

## Licence

AGPL-3.0, like the upstream project (see `LICENSE`). The bundled FFmpeg build is GPL; sources, checksums and the other third-party components are listed in `THIRD_PARTY_NOTICES.md`.
