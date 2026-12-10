<div align="center">

# SnapOtter（Dopame OS 版）

**压缩并转换图片 · 合并、拆分、加页码的 PDF 工具 · 视频转换、截取、转 GIF · 全部在本机完成，每个任务都有实时进度。**

[验收速查](#验收速查) • [自评分](#自评分) • [功能与验证](#功能与验证方法) • [总管](#总管助手) • [设计](#设计与实测事实) • [验证](#验证) • [已知问题](#已知问题与和上游的不同) • [English](README.md)

[![Check and build](https://github.com/0x00-Migration/app-snapotter-TJUEZ/actions/workflows/check.yml/badge.svg)](https://github.com/0x00-Migration/app-snapotter-TJUEZ/actions/workflows/check.yml)
[![End-to-end tests](https://github.com/0x00-Migration/app-snapotter-TJUEZ/actions/workflows/e2e.yml/badge.svg)](https://github.com/0x00-Migration/app-snapotter-TJUEZ/actions/workflows/e2e.yml)
![Tests](https://img.shields.io/badge/tests-108%20unit%20%2B%2038%20end--to--end-1b7f3b)
![Licence](https://img.shields.io/badge/licence-AGPL--3.0-blue)

<img src="docs/demo-images.gif" alt="四张图片转成 WebP，带总进度条" width="860">

</div>

把开源文件工具箱 [SnapOtter](https://github.com/snapotter-hq/SnapOtter) 移植到 Dopame OS。这是一次**精简重写，不是搬运代码**：上游需要 Postgres、Redis 和一组 worker（API 约 9.5 万行、前端约 11.8 万行）；而 Dopame 应用只有 1 GiB 内存的一个作用域，所以本移植保留工具和设置，把基础设施换成一个小型 Bun 后端（进程内队列、一个 JSON 状态文件、服务端推送事件 SSE）。

**平台：** Dopame OS，Linux x86_64 · **构建与测试：** acdev `1.2.3-ces.2`（主办方的 `1.2.3-ces.7` 下 CI 也通过） · **许可：** AGPL-3.0

## 验收速查

不需要安装或配置任何东西：打开就能用。如果这台机器上没有自己的图片、PDF 或视频，按“选择文件…”旁边的 **“使用样例文件”**：它会加入当前工具能用的随包样例（三张图片、两个 PDF 或一段短视频）。总管也能用它们：`list_files` 的 root 填 `samples`，之后任何动作都可以用 `{"root":"samples","path":"sample-a.pdf"}`。

| # | 核心功能 | 这样做 | 应当看到 |
|---|---|---|---|
| 1 | 上传图片、压缩、转换格式 | 标签“压缩并转换图片” → **“使用样例文件”** → “输出格式”选 **WebP** → **“开始”** | 三个任务完成，各自显示压缩前后的大小和节省比例，例如 `sample-photo-1.png → sample-photo-1.webp` |
| 2 | 合并两个 PDF | 标签“合并 PDF” → **“使用样例文件”** → **“合并成一个 PDF”** | 一个任务“已完成”：2 个文件，共 5 页 |
| 3 | 把视频转成另一种格式 | 标签“转换视频” → **“使用样例文件”** → “输出格式”选 **WebM** → **“开始”** | 进度条跟随 ffmpeg 的进度并显示剩余时间，然后“已完成”并显示新大小 |
| 4 | 批量任务实时进度 | 第 1 步已经把三个文件当作一个批次运行 | 一条总进度条，每个文件各有一条进度条和一行状态，运行中实时更新 |

关闭窗口再打开应用：任务仍然列在那里。每个动作也能在终端里调用，例如 `acdev action snapotter list_files '{"root":"samples"}'`。

## 自评分

按 [Star Hunter 活动页](https://0x00.community/zh-CN/events/star-hunter/)的规则自评。**达成** 表示已检查，证据在最后一列。两条总管加分项的依据，是在虚拟机里用真实的 Dopame 总管（MiniMax-M4）跑的一遍：[见实测](#真实总管的实测)。

### 一、迁移成功（三条都要）

| 条件 | 状态 | 证据 |
|---|:-:|---|
| 完整打包 | 达成 | 前端、Bun 后端、`sharp`、`pdf-lib` 和静态 `ffmpeg`（`bin/ffmpeg`）都在包里；没有数据库、不用网络、不在机器上装任何东西。`acdev build` 和 `acdev check --platform linux` 每次推送都在 CI 里运行。 |
| 在干净的 Dopame OS 上独立运行 | 达成 | 从一份全新的 `git clone` 构建，推进最新发布镜像（`20261205T020004Z`，acdev `1.2.3-ces.2`，Linux x86_64）上的新虚拟机：所有工具都能跑，`ffmpeg` 能在应用沙箱里运行。详见[验证](#验证)。 |
| 核心功能每项都能用 | 达成 | 下面四项核心功能，每项都有步骤；38 个端到端测试驱动真实窗口。 |

### 二、质量“优秀”（四条都要）

| 条件 | 状态 | 证据 |
|---|:-:|---|
| 一次装好 | 达成 | 不用补依赖、不用改配置、不用敲命令；包打开就能用（见上）。 |
| 数据不丢 | 达成 | 任务、结果和设置在关闭再打开后都在：在虚拟机里，24 个已完成任务重开后全部重新列出，“自动保存”开关保持开启。沙箱里常规的数据文件夹放在内存里，所以后端把数据存进磁盘上的文件夹（见[设计与实测事实](#设计与实测事实)）。 |
| 跑得稳 | 达成 | 在最新镜像上把整个功能清单连续跑了两遍：24 次调用，24 个任务完成，没有失败，虚拟机日志里没有错误或内存不足的记录。38 个端到端测试通过（连续三轮），1080p 转换峰值 **569 MiB**（上限 1 GiB），损坏的文件只让它自己的任务失败，并给出能看懂的提示。 |
| README 说实话 | 达成 | 用法、和上游的不同、已知问题都写在下面。没有列出不能用的功能。 |

### 三、得分

| 项目 | 可得 | 自评 | 依据 |
|---|:-:|:-:|---|
| 难度档位（A 档） | 30 | **30** | 档位由主办方确定；项目为“优秀”才计分。 |
| 总管能操作 | +10 | **+10** | 所有控件都是带标签的原生元素；进度条是带数值的 `role="progressbar"`；滑块和输入框都能读出文字。38 个端到端测试只靠角色和标签找元素，和总管看到的是同一份语义树。在[真实实测](#真实总管的实测)里，窗口跟着总管的调用实时变化（标签页切换、任务和批量进度条出现）。 |
| 总管能调用 | +15 | **+15** | 声明了 19 个动作，覆盖四项核心功能和所有新增工具。在虚拟机里，真实的总管拿到大白话任务后自己找到并调用了它们（`list_files`、`compress_image`、`merge_pdfs`、`convert_video`、`convert_batch`、`get_status`、`list_jobs`，全部 *ok*）；`acdev action` 也把 19 个都跑过（24 次调用，两轮）。 |
| 新功能（每个 +5，最多 +20） | +20 | **+20** | 核心清单之外的七个功能（见下），每个都有步骤和测试；**只需四个就封顶**。 |
| **合计** | **75** | **75** | |

## 功能与验证方法

打开应用：工具标签在左上，任务列表在右边；右上角显示“实时更新已开启”表示后端已连接。界面语言跟随系统（English 和简体中文）。

### 核心功能

| # | 功能 | 验证方法 |
|---|---|---|
| 1 | **上传图片、压缩、转换格式** | 标签“压缩并转换图片” → “选择文件…”（或把图片拖进窗口）→ “输出格式”（JPEG、PNG、WebP、AVIF、GIF、TIFF，或保持原格式），再选“按质量”或“压到指定体积”（KB），可选“最大宽度” → “开始”。任务显示压缩前后的大小和节省比例；“另存为…”可选位置，“存到‘下载’”存入下载文件夹。 |
| 2 | **合并两个（或更多）PDF** | 标签“合并 PDF” → 添加两个以上 PDF → 用“上移/下移”排好顺序 → “合并成一个 PDF”。结果显示页数。只有一个文件会被拒绝并提示；损坏的 PDF 只让该任务失败，并写出文件名。 |
| 3 | **把视频转成另一种格式** | 标签“转换视频” → 选一个视频 → “输出格式”（MP4、MOV、WebM、AVI、MKV）和“质量”（高、均衡、小） → “开始”。进度条跟随 ffmpeg 的真实进度，并显示剩余时间。 |
| 4 | **批量任务实时进度** | 一次选多个文件再“开始”。它们作为一个批次运行：一条总进度条，每个文件各有一条进度条和状态；某个文件失败不影响其他文件。“显示”可筛选列表（全部任务、等待和处理中、已完成、失败或已取消）。 |

<table>
<tr>
<td width="50%" align="center"><img src="docs/demo-merge-pdf.gif" alt="按选定顺序合并两个 PDF"><br><sub>按选定顺序合并两个 PDF</sub></td>
<td width="50%" align="center"><img src="docs/demo-video.gif" alt="视频转 WebM，进度条在走"><br><sub>视频转换：实时进度和剩余时间</sub></td>
</tr>
</table>

### 新增功能（核心清单之外）

每一项都能在窗口里直接试，有端到端测试，也各有一个总管动作。

| # | 功能 | 验证方法 |
|---|---|---|
| 5 | **图片预览与前后对比滑块** | 在图片标签添加图片 → “预览第一张图片…”。弹出窗口显示按当前设置保存后的样子和两个大小；“对比”滑块（方向键、*End*）在原图和结果之间移动；改“质量”会重新生成预览；“采用这个质量”把它写回设置。图片最大 32 MB。 |
| 6 | **图片转 PDF** | 标签“图片转 PDF” → 添加图片 → 排序 → “页面大小”（与图片相同、A4、Letter；宽图会让页面横过来）→ “合成一个 PDF”。 |
| 7 | **拆分 PDF** | 标签“拆分 PDF” → 添加 PDF → “保留的页码”，如 `6, 2-3` 或 `8-`（写的顺序就是保留的顺序）→ “开始”。写超过末页会报错并给出真实页数。 |
| 8 | **PDF 加页码** | 标签“PDF 加页码” → “位置”（六种）、“样式”（`3` 或 `3 / 12`）、“起始页码” → “开始”。 |
| 9 | **截取视频** | 标签“截取视频” → “开始”和“结束”可写秒数（`90`）或时间（`1:30`；结束留空 = 到结尾）→ 格式和质量 → “开始”。剪得很准（截出的部分会重新编码）；开始时间超过视频长度会提示视频有多长。 |
| 10 | **视频转 GIF** | 标签“视频转 GIF” → 开始时间、时长（1–30 秒）、宽度、每秒帧数 → “开始”。动图结果直接显示在列表里。 |
| 11 | **提取音频** | 标签“提取音频” → MP3、M4A、Ogg（Opus）或 WAV 和质量 → “开始”。没有声音的视频会明说。 |

窗口里还有更早加的：每个任务和每个批次的**剩余时间**、失败或取消任务的**重试**、**状态筛选**，以及**自动把结果存到“下载”**（重启后仍记得）。

<table>
<tr>
<td width="50%" align="center"><img src="docs/demo-preview.gif" alt="带前后对比滑块的预览窗口"><br><sub>带前后对比滑块的预览</sub></td>
<td width="50%" align="center"><img src="docs/demo-tools.gif" alt="拆分 PDF、视频转 GIF、截取视频"><br><sub>拆分 PDF、视频转 GIF、截取视频</sub></td>
</tr>
</table>

## 录屏

在真实运行时（Linux x86_64 的 Dopame OS 会话）里录制，脚本在 `demo/`（`acdev test demo/ui.e2e.ts demo/tools.e2e.ts demo/agent.e2e.ts`，不属于 CI），用的图片是 `demo/assets/chibi.png`。

## 总管（助手）

**总管能操作窗口。** 所有控件都是带标签的原生元素（按钮、标签页、下拉框、开关、数字和文本输入框），进度条是带数值的 `role="progressbar"`，选文件和拖放走常规浏览器路径，对话框有标签。总管可以切换工具、设置参数、添加文件并按“开始”。

**总管能调用应用。** 应用在 `acde.config.jsonc` 中声明了 19 个动作，由 `src/action-defs.js` 经 `bun scripts/gen-actions.js` 生成（有测试保证两者一致）。总管不需要文件路径：它只说文件夹（*documents、pictures、videos、downloads*，即应用声明的根目录）和其中的相对路径。

| 动作 | 作用 |
|---|---|
| `get_status`、`list_files` | 应用状态；列出文件夹，并标明每个文件的类型（图片、PDF、视频） |
| `compress_image` | 一张图片：压缩和/或转换 |
| `merge_pdfs`、`split_pdf`、`number_pdf`、`images_to_pdf` | PDF 工具 |
| `convert_video`、`trim_video`、`video_to_gif`、`extract_audio` | 视频工具；等待期间持续汇报进度 |
| `convert_batch` | 任何单文件工具作用于多个文件，作为一个批次，每个文件一个结果 |
| `list_jobs`、`get_job`、`save_result` | 读取任务（可按状态筛选，含进度和剩余时间）；把结果存入“下载” |
| `retry_job`、`cancel_job` | 重试失败的任务；停止运行中的任务 |
| `remove_job`、`clear_finished` | 移除任务及其暂存结果（标注为破坏性操作，系统会先征求确认） |

<div align="center">
<img src="docs/demo-assistant-actions.gif" alt="助手动作依次调用时的窗口" width="860">
</div>

> [!NOTE]
> 上面的录屏是脚本发出的调用，和 `acdev action` 的调用方式相同，并没有语言模型参与；窗口底部的说明条写出当前动作的名字。下一节才是真实的总管。

### 真实总管的实测

在一台全新的 Dopame OS 虚拟机（镜像 `20261203T130147Z`，Linux x86_64）里，用这一版的包，对 Dopame 总管（模型 **MiniMax-M4**）输入了四个大白话任务（任务原文是英文，因为虚拟机的输入是用键盘事件逐字敲进去的）。事先没有给它任何提示：它自己列文件夹、读每个动作的说明、填参数、调用动作，应用窗口同时跟着变化。模型 key 只填在虚拟机的设置里，不在这个仓库里。

| # | 输入的话 | 总管做了什么 | 应用里的结果 |
|---|---|---|---|
| 1 | “In SnapOtter compress hero.png from my Pictures folder to webp at quality 60 and tell me the before and after sizes.” | `list_files` → `compress_image` → `get_job` | 106 KB → 9.3 KB（−91 %），341×210 |
| 2 | “Now merge a.pdf and b.pdf from my Documents folder into one PDF … a.pdf first, and tell me the page count.” | `list_files` → `merge_pdfs` | 合成一个 PDF，5 页（3 + 2），`a.pdf` 在前 |
| 3 | “Next convert holiday.mp4 from my Videos folder to webm with small quality … and tell me the sizes.” | `list_files` → `convert_video` | 4.1 MB → 2.6 MB，1280×720，12 秒 |
| 4 | “Finally compress b0.png, b1.png and b2.png … together as one batch to jpg at quality 70 … tell me the batch progress and how many finished.” | `convert_batch` → `get_status` → `list_jobs` | 批量条显示 *3 / 3 已结束*，约 524 KB → 74 KB（−86 %） |

10 次调用全部 *ok*（系统日志里每次都有 `apps.operate … snapotter.<动作> … ended: ok`），没有任务失败，虚拟机日志里也没有这个应用的错误。页面读不回来时，总管会如实说明数字来自应用自己的任务列表，而不是瞎猜。

<details>
<summary>四个任务的截图</summary>

<img src="docs/assistant-real-compress.png" alt="任务 1：总管报告压缩结果，任务出现在应用里" width="860">

<img src="docs/assistant-real-merge.png" alt="任务 2：总管把两个 PDF 合成 5 页，应用切到了合并 PDF 页" width="860">

<img src="docs/assistant-real-video.png" alt="任务 3：总管转换了一个视频，任务出现在应用里" width="860">

<img src="docs/assistant-real-batch.png" alt="任务 4：总管跑了三个文件的批量，批量条显示 3 / 3 已结束" width="860">

</details>

#### 第二次实测：最新镜像，以及确认弹窗

2026-12-07 从 GitHub 全新克隆了仓库（提交 `e8b6de7`），像 CI 一样先 `bun install --frozen-lockfile`，再用 `acdev push`（acdev `1.2.3-ces.2`）推进一台由最新发布镜像 `20261205T020004Z` 启动的新虚拟机。12 次调用的清单连续跑了两遍（24 个任务，全部完成，没有失败；关闭再打开应用后 24 个都还在）。然后又给真实的总管（MiniMax-M4，key 只填在虚拟机设置里，用完已删除）下了四个大白话任务：

| # | 输入的话 | 结果 |
|---|---|---|
| 5 | “use snapotter to compress hero.png from the pictures folder to webp with quality 70” | 完成：108,734 → 9,980 字节（−91 %）。因为之前的调用已经留下两份，这次存成 `hero (3).webp`；总管自己也说明了这一点。 |
| 6 | “please clear all the finished jobs in snapotter” | 系统弹出确认（`app.operate`，应用 `snapotter`，动作 `clear_finished`，风险 `destructive`，默认“只这一次”）。点了**拒绝**：什么都没删（25 个任务还在），总管没有再试，重新列了一遍任务并说明了情况。 |
| 7 | “ok i changed my mind, please clear the finished jobs in snapotter now” | 同样的确认；点了**允许**：25 个已完成任务被删掉，窗口显示“没有任务”，总管说已经存进“下载”的结果不受影响。 |
| 8 | “merge b.pdf and then a.pdf from the documents folder into one pdf using snapotter” | 完成：5 页，`b.pdf` 在前，1,656 字节。 |

所以用真实总管走通了确认的两个方向：拒绝就什么都不变，允许才会执行。有一点要知道：总管面板里的小提示只写“app.operate，一个 Agent 请求”；动作名和风险类型在“去确认”打开的确认页上。这些文字是系统的，不是应用的。这个镜像里用户的文件夹是中文名（图片、文档、视频），`pictures`、`documents`、`videos` 这几个根目录指向它们，总管也是这样称呼的。

<details>
<summary>第二次实测的截图</summary>

<img src="docs/assistant-approval-confirm.png" alt="系统确认页：应用 snapotter，动作 clear_finished，风险 destructive，按钮“拒绝”和“允许”" width="860">

<img src="docs/assistant-approval-denied.png" alt="点了拒绝之后：25 个已完成任务仍在 SnapOtter 里" width="860">

<img src="docs/assistant-approval-allowed.png" alt="点了允许之后：总管报告删掉了 25 个任务，列表为空" width="860">

<img src="docs/assistant-real-merge-2.png" alt="总管把 b.pdf 和 a.pdf 合成了五页" width="860">

</details>

没有覆盖的：很长的任务（只给模型下了短任务），以及确认弹窗里“记住这次的回答”的选项（只用了“只这一次”）。

可以对总管这样说：

- “把图片里的 `holiday/beach.png` 压缩到 200 KB 以内，转成 WebP。”
- “把文档里的 `contract-a.pdf` 和 `contract-b.pdf` 合并，再加上页码。”
- “把 `report.pdf` 的第 3 到 5 页留下来。”
- “把视频里 `clip.mov` 的第 10 到 15 秒做成 GIF，宽 400 像素。”
- “把 `talk.mp4` 的声音存成 MP3。”
- “把图片里 `trip` 文件夹的所有图片转成 JPEG，质量 70，宽度不超过 1600 像素。”
- “视频转换进行得怎么样了？” / “把失败的那个重试一下” / “清掉已完成的任务。”

较小的模型可能把数字当文本传（“80”）；各动作的参数模式两种都接受。未知参数和不存在的文件会得到明确的错误提示，而不是崩溃。

## 设计与实测事实

```mermaid
flowchart LR
  subgraph Page["页面（原生 JS，中英文）"]
    UI["工具、待处理文件、<br/>任务列表、预览"]
    ACT["总管动作<br/>(acde:actions)"]
  end
  subgraph Backend["Bun 后端 (server.ts)"]
    API["HTTP + SSE<br/>/api/*"]
    Q["任务队列<br/>同时 2 个，视频 1 个"]
    S[("state.json<br/>上传、结果")]
  end
  UI -- "8 MiB 分块, fetch" --> API
  ACT --> UI
  API -- "/api/events (SSE)" --> UI
  API --> Q --> S
  Q --> SH["sharp<br/>图片"]
  Q --> PD["pdf-lib<br/>PDF"]
  Q --> FF["bin/ffmpeg 6.0<br/>视频、音频、GIF"]
```

以下是在 Dopame OS（acdev 1.2.3，最新镜像的虚拟机）上实测得到的事实，它们决定了设计：

- **内存。** 应用、页面、后端和它启动的所有进程共用 1 GiB。用 libvpx 默认设置转 1080p 曾达到 961 MB。现在 ffmpeg 使用 `-threads 2`、x264 `veryfast`、VP9 `-cpu-used 4 -row-mt 1 -lag-in-frames 10`，同一时间只转一个视频；1080p 转换在虚拟机里峰值为 **569 MiB**。即使 ffmpeg 仍被系统杀掉，任务也会带着说明失败，应用不会挂。
- **数据放在哪里。** 在虚拟机的应用沙箱里，`/home/<用户>` 是内存盘（tmpfs），`ACDE_APP_DATA`（`~/.local/share/acde/apps/<id>`）没有从磁盘挂进来：写进去的数据在应用关闭后就没了。后端会读取 `/proc/self/mountinfo`，发现 `ACDE_APP_DATA` 在内存里时，改用应用的私有文件夹（`~/.local/share/acde/files/<id>`）（`server/datadir.ts`，用真实沙箱的挂载表做了单元测试）。`acdev dev` 下行为不变。
- **空闲超时。** Bun 会切断安静超过 10 秒的连接。后端设置 `idleTimeout: 0`，事件流每 4 秒发一次心跳，且不会为长任务挂住请求：转换请求立即返回任务 id，之后通过 `GET /api/events` 汇报。
- **大文件。** 运行时里单次上传 200 MB 以上会失败；文件按 8 MiB 分块上传并带重试（300 MB 不到一秒）。结果通过 `acde:fs` 按 8 MiB 分块保存，或通过保存对话框。
- **视频预览。** 运行时里 `<video>` 能播 WebM，但播不了 H.264 的 MP4（缺 GStreamer 插件），所以应用不播放视频，而是展示任务做了什么。GIF 结果会直接显示。
- **进度条。** 渲染器不给 `<progress>` 上样式，所以进度条是画出来的 `div`，带 `role="progressbar"`、`aria-valuenow` 和文字标签。
- **永远没有回应的请求。** 运行时偶尔不回应某个请求（这个应用和 jan 都遇到过）。所以页面发出的每个请求都有 30 秒的时限，超时就再发，最多再发三次；创建任务的请求带有编号，重复的请求得到第一次的答案，不会产生第二个任务（有单元测试）。
- **滑块。** 这个运行时里 `fill()` 设不了 range 输入；预览里的质量用数字输入框，对比滑块用键盘操作。

<details>
<summary><b>文件一览</b></summary>

```
index.html, src/        页面：原生 JS，无框架，中英文本地化
server.ts               启动存储并创建 HTTP 应用
server/app.ts           路由：/api/health、/api/events（SSE）、/api/uploads、/api/jobs、/api/batches、/api/preview
server/queue.ts         任务存储：队列（同时 2 个，视频 1 个）、SSE 分发、持久化
server/convert.ts       sharp、pdf-lib、ffmpeg 转换器及错误映射
server/formats.ts       格式、文件名、ffmpeg 参数、时间和页码范围解析
server/tools.ts         九个工具：各自接受什么文件、哪些要跑 ffmpeg
server/datadir.ts       选择磁盘上的数据文件夹
bin/ffmpeg              静态 ffmpeg 6.0，Linux x86_64（见 THIRD_PARTY_NOTICES.md）
demo/                   录制上面 GIF 的脚本
```
</details>

## 验证

| 内容 | 结果 |
|---|---|
| `bun test` | 108 个单元和 API 测试：格式与 ffmpeg 参数、时间和页码范围解析、设置、用真实图片、PDF、视频走完整 HTTP API、预览、数据文件夹的选择、剩余时间、动作列表。其中 7 个视频测试只在 Linux x86_64 上运行，因为内置的 ffmpeg 在那里才能跑。 |
| `acdev test e2e` | 38 个端到端测试，在全新的空会话里驱动真实窗口：每个工具、拖放和选择器、PDF 排序、批次和失败文件、自动保存、筛选、重试、移除/清空、预览和滑块、窄窗口和深色模式、真实转换及进度、取消、每个总管动作、各种错误情形。连续三轮无失败。 |
| CI | 每次推送运行 `Check and build`（单元测试、`acdev check --platform linux`、`acdev build`）和 `End-to-end tests`。 |
| Dopame OS 虚拟机 | 把包推进全新虚拟机；两轮共 24 次动作调用全部成功；真实总管（MiniMax-M4）做了四个大白话任务，10 次调用全部 ok；2026-12-07 在最新镜像上又做了四个，其中破坏性动作的确认拒绝了一次、允许了一次；关闭再打开后任务和设置都在；1080p 转换峰值 569 MiB；虚拟机日志里没有这个应用的错误。 |

## 独立审查

四位审查员各自在代码的只读副本上工作，检查清单取自开源的审查 skill：[zrack/security-audit-skill](https://github.com/zrack/security-audit-skill)（先有证据，每条问题标严重度和把握，写明哪些没查）、[tmthang86/testing-skills](https://github.com/tmthang86/testing-skills)（“假绿”：测试通过了但什么也没证明）和 [saizul/testing-qa-skills](https://github.com/saizul/testing-qa-skills)（覆盖缺口、故意改坏代码的变异检查）。两位查安全和稳健性，两位查测试是否太弱。每一条问题都先在代码里读到再修，没有一条是照单全收的。（这些 skill 本身没有安装，只借用了它们的方法。）

| 发现 | 修复 |
|---|---|
| 超过 120 个字符的文件名会丢掉 `.png`，随后被当成“不是图片”拒绝 | 名字从中间缩短，扩展名保留，总长保持在 200 字节以内（中文和 emoji 每个最多 4 字节） |
| 读不出来的 `state.json` 会在下次保存时被空历史覆盖 | 原文件保留为 `state.damaged-*.json`，日志里有一行说明 |
| 超大图片（原来的上限是 4 亿像素）可能用掉超过 1 GiB | 上限改为 1 亿像素，并给出清楚的提示 |
| *拆分 PDF* 里重复的页码范围可以要求几万页 | 最多 5000 页 |
| 上传可以声明任意大小；远处的一块数据会让文件看起来已完整；`offset=abc` 会弄坏上传 | 最多 8 GB；偏移必须是整数；只有每个字节都写入才算*完整*；声明过大的请求体在读取前就被拒绝 |
| 意外错误的提示里带着文件夹路径 | 改成通用提示，细节只留在日志里 |
| 崩溃后留下的结果文件夹会一直留着 | 启动时清理；结果文件带 `nosniff` 发出 |

**测试是用“改坏代码”的办法检查的。** 一次一个地放进 26 个故意的错误（比较写反、设置被忽略、合并顺序反了、漏了清理……）：旧测试只发现了 **4** 个（其余里有一个其实无害）。补上 31 个测试后（共 108 个，其中 7 个视频测试只在 Linux 上运行），再试其中 21 个（大多是旧测试漏掉的），全部被发现。

**看到了但没有改：** 取消图片或 PDF 任务时，它会把当前这一步做完（之后标成已取消，但在结束前一直占着名额）；本地 API 没有检查 *Origin*（别的网页能不能访问到后端取决于运行时，这次审查看不到）；对恶意视频没有大小限制，也没有限制 ffmpeg 能打开什么，而且内置的 ffmpeg 是 6.0；同一时刻的两次自动保存可能选中同一个文件名；CI 里安装 acdev 时固定了版本但没有校验和。这次审查没有在真实的 Dopame OS 虚拟机里跑，也没有读运行时本身。

## 已知问题与和上游的不同

- **比上游小得多。** SnapOtter 有 200 多个工具、账号、API、流水线和本地 AI（去背景、放大、OCR）。本移植是四项核心功能加七个工具；没有登录、没有给其他程序用的 REST API、没有流水线、没有 AI。
- **视频播放。** 窗口不播放视频（运行时里没有 H.264）；它汇报大小和时长，GIF 会直接显示。
- **大文件。** 预览限 32 MB 以内的图片。转换本身没有大小限制，但很大的视频要花很久，并且为了不超过 1 GiB，同一时间只转一个视频。
- **总管的实测规模不大。** 只有一个模型（MiniMax-M4）在两台虚拟机里做了八个短任务；别的模型对参数的写法可能不同（以文字形式传来的数字是接受的）。破坏性动作的确认弹窗用真实的总管各走了一次（拒绝、允许）；“记住这次的回答”的选项没有试。
- **PDF 转图片、OCR、压缩 PDF** 没有做（没有能放进内存上限的渲染器）。
- **结果是副本。** 转换后的文件在保存之前留在应用内；“移除”会删除应用内的副本（已保存的文件不受影响）。

## 开发

请用 acdev `1.2.3-ces.2`，也就是 Star Hunter 指南指定的版本（`curl -fsSL https://dl.0x00.community/ces/acdev/ces-2/install.sh | sh -s -- --version 1.2.3-ces.2`）。下面所有测试在这个版本下都通过。

```sh
bun install
acdev dev                       # 在 acdev 运行时中运行
bun test                        # 单元和 API 测试
acdev test e2e --timeout 90000  # 端到端测试
bun scripts/gen-actions.js      # 修改 src/action-defs.js 之后运行
acdev check --platform linux
acdev build
```

## 许可

与上游一样采用 AGPL-3.0（见 `LICENSE`）。内置的 FFmpeg 构建为 GPL；源码、校验和及其他第三方组件见 `THIRD_PARTY_NOTICES.md`。
