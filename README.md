# Noteweave

**把新学到的内容，写回你已经在用的笔记。**

Noteweave 是一款面向本地 Markdown 笔记库的桌面学习助手，支持 macOS 和 Windows。打开已有的文件夹，就可以查找原文、围绕笔记练习，或把课件、照片和录音整理进合适的章节。每次修改都会先展示差异，由你决定是否写入。

![Noteweave 对话示例，讨论 Dijkstra 算法的非负边权条件](docs/images/reading.png)

[快速开始](#快速开始) · [整理课件](#把一页课件补进旧笔记) · [个人风格](#让它沿用你的写法) · [素材格式](#素材与依赖) · [数据与隐私](#数据与隐私) · [开发](#开发与测试)

## 快速开始

从源码运行需要 **Node.js 24+**、npm 和 Git。在终端执行以下命令，应用会打开独立的桌面窗口。

```sh
git clone https://github.com/Lucky-Forrest923/Noteweave.git
cd Noteweave
npm ci
npm run desktop
```

1. 点击 **选择笔记库**，打开存放 `.md` 文件的目录。
2. 切到 **检索**，输入一篇笔记的标题或正文里的短语。这个步骤在本机完成，无需 API Key。
3. 展开左下角的 **模型设置**，填入 API Key，再切到 **对话** 提问。默认使用百炼，也可以换成兼容 Chat Completions 的服务。

| 设置 | 默认值 | 命令行环境变量 |
| --- | --- | --- |
| 服务地址 | `https://dashscope.aliyuncs.com/compatible-mode/v1` | `NOTE_API_BASE` |
| 模型 | `qwen3.8-max` | `NOTE_MODEL` |
| API Key | 在当前窗口输入 | `NOTE_API_KEY`，百炼也可用 `DASHSCOPE_API_KEY` |

如果已有打包好的应用，macOS 打开 `Noteweave.app`，Windows 解压完整目录后运行 `Noteweave.exe`，无需另装 Node.js。处理某些素材仍需[本机工具](#素材与依赖)。

## 把一页课件补进旧笔记

假设你已经写过 Dijkstra 算法的流程，但漏记了老师用来解释负权边的反例。

1. 在 **检索** 中搜索 `Dijkstra`，找到 `算法/最短路径.md`。
2. 切到 **整理素材**，点击回形针添加课件或板书照片，写明修改范围。

   > 只补充「Dijkstra 算法」一节。沿用原来的符号，用课件里的三顶点反例解释负权边为什么会让算法出错。保留已有推导，其他章节不要改。

3. 核对预览顶部的目标路径，逐行检查新增和删除的内容。若解释跳过了关键步骤，输入「把每次取出的顶点和距离写出来」，按回车修订。
4. 确认后点击 **写入笔记**。如果只想保留一份独立讲义，选择 **导出 Markdown**，在系统保存窗口指定桌面或其他目录。

![修改提案示例，显示目标路径、修改理由和逐行差异](docs/images/proposal.png)

写入前，Noteweave 会检查目标文件是否仍与生成提案时一致。如果你在其他编辑器里修改过原文，请根据最新内容重新生成提案。导出时也请使用尚未被占用的文件名。

## 用已有笔记复习

在 **学习** 中输入「我想弄懂 Dijkstra 算法为什么可以提前确定一个顶点的最短距离」。Noteweave 会从库中选取最多三篇相关笔记，先出一道诊断题，再根据你的回答讲解和追问。

- **继续上次的课**　重新打开同一笔记库，选择原会话即可续学。每个会话保存一个学习主题，换主题时新建会话。
- **留下复习记录**　回答第一道题后，点击 **学习转笔记**，预览准备追加到第一篇来源笔记的小结。小结包含最近一次作答原文，写入前请核对目标。
- **探索还没想清的问题**　在 **对话** 中描述初步想法。模型可以自行选择头脑风暴，逐轮澄清需求。讨论结束后，点击 **讨论转笔记** 查看草稿。

## 让它沿用你的写法

一次性的要求可以直接写在任务里，例如「保留证明过程，把例题放到定理后面」。如果希望多次复用同一种写法，可以用命令行从 1–8 篇亲写笔记生成风格指南。

以下示例使用 macOS 或 Linux 的 shell 语法，在项目根目录运行。请将笔记库和文件路径换成自己的，并为需要模型的命令配置上面的环境变量。

```sh
VAULT="$HOME/Notes"
node src/cli.ts --vault "$VAULT" learn-style "算法/最小生成树.md" "算法/拓扑排序.md"
node src/cli.ts --vault "$VAULT" style
node src/cli.ts --vault "$VAULT" remember "算法笔记" "先写适用条件，再写证明和复杂度"
```

风格指南保存在 `.note-agent/style.md`，可直接编辑。重新运行 `learn-style` 会覆盖它。使用 `memory` 查看长期偏好，使用 `forget 偏好ID` 移除某条偏好。移除偏好会保留原始对话。

<details>
<summary>更多命令行示例</summary>

### 检索和对话

```sh
node src/cli.ts --vault "$VAULT" search "最短路径" --scope "算法"
node src/cli.ts --vault "$VAULT" chat --session "图论复习"
node src/cli.ts --vault "$VAULT" sessions
```

交互会话支持 `/素材`、`/追问`、`/回顾`、`/保存`、`/修改`、`/确认` 和 `/退出`。同名会话可以在桌面窗口和命令行之间接续。

### 指定范例和写入位置

```sh
node src/cli.ts --vault "$VAULT" draft "$HOME/Downloads/图论.pptx" \
  --target "算法/最短路径.md" \
  --example "算法/最小生成树.md" \
  --task "只补充负权边反例"
```

`--target` 和 `--example` 使用库内相对路径。运行后，复制输出中的提案 ID 替换下面的占位符。

```sh
node src/cli.ts --vault "$VAULT" proposals
node src/cli.ts --vault "$VAULT" show 提案ID
node src/cli.ts --vault "$VAULT" revise 提案ID "保留原来的数学符号"
```

修订会产生新提案。核对新版 ID 和差异后，按需选择写入或导出。

```sh
node src/cli.ts --vault "$VAULT" apply 新提案ID
# 或者导出独立文件
node src/cli.ts --vault "$VAULT" export 新提案ID "$HOME/Desktop/图论复习.md"
```

</details>

## 素材与依赖

按需要安装下表中的工具，并确保应用能找到相应的可执行文件。图片、课件插图和扫描页需要支持视觉输入的模型。

| 素材 | 读取方式 | 额外要求 |
| --- | --- | --- |
| Markdown、TXT、CSV、SRT、VTT | 读取 UTF-8 文本 | 无 |
| PNG、JPEG、WebP | 直接发送原图 | 视觉模型 |
| HEIC、HEIF、AVIF、TIFF、GIF 等 | 转换成静态 PNG 预览，保留原件 | macOS 优先使用 `sips`，其他情况使用 ImageMagick 7 和对应解码器 |
| DOCX、XLSX、PPTX | 提取正文、表格、公式与缓存值、幻灯片备注和内嵌图片 | Python 3 |
| DOC、XLS、PPT、EMF、WMF | 转换旧版文档和矢量图片，包括课件内嵌的 EMF、WMF | LibreOffice，Office 文档另需 Python 3 |
| PDF | 按页提取文本，缺少文本层时渲染页面 | Poppler 的 `pdftotext` 和 `pdftoppm` |
| MP3、WAV、M4A 等 | 通过 `audio/transcriptions` 获取带时间戳的字幕 | 支持 SRT 的转写服务，或在「整理素材」中同时导入同目录的同名音频和 .srt 文件 |

单个素材上限为 **24 MB**。每份 PPTX 最多处理 48 张内嵌图片，每份 PDF 最多渲染 12 个扫描页，超过时请分段导入。文本超过 65,000 字符时，程序会按问题选取片段，建议在任务中写明章节和关键词。

找不到本机工具时，可通过 `NOTE_PYTHON` 和 `NOTE_SOFFICE` 指定可执行文件路径。转写模型默认为 `whisper-1`，可用 `NOTE_ASR_MODEL` 调整。

## 数据与隐私

**确认写入前，目标笔记保持原样。** 导入素材、对话和生成提案的过程中，程序已经可能在笔记库中创建以下目录。

| 位置 | 内容 |
| --- | --- |
| `note-sources/` | 导入的素材原件，部分笔记会通过相对链接引用它们 |
| `.note-agent/` | 会话原文、摘要、学习进度、偏好、风格指南、转写缓存和含修改前后全文的提案 |

备份、同步或分享笔记库时，请一并检查这两个目录。桌面应用保存笔记库路径、服务地址和模型名，窗口中输入的 API Key 不写入设置文件。

- **本地检索** 按文件名、英文词、中文单字和双字匹配 Markdown。无需向量数据库，`--scope` 仅限制检索目录，会话和偏好仍在库内共享。
- **模型请求** 可能包含问题、相关笔记片段、历史对话、风格范例和附件。使用云端服务前，请确认这些内容适合发送给所选服务商。
- **联网检索** 由模型在对话中按需调用，当前依赖百炼的 HTTPS 端点和 API Key。单独使用「检索」只搜索本地笔记。
- **长对话** 在未摘要历史超过 8 轮或序列化后超过 16,000 字符时增量压缩，尽量保留最近 3 轮原文。压缩不会删除本地对话记录。

## 开发与测试

桌面界面使用 Electron 和 TypeScript。桌面端与 CLI 共用同一套笔记处理逻辑。

| 模块 | 主要职责 |
| --- | --- |
| [desktop/](desktop/) | 窗口、Markdown 排版、附件选择与差异审阅 |
| [chat.ts](src/chat.ts) · [context.ts](src/context.ts) · [web.ts](src/web.ts) | 对话、工具选择、上下文压缩和联网检索 |
| [agent.ts](src/agent.ts) · [vault.ts](src/vault.ts) | 选择目标、生成提案、校验原文和写入文件 |
| [lesson.ts](src/lesson.ts) · [profile.ts](src/profile.ts) | 逐轮教学、进度恢复和风格学习 |
| [model.ts](src/model.ts) · [documents.ts](src/documents.ts) · [images.ts](src/images.ts) | 模型请求、素材解析和图片转换 |

```sh
npm run typecheck
npm run desktop:build
npm test
```

测试使用临时笔记库和模拟模型响应。图片转换测试需要本机解码器。安装 LibreOffice 后，可运行 `NOTE_TEST_OFFICE=1 npm test` 加测 EMF、WMF 和课件内嵌图片。

运行 `npm run package:mac` 或 `npm run package:win` 生成对应平台的分发目录，输出位于 `dist/`。
