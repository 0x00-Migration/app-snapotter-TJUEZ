# Third-party notices

This is a port of [SnapOtter](https://github.com/snapotter-hq/SnapOtter) (AGPL-3.0, `LICENSE` is the upstream license). The conversion settings (formats, quality presets) follow the upstream tool routes; the page and the backend are written for Dopame OS. Bundled components are added to the table below as they land.

| Component | Where | License |
| --- | --- | --- |
| [snapotter-hq/SnapOtter](https://github.com/snapotter-hq/SnapOtter): tool settings and wording this port follows | whole app | AGPL-3.0 (`LICENSE`) |
| [FFmpeg](https://ffmpeg.org) 6.0, static Linux x86_64 build by John Van Sickle (taken from the [eugeneware/ffmpeg-static](https://github.com/eugeneware/ffmpeg-static) release `b6.0`, unmodified; SHA-256 `ed652b2f32e0851d1946894fb8333f5b677c1b2ce6b9d187910a67f8b99da028`). It includes x264, x265, libvpx, libopus and LAME. Source and build recipe: <https://johnvansickle.com/ffmpeg/> | `bin/ffmpeg`, started by the backend as a separate program | GPL-3.0 (this build was configured with `--enable-gpl --enable-version3`) |
| [sharp](https://github.com/lovell/sharp) 0.35 and the prebuilt [libvips](https://github.com/lovell/sharp-libvips) it loads | `node_modules/` of the built package | Apache-2.0 (sharp), LGPL-3.0-or-later (libvips) |
| [pdf-lib](https://github.com/Hopding/pdf-lib) 1.17 | bundled into `backend/server.js` | MIT |
