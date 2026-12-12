# Noteweave

在桌面应用里说「保存到桌面」，生成的提案可通过「导出 Markdown…」确认系统桌面的文件名与位置。库内提案也可另存为 Markdown。

对话中的笔记任务由模型结合上下文选择素材和目标。可以要求整理当前附件、重读本会话的旧附件、提炼讨论或原样保存上一条回答。保存前可预览提案，外部文件路径通过系统保存窗口确定。

面向现有 Markdown / Obsidian 笔记库的独立 TypeScript 程序。应用需要一个兼容 Chat Completions 的模型端点。

## macOS 与 Windows 桌面窗口

解压对应平台的包，macOS 双击 Noteweave.app，Windows 保留解压后的整个目录并双击 Noteweave.exe。Electron 内置运行环境，桌面版无需另装 Node.js，也无需在浏览器里打开。CLI 单独运行时需要 Node.js 24+。

1. 点击「选择笔记库」并选择 Markdown 文件夹。
2. 默认使用百炼 Qwen3.8 Max。在模型设置输入百炼 API Key，可将服务地址改为自己的地域工作空间 /compatible-mode/v1 地址。要切换端点或视觉模型，展开左侧「模型设置」。服务地址需包含 /v1，输入的 API 密钥仅保存在当前窗口内存中。
3. 在「对话」里提问或添加附件，在「检索」里查找原文；「整理素材」和「讨论转笔记」都会给出可审阅的差异。在输入框填入修改意见可继续修订，点击「写入笔记」提交当前版本。

选择「学习」，输入笔记标题或想弄懂的问题。老师根据检索到的笔记先提诊断题，再根据每次回答讲解并追问。每个会话保存一门课；重新打开原笔记库并选择该会话即可续学，学习新主题时新建会话。回答诊断题后可点击「学习转笔记」预览追加到首篇来源笔记的小结，确认后才写入。

开发时使用 Node.js 24+，先运行 `npm ci`，再运行 `npm run desktop`。使用 `npm run package:mac` 或 `npm run package:win` 构建各平台的分发目录。

Office 文档需要 Python 3，PDF 需要 Poppler，EMF、WMF 和旧版 Office 文件需要 LibreOffice。Windows 读取 HEIC 等需转换的图片时需要 ImageMagick 7 及相应解码器。请确保命令在 PATH 中，可通过 NOTE_PYTHON、NOTE_SOFFICE 指定 Python 和 LibreOffice 路径。

## 上下文和工具边界

Agent 在普通对话中可连续调用本地检索、笔记片段读取、会话附件重读和联网检索，再根据结果回答或准备提案。每轮对话最多执行六次此类工具操作。引用会对照实际读取的笔记片段校验。上传文档时自动解析。「检索」按钮用于单独查询本地 Markdown。

