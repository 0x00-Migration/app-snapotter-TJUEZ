# SnapOtter for Dopame OS

A port of [SnapOtter](https://github.com/snapotter-hq/SnapOtter), the open-source file toolkit, to Dopame OS. Work in progress.

## Core features (what this port will do)

1. Upload an image, compress it and convert it to another format.
2. Merge two PDFs.
3. Convert a video to another format.
4. Show the progress of batch jobs live.

## Plan

- Backend (`server.ts`, Bun): receives uploads, queues jobs, serves results, pushes progress over server-sent events.
- Images with `sharp`, PDFs with `pdf-lib`, video with a bundled static `ffmpeg` (Linux x86_64).
- A small page with native, labelled controls, so the assistant (总管) can operate it, and declared actions so it can call it.

## Develop

```sh
bun install
acdev dev      # run in the acdev runtime
acdev check --platform linux
acdev build
```

Licensed under AGPL-3.0 like the upstream project; see `LICENSE` and `THIRD_PARTY_NOTICES.md`.
