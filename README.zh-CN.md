# SnapOtter（Dopame OS 版）

[English](README.md)

把开源文件工具箱 [SnapOtter](https://github.com/snapotter-hq/SnapOtter) 移植到 Dopame OS：压缩并转换图片、合并 PDF、转换视频，全部在本机完成，每个任务和整个批次都有实时进度。

这是一次精简重写，不是搬运上游代码。上游需要 Postgres、Redis 和一组 worker（API 约 9.5 万行、前端约 11.8 万行）；而 Dopame 应用只有 1 GiB 内存的一个作用域，所以本移植保留工具和设置，把基础设施换成一个小型 Bun 后端（进程内队列、一个 JSON 状态文件、服务端推送事件 SSE）。

![一批图片及总进度条](docs/batch-images.png)

## 核心功能与验证方法

打开应用：左边是工具，右边是任务列表。右上角绿色的“实时更新已开启”表示后端已连接（界面语言跟随系统，提供中文和英文）。

| # | 功能 | 验证方法 |
|---|------|----------|
| 1 | **上传图片、压缩、转换格式** | 工具“压缩并转换图片” → “选择文件…”（或把图片拖进窗口）→ 选“输出格式”（JPEG、PNG、WebP、AVIF、GIF、TIFF，或保持原格式），再选“按质量”或“压到指定体积”（KB），可选“最大宽度” → “开始”。任务显示压缩前后的大小和节省比例；“保存”可选位置，或存入“下载”文件夹。 |
| 2 | **合并两个（或更多）PDF** | 工具“合并 PDF” → 添加两个以上 PDF → 用“上移/下移”排好顺序 → “合并成一个 PDF”。结果显示页数。只有一个文件会被拒绝并提示；损坏的 PDF 只让该任务失败，并写出文件名。 |
| 3 | **把视频转成另一种格式** | 工具“转换视频” → 选一个视频 → “输出格式”（MP4、MOV、WebM、AVI、MKV）和“质量”（高、均衡、小） → “开始”。进度条跟随 ffmpeg 的真实进度，并显示剩余时间。 |
| 4 | **批量任务实时进度** | 一次选多个文件再“开始”。它们作为一个批次运行：批次有总进度条，每个文件各有一条进度条和状态；某个文件失败不影响其他文件。可用“显示”筛选列表（全部任务、等待和处理中、已完成、失败或已取消）。 |

![按选定顺序合并两个 PDF](docs/merge-pdf-order.png)
![PDF 合并完成](docs/merge-pdf-done.png)
![视频转换的实时进度](docs/batch-video-progress.png)

使用中值得知道的细节：

- 图片：源图有透明区域时，转 JPEG 会铺白底；格式不变时结果不会比原图更大（保留原图并在任务里说明）；“压到指定体积”先对质量做二分查找，必要时再缩小尺寸；会应用 EXIF 方向。
- 视频：内置静态 ffmpeg 6.0。MP4/MOV/AVI/MKV 用 H.264（CRF 18/23/28），WebM 用 VP9（CRF 24/32/40）加 Opus，设置与上游 *convert-video* 工具一致。进度来自 ffmpeg 的 `-progress` 输出，时长从它的启动信息里读取，所以不需要 ffprobe。
- 等待中或运行中的任务可随时取消；失败或已取消的任务可以“重试”，沿用原文件和设置。

## 录屏

在真实运行时（Linux x86_64 的 Dopame OS 会话）里录制，脚本在 `demo/`（`acdev test demo/ui.e2e.ts demo/agent.e2e.ts`，不属于 CI）。

| 图片，一个批次 | 合并两个 PDF | 视频与实时进度 |
|---|---|---|
| ![](docs/demo-images.gif) | ![](docs/demo-merge-pdf.gif) | ![](docs/demo-video.gif) |

助手的调用方式：同一个窗口里依次调用动作（`list_files`、`convert_batch`、`merge_pdfs`、`convert_video`、`list_jobs`）。这些调用是脚本发出的，和 `acdev action` 的调用方式相同，并没有语言模型参与；窗口底部的说明条写出当前动作的名字。

![助手动作](docs/demo-assistant-actions.gif)

## 额外功能（核心四项之外）

每一项都能在窗口里直接验证，并有端到端测试覆盖。

1. **每个任务的剩余时间。** 运行中的任务在进度条旁显示“还需约 40 s”（按该任务自己的速度估算）；批次显示其余部分所需时间。验证：开始一个视频转换，看进度条下方那一行。单元测试：`tests/eta.test.ts`。
2. **重试。** 失败或已取消的任务有“重试”按钮，用同一文件和设置生成新任务替换原条目。验证：添加一个改名为 `x.png` 的文本文件，“开始”，再点“重试 x.png”。助手也可用 `retry_job` 动作。
3. **状态筛选。** 列表上方的“显示”：全部任务、等待和处理中、已完成、失败或已取消；无匹配时显示“没有符合这个筛选的任务。”。
4. **自动保存。** 开关“自动把结果存到‘下载’”会把每个完成的结果存入“下载”（重名则变成 `名称 (2).扩展名`），设置在重启后保留，任务上会显示“已存到‘下载’，文件名 …”。

## 总管（助手）支持

**总管能操作窗口。** 所有控件都是带标签的原生元素（按钮、标签页、下拉框、开关），进度条是带数值的 `role="progressbar"`，文件选择和拖放走常规浏览器路径，对话框有标签。总管可以切换工具、设置参数、添加文件并按“开始”。

**总管能调用应用。** 应用在 `acde.config.jsonc` 中声明了 13 个动作，由 `src/action-defs.js` 经 `bun scripts/gen-actions.js` 生成（有测试保证两者一致）。总管不需要文件路径：它只说文件夹（*documents、pictures、videos、downloads*，即应用声明的根目录）和其中的相对路径。

| 动作 | 作用 |
|------|------|
| `get_status` | 当前工具、待处理文件、任务计数、连接状态 |
| `list_files` | 列出文件夹，并标明每个文件的类型（图片、PDF、视频） |
| `compress_image` | 压缩和/或转换一张图片，结果存入“下载” |
| `merge_pdfs` | 按顺序合并给定的 PDF |
| `convert_video` | 转换一个视频，等待期间持续汇报进度 |
| `convert_batch` | 多个文件作为一个批次，每个文件返回一个结果 |
| `list_jobs`、`get_job` | 读取任务（可按状态筛选，含进度和剩余时间） |
| `save_result` | 把已完成任务的结果存入“下载” |
| `retry_job`、`cancel_job` | 重试失败的任务、停止运行中的任务 |
| `remove_job`、`clear_finished` | 移除任务及其暂存结果（标注为破坏性操作，系统会先征求确认） |

可以对总管这样说：

- “把图片里的 `holiday/beach.png` 压缩到 200 KB 以内，转成 WebP。”
- “把文档里的 `contract-a.pdf` 和 `contract-b.pdf` 合并成一个 PDF。”
- “把视频里的 `clip.mov` 转成 WebM，质量选小。”
- “把图片里 `trip` 文件夹的所有图片转成 JPEG，质量 70，宽度不超过 1600 像素。”
- “视频转换进行得怎么样了？”
- “把失败的那个重试一下” / “清掉已完成的任务”。

较小的模型可能把数字当文本传（“80”）；各动作的参数模式两种都接受，页面再转成数字。未知参数和不存在的文件会得到明确的错误提示，而不是崩溃。

## 为什么这样设计

以下是在 Dopame OS（acdev 1.2.3，最新镜像的虚拟机）上实测得到的事实，它们决定了设计：

- **内存。** 应用、页面、后端和它启动的所有进程共用 1 GiB。用 libvpx 默认设置转 1080p 曾达到 961 MB。本移植让 ffmpeg 使用 `-threads 2`、x264 `veryfast`、VP9 `-cpu-used 4 -row-mt 1 -lag-in-frames 10`，并且同一时间只转一个视频；1080p、20 秒的片段在虚拟机里峰值为 **549 MB**。即使 ffmpeg 仍被系统杀掉，任务也会带着说明失败，不会拖垮应用。
- **空闲超时。** Bun 会切断安静超过 10 秒的连接。后端设置 `idleTimeout: 0`，事件流每 4 秒发一次心跳，且不会为长任务挂住请求：转换请求立即返回任务 id，之后通过 `GET /api/events` 汇报。
- **大文件。** 运行时里单次上传 200 MB 以上会失败；文件按 8 MiB 分块上传并带重试（300 MB 不到一秒）。结果通过 `acde:fs` 按 8 MiB 分块保存（整文件上限 64 MiB，分块上限 16 MiB），或通过保存对话框。
- **视频预览。** 运行时里 `<video>` 能播 WebM，但播不了 H.264 的 MP4（缺 GStreamer 插件），所以应用不预览视频，而是展示任务做了什么。
- **进度条。** 渲染器不给 `<progress>` 上样式，所以进度条是画出来的 `div`，带 `role="progressbar"`、`aria-valuenow` 和文字标签。
- **状态。** 任务和上传记录保存在应用数据目录的 `state.json` 里；应用停止时正在运行的任务重启后会显示为失败（带“重试”按钮），不会卡住。

```
index.html, src/        页面：原生 JS，无框架，中英文本地化（各 97 条）
server.ts               启动存储并创建 HTTP 应用
server/app.ts           路由：/api/health、/api/events（SSE）、/api/uploads、/api/jobs、/api/batches……
server/queue.ts         任务存储：队列（同时 2 个，视频 1 个）、SSE 分发、持久化
server/convert.ts       sharp（图片）、pdf-lib（PDF）、ffmpeg（视频）及错误映射
server/formats.ts       格式、文件名、ffmpeg 参数、进度解析
bin/ffmpeg              Linux x86_64 静态 ffmpeg 6.0（见 THIRD_PARTY_NOTICES.md）
```

## 测试

- `bun test`：46 个单元和 API 测试（格式与 ffmpeg 参数、设置、进度解析、用真实图片和 PDF 走完整 HTTP API、剩余时间估算）。其中 3 个视频测试只在 Linux x86_64 上运行，因为内置的 ffmpeg 在那里才能跑。
- `acdev test`：26 个端到端测试，在全新的空 Dopame 会话里驱动真实窗口：每个工具、拖放和选择器、PDF 排序、批次和失败文件、自动保存、筛选、重试、移除/清空、窄窗口和深色模式、真实的 MP4→WebM 转换及进度、每种输出封装格式、取消运行中的转换、每个助手动作，以及各种错误情形。
- CI（`.github/workflows`）：每次推送运行 `Check and build`（单元测试、`acdev check`、`acdev build`）和 `End-to-end tests`。

## 开发

```sh
bun install
acdev dev                       # 在 acdev 运行时中运行
bun test                        # 单元和 API 测试
acdev test --timeout 90000      # 端到端测试
bun scripts/gen-actions.js      # 修改 src/action-defs.js 之后运行
acdev check --platform linux
acdev build
```

## 许可

与上游一样采用 AGPL-3.0（见 `LICENSE`）。内置的 FFmpeg 构建为 GPL；源码、校验和及其他第三方组件见 `THIRD_PARTY_NOTICES.md`。