- **压缩**。每个会话有独立的增量摘要。尚未摘要的记录超过 8 轮或序列化后 16,000 字符时，将旧轮次按最多 10,000 字符分批归纳，并尽量保留最近 3 轮原文。摘要保留决定、纠正、未决事项及来源，跟随下一轮请求和讨论写回。程序用历史前缀摘要校验缓存，原始对话仍可查看。门槛按字符估算，作用范围为历史会话；附件和候选笔记分别受各自上限约束。参考 [Claude 保留近期轮次的压缩设计](https://platform.claude.com/docs/en/build-with-claude/compaction-keep-recent-turns)。
- **自动头脑风暴**。模型从当前意图和历史判断是否加载本地 Superpowers brainstorming 原文。第一次围绕具体场景发问，之后接续回答，待条件明确再整理设计。也可告诉它跳过提问。示例：“我想在社区做一个读书活动，但还没想清怎么做。”
- **自动联网**。模型识别时效或公开调研需求后生成查询。程序调用百炼的多模态 generation 流式接口，强制开启搜索，解析返回的网址与标题，再结合本地笔记回答。搜索未返回来源或鉴权失败会显示错误。搜索步骤发给百炼的内容为检索词；日常云端推理还会处理选中的笔记和附件。参考 [百炼联网搜索](https://help.aliyun.com/zh/model-studio/web-search)。
- **模型**。默认模型 ID 是 qwen3.8-max，官方公布上下文窗口 1M。桌面端和 CLI 默认使用北京百炼兼容接口，可自定义为所在地域的工作空间地址。CLI 读取 DASHSCOPE_API_KEY 或 NOTE_API_KEY。联网搜索使用同一百炼凭据。[官方规格](https://www.alibabacloud.com/help/en/model-studio/text-generation-model)
- **笔记检索**。扫描 Markdown，按英文词和中文单字、双字排序。问答读取最多五篇，每篇最多 4,000 字符。跨会话召回最多三条相关用户发言。工具由程序直接调用，目前没有 MCP 接口。

## 第一次运行

在本项目目录执行。先建立或指定一个现有笔记目录，将路径换成你自己的。

```sh
export NOTE_MODEL=qwen3.8-max
# 请先在当前环境设置 DASHSCOPE_API_KEY
node src/cli.ts --vault ~/Notes search '交付延期'
node src/cli.ts --vault ~/Notes remember '项目复盘' '保留未决问题和责任人'
node src/cli.ts --vault ~/Notes draft ~/Downloads/会议.txt --task '把本次决定补入相关项目页'
```

如果使用本机 Ollama，可显式设置 NOTE_API_BASE=http://127.0.0.1:11434/v1 和 NOTE_MODEL=qwen3:8b。百炼原生联网检索需要百炼端点。其他兼容服务可通过 NOTE_API_BASE、NOTE_MODEL 和 NOTE_API_KEY 配置。


draft 会输出提案 ID、选页理由和逐行差异；每轮处理的多份素材共同生成一篇提案。审核后用输出的 ID 写入。

```sh
node src/cli.ts --vault ~/Notes proposals
node src/cli.ts --vault ~/Notes show ID
node src/cli.ts --vault ~/Notes apply ID
node src/cli.ts --vault ~/Notes memory
node src/cli.ts --vault ~/Notes forget 偏好ID
```

要指定风格样本或目标，可附加 `--example '复盘/以往的复盘.md'`（可重复）或 `--target '项目/交付.md'`，两者均为库内相对路径。目标可以是新页。

## 聊天、回顾与写回

在同一终端里接着使用前面的模型配置：

```sh
node src/cli.ts --vault ~/Notes chat --session 日常
```

直接输入问题，或者按以下顺序体验。把路径换成自己的文件。

```text
上次复盘为什么决定延后上线？
/追问 这个决定当时依赖哪些假设？
/素材 /完整路径/会议白板.jpg
以后写项目复盘，我习惯把待验证的假设单列出来。
/保存 项目/上线复盘.md
/修改 保留原话，把行动项缩成一行
/确认
/退出
```

- 再次打开同名会话会带入历史摘要和最近轮次。用 `sessions` 查看会话。独立的 `ask '问题' --session 日常` 使用同一份记录，支持重复传入 `--file`。对话回看其他会话时，按词项匹配选取最多三条用户过往发言。所有对话原文保存在库内 .note-agent/turns/。
- 输入 `/回顾` 读取最近修改的五篇笔记。带话题的 `/回顾`、`/追问`、`/延伸` 和 `/润色` 会围绕话题检索。附带的笔记引文须与候选笔记中的文字逐字匹配。可用 `--scope 项目` 限定搜索笔记的目录。会话和个人偏好在库内共享，子目录限定只作用于检索。
- 聊天中明确表达长期偏好时，模型可提取用户原话，程序核对后保存并显示 ID。用 `memory` 查看或 `forget ID` 删除偏好。删除偏好只影响偏好表，对话原文依然可以被回顾。
- 输入「把这段讨论整理成笔记」或 `/保存`，程序将会话摘要和近期原文作为素材制作提案并展示差异。`distill --session 日常 --target 项目/复盘.md` 可在退出聊天后继续这一步。

审阅时可用 `/修改 意见` 生成新版并再次查看差异。`/确认` 写入当前聊天中最后预览的版本。退出后可以用 `revise 提案ID 意见` 继续修订。

## 个人风格画像

```sh
node src/cli.ts --vault ~/Notes learn-style '复盘/第一周.md' '复盘/第二周.md'
node src/cli.ts --vault ~/Notes style
```

选 1–8 篇亲写笔记，程序从每篇前 5,000 字符归纳结构、取舍、用词、引文和标签习惯。结果为库内可编辑的 .note-agent/style.md。重新生成会替换这个文件。对话、素材起草和讨论归档都会读取画像。画像是写作参考，本次任务和明确偏好优先。

## 素材

| 输入 | 处理 |
|---|---|
| TXT、Markdown、CSV、SRT、VTT | 读取 UTF-8 文本 |
| PNG、JPEG/JFIF、WebP | 将原图交给所选视觉模型 |
| HEIC/HEIF（含 .HEIC）、AVIF、GIF、TIFF、BMP、ICO、JPEG 2000 等 | 本机解码成 PNG 预览供模型阅读，原件按原格式归档。转换时长边最多 3072 像素。动画或多页图像取静态预览 |
| SVG、JPEG XL、PSD、部分相机 RAW 等 | macOS 优先使用内置 sips，解码失败时尝试 ImageMagick 7。Linux 使用 ImageMagick 7。具体格式取决于本机解码器 |
| EMF、WMF | 独立图片及 PowerPoint 内嵌图片均可通过 LibreOffice 转成 PNG 预览，保留原件。可通过 NOTE_SOFFICE 指定 LibreOffice 路径 |
| MP3、WAV、M4A 等音频 | 调用同一端点的 audio/transcriptions，默认 whisper-1，要求支持 SRT。结果按文件摘要缓存。端点须支持对应格式 |
| 录音与已有字幕 | 把同目录同名的两个文件显式传入，如 `draft 会谈.wav 会谈.srt`，可跳过语音识别，适用于仅提供聊天接口的服务 |
| DOCX | Python 3 标准库提取正文及表格内文字 |
| PPTX | 按演示顺序读取幻灯片文字、表格、讲者备注及内嵌图片。整理素材时，视觉模型每批最多读 4 张，再用带页码的图片记录起草。每份最多 48 张内嵌图片 |
| XLSX | 读取工作表名称、单元格地址、文本、原始值、公式及已有缓存值 |
| DOC、PPT、XLS | 通过 LibreOffice 转为现代 Office 格式后读取。可通过 NOTE_SOFFICE 指定 soffice 可执行文件 |
| PDF | 使用 Poppler 的 pdftotext 提取分页面文本；缺少文本层的页面通过 pdftoppm 渲染成图交给视觉模型，每份最多 12 张 |

每个原件上限 24 MB，超过 65,000 字符时，程序按当前问题选取相关片段，并保留首尾和偏移位置。Office 图表、复杂嵌入对象和无法解码的图片可截图导入。Excel 公式使用文件中的公式与缓存值。

## 设计

- **src/agent.ts** 管理整理任务。模型可搜索、读取候选页、起草新页或修改已有页，最多九轮。已有页通过唯一匹配的原文片段应用修改，来源保存在提案里。新页正文附带指向原件的相对链接。读取幻灯片图片和整理笔记的模型请求各有 5 分钟时限。
- **src/model.ts** 管理模型请求、素材提取和转写缓存。原件保存于笔记库 note-sources/，摘要相同的同名素材复用路径。
- **src/vault.ts** 提供文件工具。检索按文件名、英文词和中文单字/双字片段排序，模型可用别名重复查找。偏好保存于 .note-agent/memory/，每条包含适用范围。提案位于 .note-agent/proposals/，含前后全文和来源，便于审阅和备份。
- **src/cli.ts** 提供用户入口。draft 归档原件并保存提案，apply 才改写 Markdown。写入同一库时使用互斥锁和原子替换，并校验旧正文。相同提案重复执行可重试。外部编辑器不参与工具锁。若进程被强制终止而遗留 .note-agent/write.lock，确认无 apply 正在运行后可手动清除。
- **个人化** 使用显式偏好、同类历史样例和本次任务指令。通过聊天中的偏好反馈和 remember / forget 管理跨会话规则。用户可通过 --example 指出最具代表性的亲写笔记。

## 验证

`npm test` 使用临时笔记库，模拟模型和转写响应，覆盖多轮检索、图片请求、音频请求、草稿预览、写回冲突、重复应用和跨进程记忆。安装开发依赖后，可运行 `npm run typecheck` 进行严格 TypeScript 类型检查。
