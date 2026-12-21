# 学习笔记 · DSH 阅读器（v0.4.1）

### 用一道题复习多个知识点

在学习对话说「复习核物理，我在纸上做」。默认的 FIRe 先找范围内可以共用推理的到期内容，合适就串起来，零散的仍可以出短题。主考点按原来四档自评。不必上传手写过程或输入公式。

比如「复习凝聚态，最多三题，可以顺便补个小点」。队列优先找与漏项相关的直接推导和前置关系，每个候选只列一对笔记，分别给出图谱方向、建议主考点和缺口。没有历史缺口时，最早到期的笔记既可作为起点，也可作为推导结果。围绕同一张笔记优先考虑直接推导。几道题的候选不重复占用同一张笔记。同标签和弱关联仍供查询。模型要核对两端正文，判断能否共用解题过程。用同一波包的速度推导位移可以连起来，五种化学键的辨析不必塞进求势能极小值的题。

有合适的独立小点可以另列一问，占用一道题的名额。若已经有三道，就替换或留到下次。先讲新内容时保留待练状态。模型可跳过、拆分或改用更合适的组合。规划本身对复习记录没有影响。

对照解答后，只勾自己独立做对的关联步骤。若只会用半衰期算活度，这张笔记还有测核尺寸，下一次优先补测量部分。已给条件、靠提示、没考、跳过和未解决的错步都不抵扣。有遗漏时跳过，告诉模型漏了哪一步。后续题可补齐。只在本人确认整张的独立考点后，才暂缓已毕业且到期的关联笔记。确认框先显示预计回来的时间。每次直接评分之间最多暂缓一次。

说「按原 FSRS 复习」可在本轮直接看完整原队列。模型每次查询传 `mode="fsrs"`，无需清除覆盖记录。开启新一轮默认使用 FIRe。单张排期、未来预演和评分均沿用原 FSRS。未安装原生选择服务时不会暂缓。

暂缓从展示确认框的时刻起算，取当前「会了」预演间隔的一半和当前稳定度天数中的较短者。这个实验口径只改变复习建议。它不改变记忆强度、真实评分或正式到期时间。详见仓库的复习实验说明。

### 连续复习时预备下一题

开启本会话的学习模式后，可以说「连续复习凝聚态。我先在纸上做，你在后台备下一道，我说下一题再发」。可以随时追问当前题。想改后面的题就说「下一道改成符号推导，别代数字」。不想提前出题就说「停止备题」。只练一题或要求按原 FSRS 复习时不预备。

- 需要 DSH 本地子代理和本会话可用的委派工具。没有启用学习笔记、当前对话没有开启学习模式、或没有本地出题能力时不启动后台任务。Codex 单独停用仍可备题。没有常驻模型，插件加载不触发生成。
- 每个教学会话只留一题。模型用 `study_quiz_next` 的 `prepare` 选择本课到期笔记和这次要求。重新准备立即替换。当前问题、评分与反馈仍留在主会话。说「下一题」时 `take` 取用一次。若还在准备，告知进度，不自动追发。主模型负责结合最新要求核对题目和必要的计算，取题仍会有模型耗时。
- `reviewer` 取 `self`（出题员自检）、`independent`（使用本会话模型的另一个干净会话）、`codex`（可用的 Codex）。一次只选择一种。独立复核会产生额外的模型调用。后台收到结果后才定稿，主会话不重复委派。任务失败、指定服务不可用时不以未审草稿冒充通过。
- 备题工具不提交评分、题库或 FIRe 确认。子代理只读给定材料，执行时可在 DSH 子代理目录留下记录。退出学习模式、切换学科组、插件卸载或会话销毁会清空备用题。换课或结束复习时模型调用 `cancel`。取题时再次检查课程范围、笔记修订、待练项、出题规则和到期状态。未展示的题不会计为练过。任务放在内存中，重载后需要重新备题。

### 阅读器和笔记编辑

- PDF 顶栏显示当前的「连续」或「单页」模式，切换时保留阅读位置。Markdown 和 EPUB 支持输入页码后按回车跳转。
- PPTX 图文随侧栏宽度缩放。EPUB 遇到缺图时在原处提示，后面的图片仍对应原段落。
- 在当前资料内搜索，按 Enter 找下一处，按 Shift+Enter 回到上一处。跨文字块的匹配也能正确高亮。
- 笔记打开即可阅读，点击正文或表格行可编辑。按「保存」后继续输入的内容保留在编辑框里，再按一次「保存」写入。

**开发验证**　使用 Node.js 24 或更新版本。要单独核对本次改动，在仓库根目录运行

```sh
node --test test/quiz-next.test.js test/fire.test.js test/quiz-follow-up.test.js test/study-links.test.js
node --test test/material-search-ui.test.js test/text-search.test.js test/reader-navigation.test.js test/pdf-mode-position.test.js test/note-live-preview.test.js test/ui-contract.test.js
node scripts/check-tdz.mjs
node scripts/check-scope.mjs
node scripts/coupling-report.mjs --check
```

下文保留原项目的技术记录。独立仓库没有附带原项目的内部文档、历史截图和教材。直接运行全量测试时，依赖这些文档的路径与旧词白名单检查会报缺项，缺少本地教材的样本测试会跳过。


## 0. 现状一句话

骨架能立起来、测试能跑绿、关键座位已经定死：数据落 `$DSH_HOME/study-notes`（`node:sqlite`，零依赖）、
图走 `ctx.webServer` 的只读路由、阅读界在右侧栏、选区块在输入框上方的 `conversation.input.dock`。

t2 把**摄取层**接上了：PDF / PPTX / EPUB / Markdown 按需解析成「文字 + 每页字数 + 图」，扫描版有判据，
抽不出的公式和图留 `[公式]` / `[图]` 占位符，原文件只登记路径与哈希、**不复制不改动**。

t3 把 **note 数据层 + 六个模型工具 + 对外 HTTP 接口**接上了：note 增删改查与来源锚点（文件＋页码＋
段落范围）、`study_note_create` / `study_note_find` / `study_note_open` / `study_quiz_start` /
`study_source_open` / `study_pipeline_run`、note 页 / 只读图 / 选区 / 资料四条路由。详见 §7。

t4 在**隔离 profile**（`~/.dsh/profiles/sn-iso`，用完已删）里真装上跑了 15 步、14 张截图：
右侧栏三个标签页、阅读页重排、两种手势与两枚芯片、note 编辑/版本/回退、题库过期、图卡、三个教学模板。
`desktop` profile 一行没动。详见 §12。

t8 把**图谱**做成视图；现为**两种**（分区图＝默认，知识图谱＝内容关系）：按「书 → 章 → 节」画，note 挂在所属节下，
**空节画成虚线圈**（哪几节还没学一眼可见）；另有标签分组（学科 / 周 / 标签）与内容关系
（按来源分色）。布局是确定性的（同一输入的位置一致，不跑力导向）。知识图谱由 Cytoscape 画形状、HTML 画文字；
点 note 节点打开笔记，点区域名聚焦。紧凑间距和相关节点排序见 §14.3（`a6e7c2a`）。

t7 把**本会话 token 用量**接到阅读页顶部的状态行：数来自宿主自己的计量口子
（`sessionProjections` 的 `tokenUsage` 投影 = 累计花费；`tokenMeter.measure()` = 上下文压力），
不是插件估的；宿主开不了就原样打印「拿不到」。详见 §13。

读数（2026-11-08 12:34 GMT，t35 实测）：`node --test` **285 项全绿**
（逐文件项数与两条命令的口径见 §8；这是时点读数）（其中 2 项跑真教材、2 项跑第三方 PPTX/EPUB、
1 项用**子进程**证明 note 跨进程可读），**19 个工具**在**宿主真实的 `@deepseek-ai/dsh-tools`
注册表**里各被真实调用过至少一次（t3 时六个，t22 加 1、t29 加 3；§7.2 的表按当前注册表列全），token 用量在**宿主真实的 `sessionProjections` + `tokenMeter`**
上核对过（`scripts/verify-usage.mjs`）。这些都不等于"在页面上见过"。
凡是"从源码/文档读出来但没在运行时见过"的，集中在 §10、§13.7 与 §14.7，不混进结论。

<details open>
<summary>证据路径简写（下文都用这三个前缀）</summary>

| 简写 | 实际路径 |
|---|---|
| `<dsh>` | `/Applications/DeepSeek Harness.app/Contents/Resources/app.asar/dsh` |
| `<skill>` | `<dsh>/node_modules/@deepseek-ai/dsh-agent-preset/skills` |
| `<profile>` | `~/.dsh/profiles/desktop` |

`app.asar` 只有宿主进程自己的文件读能打开：`ls`／`cat`／`grep`／`node`／`rg` 全部报 `ENOTDIR`。
读这些文件请用文件读工具，不要用 shell。

**要 grep 整个 asar 怎么办**（本次查证就是这么做的）：用 Electron 当 node 跑，它的 `fs` 带 asar 支持：

```bash
ELECTRON_RUN_AS_NODE=1 "/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness" -e '
const fs=require("fs");
const f="/Applications/DeepSeek Harness.app/Contents/Resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-client-ui-conversation/lib/client.js";
fs.readFileSync(f,"utf8").split("\n").forEach((l,i)=>{ if(/conversation\.input\./.test(l)) console.log((i+1)+": "+l.trim()) });
'
```

</details>

### 用一句话操作界面

- 「把界面切成英文」或「把界面切回中文」调用 `study_set_language`。DSH 保存偏好，学习笔记的侧栏标签和图谱界面随之更新（`c957e82`）。
- 「只看凝聚态」「图谱里搜能带」「回到全部图谱」调用 `study_graph_focus`。工具在当前会话的图谱显示结果后返回命中数（`c957e82`）。
- 「图谱只看《固体物理讲义》」同样调用 `study_graph_focus`。资料重名时先确认是哪一本，切换后回显资料名和命中数（`5634464`）。
- 「A 资料先、B 资料后」由 `study_material_order` 读现有位置并写入。让模型推断时，它先从资料找依据（`584fe83`）。

有文字层的 PDF 原版可在同一页划选，松开鼠标后点选区旁浮动的「加入选段」（`d600a18`）。操作条自动避开阅读区边缘，滚动、缩放或切资料时收起；顶部不再常驻这颗按钮。用原有选段流程建 note，保留文字、资料和页码。笔记正文在宽栏约为 40 个全角字，长公式和宽表格可在块内横向滚动（`5634464`）。

从原版 PDF 摘录生成笔记后，点笔记的页码可以回到原版。在原页文字层唯一匹配时，阅读器会滚到摘录并高亮，笔记改写后仍使用保存的初版摘录。找不到或有多处匹配时只跳页。

### 多资料标签（`0311914`）

在同一个会话里打开不同资料会保留多个原生标签；再次打开同一资料复用原标签，指定页码则跳页。资料列表、笔记来源链接和 `study_source_open` 使用同一资源身份。不同会话、不同资料分别记住阅读页码；单纯切换标签保留各自的阅读状态。

连续工具请求按顺序处理。`openRequest: true` 只表示已排入当前会话的打开队列，不冒充正文已经加载；后台会话的请求等切回该会话再执行。GET 不删除请求，客户端成功导航后 POST 确认；失败可重试，队列满会明确返回 `open-queue-full`，不丢弃已接受请求。队列沿用内存实现，重启宿主会清空尚未投递的打开请求。

阅读标签的宿主接口统一由 `web/reader-tabs.js` 适配，按会话和资料保存位置。运行契约见 `COUPLING.md`。

开发期代码同步见下文「开发热重载」。以前的单个“读资料”页面保留为资料列表入口。

PDF 顶栏显示当前模式「连续」或「单页」，点一下切换。单页模式有上一页和下一页按钮（`b9b9588`）。切换保留当前页和单页可滚动范围内的页内位置，复用已绘制的页（`18bbb2f`）。还没画好的页面按原尺寸显示灰色占位，等待或绘制失败时仍能滚动。

PDF 两种模式都可以输入页码，按回车或点到框外跳转，按 Esc 取消。Markdown 和 EPUB 用回车跳转，按 Esc 或移开焦点恢复当前页码。页码跟随正在阅读的页面，手动跳转优先于打开时恢复的位置（`b9b9588`）。

PPTX 的文字、缩进和图片随侧栏等比缩放。遇到没有可用坐标的母版占位符，整页按内容顺序排列，避免多个标题挤在同一处（`b9b9588`）。EPUB 缺图会在原处显示提示，Markdown 保留缺图说明，后面的图片仍跟随对应段落（`62b6296`）。

PDF 资料首次显示时按侧栏宽度适宽。翻页、切回仍打开的标签或改变侧栏宽度，都保留当前倍率。放大、缩小、适宽和捏合共用页内定位点，缩放布局同步更新。PDF.js 在屏幕外画出原分辨率位图。阅读器将它无损编码成图片，等解码完成再替换旧页，窗口恢复和调整大小时也使用同一张图片。Chromium 152 及以上使用后台编码的无损 WebP，其他运行环境使用 PNG。文字层独立保留，缩放时可以继续选段（`495818d`）。按钮缩放合并高清绘制（`a0e0ec4`）。双指输入逐项累积，用每帧一次的 transform 预览，停止 400 ms 后一次提交页面尺寸和高清图（`c6f080c`）。等待时间沿用 PDF.js 的 defaultZoomDelay。

打开 PDF 原版时，从已有资料清单读取格式和标题。DSH 桌面通过原有文件接口探测 PDF 大小。8 MiB 及以下先按同一文件版本整读，再交给 PDF.js，后续翻页直接使用已读字节。超过 8 MiB 按页所需范围分段读取。HTTP(S) 浏览器用 PDF.js 自带的读取方式。桌面整读与分段共用文件版本、字节位置和长度校验。需要的字节尚未读完时遇到文件替换或响应不完整，阅读器停止该次读取并显示重试。重试重新读取当前页所在的文件。

优先画视口内的页，空闲时先预绘两侧紧邻页，优先当前滚动方向。下滑模式再按原有 64 MiB 像素预算预测后续页数。位图按文档页、倍率和屏幕像素比复用，正在预绘的页滚入视口时沿用同一任务。超过预算时只保留可见页和两侧各一张，优先释放离视口远的资源。隐藏标签时释放位图并保留尺寸、页码和倍率。关闭标签或重试时取消文件读取并释放 PDF.js 文档任务。

macOS、Windows 和 Linux 共用此调度策略。预绘范围依据视口、页面尺寸、缩放倍率和屏幕像素比计算。最终绘制分辨率和位图淘汰仍使用同一套规则。性能对照分别记录快滚时未绘制的帧、帧间隔和冷跳完成时间。

#### 本地图片 PDF 的取页对照（2026-11-27 13:15 GMT）

在隔离 Electron 44.7 中，用 `pdfinfo` 和 `pdfimages -list` 核对五份仓库教材的页数与图片密度，通过同一个 `src/reader.js` 原件接口对比分段与整读。整读先探测首段，再按强 ETag 读取整份文件。两种方式各让同一份教材适宽打开第 9 页三次，再跳到尚无位图的远页，共 30 次打开、114 次跳转。两边均保留同版 PDF.js、位图分辨率、预绘和页面内容。

表中每格从左到右为分段与整读的中位数。内存是第 9 页出画时，相对同一渲染进程空白页的常驻内存增量。

| 样本 | 首画耗时（ms） | 未缓存跳页耗时（ms） | 首画已读字节（MiB） | 首画内存增量（MiB） |
|---|---:|---:|---:|---:|
| 冀美版八年级美术，7.41 MiB，26 页，测得每页 10–25 张图 | 462 / 390 | 230 / 202 | 2.48 / 7.48 | 146.3 / 151.0 |
| 湘教配套七年级地理图册，7.56 MiB，52 页，整页扫描 | 453 / 428 | 265 / 214 | 1.19 / 7.63 | 77.1 / 85.5 |
| 人教版九年级下册化学，11.88 MiB，121 页，整页扫描 | 236 / 278 | 161 / 140 | 1.13 / 11.94 | 78.2 / 96.0 |
| 桂美版七年级下册美术，22.21 MiB，50 页，测得每页 1–69 张图 | 355 / 308 | 425 / 220 | 3.77 / 22.27 | 137.5 / 174.0 |
| 北师大版八年级下册生物学，51.90 MiB，136 页，整页扫描 | 334 / 416 | 481 / 307 | 2.53 / 51.96 | 100.4 / 196.3 |

两份约 7.5 MiB 的样本整读后都缩短了首画与跳页中位耗时。更大的图册整读也能减少部分跳页等待，同时会提前传输更多字节并增加内存。51.90 MiB 样本的第 95 页在整读后仍有两次近一秒，其中约 0.93 秒发生在取页完成后的绘制阶段。表中内存为单份文件的采样值，峰值和同时打开多份资料的占用需要另测。

整读边界由用户依据上述对照定为 8 MiB。`web/pdf-source.js` 负责选择策略，两条路径使用当前文件接口、同一版本校验和同一个取消信号。维护边界见 `COUPLING.md` 的 PDF 读取条目。

2026-11-27 13:20 GMT 用实际读取适配器复测 Week 9 和四份上述教材。改前与改后各开每份三次，共 30 次打开、114 次未缓存跳页。三份小文件均在打开时完成两次请求，之后未再请求文件。Week 9 在 40% 下首画中位数 347 → 292 ms，未缓存跳页中位数 106 → 107 ms，最慢样本 765 → 548 ms。两份大文件从首画到跳页均继续按范围读取，首画读取量分别约 1.13 和 2.53 MiB。

Week 9 整读后，正常阅读器仍有两次 `getPage(3)` 等待约 0.47 秒。同一文件仅运行 PDF.js 取页、未启动画布和文字层时，三轮取页均在 1 ms 内。由此可以确认整读后翻页无需等待文件补读，正常阅读器中的偶发等待仍需根据运行时记录定位。长会话载入时间未包含在这些读数中。

2026-11-27 13:28 GMT 用隔离 Electron 44.7 记录工作线程消息。第 23 页准备绘图指令时同步解码了两张大 JPEG，在此期间工作线程收不到新页的 `GetPage`。跟踪的慢样本在工作线程收到消息后约 0.2 ms 内回包。关掉近邻预绘后仍能复现，因为第 23 页当前有一部分在视口内。

`PdfViewer` 在已验证的 DSH Chromium 152 及以上、且提供 `ImageDecoder` 时，使用 PDF.js 的公开加载选项让浏览器异步解码适用图片。兼容门槛取自本次实测的 DSH 引擎版本。其他运行环境由 PDF.js 自己选择解码方式。该适配集中在文档加载选项，升级到原生支持这些运行环境的 PDF.js 后可删除。新版 PDF.js 已在 Chromium 默认启用此路径。 [PDF.js 上游变更](https://github.com/mozilla/pdf.js/pull/20961)

在第 23 页开始解码时立即跳到第 3 页，各做五次。旧路径取页等待约 627–1190 ms，新路径为 0–3.4 ms，目标页出画中位数 852 → 173 ms。Week 9 的目标图页和三份多图教材的画布尺寸相同，Week 9 第 23 页每个颜色通道平均相差 0.31（满量程 255）。第 23 页选段能照常加入。用 Chromium 151 的标识验证沿用旧路径，画布与旧路径逐字节一致。

### 当前资料逐处检索（`31b83a6`；紧凑阅读栏 `ad341ec`）

打开资料，在底部单行「搜索当前资料」输入词，按 Enter 或点左侧放大镜。默认不区分大小写，自动定位并高亮第一处；右侧上下箭头逐处移动，显示当前/总处数，同页重复出现也分别定位。搜索完成后 Enter 下一处、Shift+Enter 上一处，首尾循环。等待结果时重复提交同一个词只查一次。点右侧 × 清空后可以直接输入新词。

只检索当前这本资料，各标签分别保留搜索词、结果和当前序号；切换资料不串。清空会去掉高亮，关闭标签或刷新会清空搜索词，阅读位置仍按原机制保存。PDF 固定原版阅读，保留文字划选和「加入选段」；加载失败显示错误并可重试，不再提供 PDF 重排切换及常驻选段说明。PPTX 缺少版式时仍可打开文字，Markdown/EPUB 等仍走正文阅读器，同页切换不重建 iframe。底部只显示一行输入、计数和按钮，不重复展示匹配片段；大小写和键盘说明放在输入框提示中。

搜索基于已有解析文本，规范化大小写、连字和空白；不运行 OCR、不做语义或公式等价搜索。纯扫描件提示无文字。提取文字与显示文字无法对应时明确提示未能定位，不能把只跳页冒充逐词定位。重排整书响应截断时补取目标页；单页自身超上限时提示定位失败。

本轮含服务端文件，升级后须正常重开 DSH 加载完整版本。没有新增模型调用、数据库字段或搜索索引；共享纯匹配函数及现有 iframe 消息契约已登记在 `COUPLING.md`。

### 一篇正文，多个资料来源

`study_note_create` 用 `body` 保存讲解、推导和例子，`sources` 记资料编号和页码。用户要求保存对话内容时，直接传正文即可。资料页码可以从笔记跳回阅读器。升级到 v12 时，旧正文与补充逐字合在一起，当前笔记和历史版本都会保留，升级前自动备份。

### 复习推送

`0e265d3`：默认使用官方 ts-fsrs 6.0.0 的 FSRS-7 模型，保留原生小数天间隔。队列只看是否到期，同一张笔记一天可多次复习，不规定每天几次。真实复习每次都计入，评分更正只替换明确指向的那一次。

直接告诉 AI「把目标记忆保持率改成 95%」，它可调用 `study_params(action=apply, params={requestRetention:0.95})` 立即保存并重算排期；「试算一下」用 `propose`，不会写入。未指定的参数保持现值，最大间隔默认仍为 36500 天。配置身份自动管理，用户无需起版本名。

评分记录可用于切换已有 FSRS-7 / FSRS-4.5 参数配置：从原始时间和评分重算记忆，不搬用另一算法的稳定度。原始记录保留，切回原配置可复现同一历史下的状态；新增评分仍会参与。其他算法尚未接入。FSRS-4.5 保留旧的按天间隔，日内短期记忆由 FSRS-7 提供。

v15 升级在原有备份及事务机制下重算有完整历史的旧排期，修正旧的按日合并；历史不足的笔记保持排期，并阻止参数切换悄悄重置它们。首次加载可能让一部分笔记提早到期。这里控制到期队列，不额外建立定时通知。

### 让 Agent 打开或修改原笔记

对 Agent 说「打开《笔记标题》」，它会查找笔记并在当前会话的右侧栏显示。工具等笔记加载后才确认打开。已有未保存编辑时，先保存再打开另一张。

打开笔记后说「把刚才的推导写进这张笔记」，或直接报笔记标题。Agent 读取正文和版本号后，把改动保存为同一张笔记的新修订。想先讨论时，可以说「先口述怎么改」，再明确让它保存。

打开笔记即可阅读。点标题、标签或正文可直接编辑，编辑行显示 Markdown 源码，移开后恢复排版。长标题和标签可以换行，过宽的公式和表格单独横向滚动。有配套题目时，可在正文下方展开（`b9b9588`）。

改完点「保存」写入笔记。等待保存时可以继续输入，后输入的内容会留在当前编辑框里，需再点一次「保存」。返回列表后，上一张笔记的保存结果不会把它重新打开（`b9b9588`）。

笔记编辑框会直接显示正文里的 Markdown 表格。点表格某一行可编辑对应的 Markdown 原文，光标移出表格或编辑框失焦后恢复预览。表格沿用正文的公式、链接和图片规则。

### 学习反馈与逐条技能规则

学习模式下，执行过程开头的「上下文注入 · plugin:study-notes」列出本轮学科组与取篇指引。模型通过学习笔记工具取篇后，下一条学习笔记注入记录会写明实际读取的篇目和学科组，例如「已读取：按题精讲 · 物理组」。截断时显示「部分读取」，学科补充没有随篇返回时单独标明。只取目录或沿用旧上下文时不会出现新的读取回执。

修改生效后可在当前回答下方的学习笔记提示中核对篇名、适用组，以及规则编号或文件名。直接用 DSH 的编辑工具或显式指向技能文件的 shell 命令修改安装副本也有回执。仅查询、保存相同内容或只改仓库副本时不会出现生效标识。

- 问「我的讲解、出题、拆分各有什么个人规则」，Agent 会按篇显示编号和原文。说「讲解时注意把图放回对应段落」，会直接保存并回报编号。说「这次把图放回段落」只用于当前回答。
- 同主题说「讲解配图时也要解释箭头」，Agent 会查看讲解篇，补到原编号，保留其他约定。也可以按编号改或撤回。有多个可能的目标时会先询问。
- 由模型结合上下文判断长期偏好和重复纠正，无须固定措辞。针对当前例题的请求只用于当前回答。每个人也可以告诉 Agent「只有我说『以后』才把习惯记进 skill」，也可以换一个触发词，或说「通用习惯直接记，这次的要求只用这次」。这项条件存在本机，对三篇通用。明确点名增改或撤回仍可直接操作。
- 从旧反馈归纳出的建议会先展示，确认后逐条保存。想复盘可以说「看看最近的出题反馈」。
- 每条已采纳规则有独立编号，存于学习笔记本机数据目录的 `explanation-feedback.sqlite`，已有讲解反馈仍可按原编号查阅。学习模式取一篇全文时，只附加这一篇的已采纳规则。通用习惯跨组生效，明确指定已注册 skill 组的习惯随组读取。阅读器的学科选择决定当前组，课件或课程名称不会自动建组或切组。目录仍只包含按需读取的入口。
- 同一篇相同的规则保留一条。正文加规则沿用单篇字数上限；达到上限时先合并或缩短现有规则。更新打包时，个人规则随本机学习笔记数据保留。


## 1. 目录骨架

```
plugins/study-notes/
├── package.json          # 双半边的清单：dsh.bundle.patch + dsh.client
├── cordis.patch.yml      # 只插一行：Host 半边（client 半边不插行，见 §2）
├── index.js              # Host 半边：apply(ctx, config)；再导出摄取层入口
├── client.js             # Client 半边：window.__ModuleLoader__ 懒工厂
├── icon.svg              # 自绘图标（书本 + 笔记标记）
├── locale/en.json        # meta.title / meta.description（英）
├── locale/zh.json        # meta.title / meta.description（中）
├── skills/               # skill 文本契约（t61/t62 产物，只读；8 个 .md，见 §7.10）
│   ├── README.md      # 四篇 + 三份学科的对照表、版本约定、边界图、共用红线
│   ├── explain.v1.md  # 讲解 skill 骨架：来源三分（原文/外部/模型补充）不许混
│   ├── quiz.v4.md     # 出题 skill 骨架：一题一个点 + 每题带答题窗口（v1 留档）
│   ├── split.v1.md    # 拆分 skill 骨架：按独立学习目标分颗，不按"能不能出题"
│   ├── graph.v1.md    # 图谱 skill 骨架：边只说"有关系"，并列由共同父节点推出
│   ├── physics.v1.md  # 物理学科口径：术语/量纲/近似条件/出题风格
│   ├── math.v1.md     # 数学学科口径：定义三件套、量词顺序、定理反例、证明 vs 计算
│   └── general.v1.md  # 通用兜底：不预设学科，材料怎么叫就跟着来
├── src/paths.js          # 数据目录解析、目录布局、建目录
├── src/db.js             # node:sqlite 建库 + 六张表 + 读写（v2 加 materials）
├── src/assets.js         # 只读图片路由（含路径围栏）+ 资源编号 <id>/fig-001.jpg
├── src/reader.js         # 阅读页 + **十条**路由的统一注册处（t3 五条 + t4/t7/t8 五条，见 §7.4）
├── src/http.js           # 路由共用的小工具（URL 拆分、JSON 收发、请求体上限）
├── src/notes.js          # ← t3：note 增删改查 + 索引 + 来源锚点 + 事件流水
├── src/selections.js     # ← t3：活动选区（内存、一条、可失效），失效文案的唯一出处
├── src/note-page.js      # ← t3：note 页服务端渲染（HTML 转义 + CSP）
├── src/note-route.js     # ← t3：/study-notes/note（页 / JSON / 改 / 删 / 列表）
├── src/material-api.js   # ← t3：一本资料的 JSON（按需解析 + 推进 materials 行）
├── src/material-route.js # ← t3：/study-notes/material
├── src/selection-route.js# ← t3：/study-notes/selection（GET / POST / DELETE）
├── src/graph.js          # ← t3：graph_edges 的两种确定性连边（顺序 / 小标签组）
├── src/revisions.js      # ← t4：note 每一版（谁改的、改了什么）+ 回退模型原稿
├── src/quizzes.js        # ← t4：一轮题的落盘（记 note_rev）；旧题不贴状态（t72）
├── src/graph-selection.js# ← t4：图谱选区（另一条通道，另一份状态）
├── src/graph-route.js    # ← t4/t8：/study-notes/graph（三视图 + 兼容的 nodes/edges）
├── src/outline.js        # ← t8：从解析结果里认「书 → 章 → 节」（跳过目录页，页范围唯一）
├── src/graph-views.js    # ← t8：章节图 / 标签分组 / 内容关系三个视图模型（纯函数）
├── src/graph-layout.js   # ← t8：确定性布局（树形行 / 关系网格；无随机、无时钟）
├── src/quiz-route.js     # ← t4：/study-notes/quiz（列出各轮 / `?question=` 取单题；没有作答页，t70）
├── src/figure-cards.js   # ← t4：note 的图 → 图卡（书名+页+一句说明+同源 URL）
├── src/gloss.js          # ← t4：「这张图在讲什么」的唯一出处（引用同页文字）
├── src/pipeline.js       # ← t3：摄取 → 切 note → 连图谱（study_pipeline_run 的实现）
├── src/figures.js        # ← t3：图编号回归审计（auditFigures，collision 应为 false）
├── src/figure-warning.js # ← t32：图编号回归告警的唯一措辞 + 过期文案检测规则（t36 从 src/tools/ 移到 src 根，L2）
├── src/usage.js          # ← t7：本会话花了多少 token（宿主 tokenUsage 投影 + tokenMeter），不估算
├── src/usage-route.js    # ← t7：/study-notes/usage（200 真数 / 400 无会话 / 404 会话不在此进程）
├── src/order.js          # ← t22：阅读顺序=资料顺序位（文件名白捡）→ 页 → 段落起始；未定位排末尾
├── src/tools/            # ← t3 六个 → 现 11 个（t22 +material_order，t29 +queue/record/params，t119 +note_delete；§7.2）
│   ├── define.js         #   按宿主注册表契约构造工具（含 schema 子集校验，零依赖）
│   ├── index.js          #   TOOL_NAMES + createToolDefinitions() + registerTools()
│   ├── note-create.js    #   study_note_create（只收选区编号，没有正文字段）
│   ├── note-find.js      #   study_note_find
│   ├── note-open.js      #   study_note_open
│   ├── note-delete.js    #   study_note_delete ← t119：先回读标题问确认，confirmed 才删；不设上限（t121）
│   ├── quiz-start.js     #   study_quiz_start
│   ├── source-open.js    #   study_source_open
│   ├── pipeline-run.js   #   study_pipeline_run
│   ├── material-order.js #   study_material_order ← t22：设/换资料顺序，改完读回确认
│   ├── review-queue.js   #   study_review_queue ← t29：只读到期队列 / previewDays 预演；
│   │                     #     出题类只给标题+tag+到期（不给正文），读材料类才给正文（t115）
│   ├── review-record.js  #   study_review_record ← t29：只追加一条复习事件，写后读回
│   └── params.js         #   study_params：get 查看 / propose 试算 / apply 应用
├── src/ingest/           # ← t2：资料摄取层（§6）
│   ├── index.js          #   按需解析一本 + 缓存 + 图落盘（ingestMaterial）
│   ├── registry.js       #   登记路径/哈希/元数据（materials 表），绝不复制原文件
│   ├── metadata.js       #   从文件名与目录白捡学科/册次/学期/年级/版本
│   ├── scanned.js        #   扫描版判据（平均字数 + 空页占比）
│   ├── placeholder-marks.js # [图] / [公式] / [?] 三个占位符的唯一出处
│   ├── zip.js            #   纯 JS ZIP 读（PPTX/EPUB 共用；store + deflate）
│   ├── markup.js         #   XML/XHTML/OOXML 取字：文本、换行、图、公式
│   ├── pptx.js           #   PPTX：按 sldIdLst + rels 排序，图片来自 media 部件；
│   │                     #     每页带 shapes（框按页面比例、字号、层级）与 size（t111）
│   ├── epub.js           #   EPUB：container.xml → OPF → spine 顺序
│   ├── markdown.js       #   Markdown：标题分章、代码/公式原样、图片解析、frontmatter
│   ├── encodings.js      #   WinAnsi / Standard / MacRoman / 字形名 → Unicode
│   └── pdf/              #   纯 JS PDF 解析
│       ├── lexer.js      #     对象词法（dict/array/name/string/ref）
│       ├── document.js   #     对象扫描、ObjStm 展开、页树、流解码、预测器
│       ├── fonts.js      #     ToUnicode CMap、Differences、Identity-H
│       ├── content.js    #     内容流 → 文本/换行/[图]/[公式]/[?]（保持原序）
│       ├── images.js     #     图 XObject → .jpg 或 .png（解码不了就只留 [图]）
│       ├── png.js        #     原始位图 → PNG（zlib + 手写 chunk/CRC）
│       └── index.js      #     整本 PDF → 页记录
├── web/reader.html       # ← t4：阅读页（重排正文、版式滑块、两种手势、POST 选区）
├── scripts/
│   ├── verify-tools.mjs  # 拿宿主真实 tools 注册表把 19 个工具各调一次以上（§7.7；t30 补齐，2026-12-01 计 19）
│   ├── tool-call-record.json # 上面那条命令写出的调用记录（生成物，不是手写）
│   ├── verify-usage.mjs  # ← t7：挂宿主真实 sessionProjections + tokenMeter，核对「我们印的数 == 宿主自己的数」（§13.4）
│   ├── usage-probe-record.json # 上面那条命令的读数（生成物）
│   ├── seed-demo.mjs     # ← t4：往一个数据目录播种一本真教材 + 几张 note（证据用）
│   ├── cdp.mjs           # ← t4：CDP 驱动（零依赖，Node 自带 WebSocket）
│   ├── evidence.mjs      # ← t4：15 步真页面跑批，每步截图 + 读数（§12）
│   ├── evidence-graph.mjs# ← t8：8 步图谱跑批（三视图/空节/芯片计数/开 note/确定性，§14.6）
│   ├── evidence-draft.mjs# ← t16：4 步草稿证据（真会话里写进输入框 + 失败时不说谎，§12.9）
│   ├── diagnose-text-fidelity.mjs # ← ingest 侧：逐页文字保真度诊断（§6 相关读数用；不进包）
│   ├── evidence-two-frames.mjs # ← t20：分栏两个阅读窗，各点一次只写一份草稿（§12.10）
│   ├── evidence-multi-segment.mjs # ← t25：多段累积/两种提示（§12.11；上限与整节按钮 t53 已撤）
│   └── evidence-search.mjs # ← t35：图谱与列表的检索框实测（§12.13）
├── test/
│   ├── manifest.test.js  # 清单/补丁/文件/图标结构测试（含"src 里每个模块都被 files 覆盖"）
│   ├── host.test.js      # apply() 的桩上下文冒烟 + 阅读页响应 + 数据目录优先级
│   ├── db.test.js        # 建表、往返、CHECK、外键、级联、版本闸
│   ├── assets.test.js    # 穿越、编码穿越、软链逃逸、扩展名白名单
│   ├── ingest-pdf.test.js        # 占位符顺序、每页字数、扫描版、sha256 不变、不复制、缓存
│   ├── ingest-archive.test.js    # PPTX/EPUB 顺序、公式与图、图落盘 + URL
│   ├── ingest-markdown.test.js   # .md：标题分章、代码/公式原样、图片、无标题、frontmatter
│   ├── ingest-metadata.test.js   # 路径元数据 + materials 登记表
│   ├── ingest-real.test.js       # 真教材（文字版 + 扫描版）；机器上没有就 skip 并说明
│   ├── ingest-thirdparty.test.js # python-pptx 的 deck + Project Gutenberg 的 EPUB
│   ├── notes.test.js             # ← t3：note 往返、锚点、改删、检索、v2→v3 迁移、跨进程读
│   ├── selections.test.js        # ← t3：选区编号、替换、过期、失效文案
│   ├── tools.test.js             # ← t3：schema 形状 + 每个工具真实调用一次 + 参数三原则（现断言 19 个）
│   ├── pipeline.test.js          # ← t3：切分规则、估算行、未知/扫描资料
│   ├── routes.test.js            # ← t3：note 页/JSON/改删、选区、资料 JSON、真图 HTTP 200
│   ├── panel.test.js      # ← t4：版本/回退、题库过期、三模板、图卡、两路选区、新路由
│   ├── ui-contract.test.js# ← t4：阅读页与 client.js 的静态契约（文案/座位/禁 data:）
│   ├── usage.test.js      # ← t7：投影/回退/拿不到三条路、按动作分、路由状态码
│   ├── graph-views.test.js # ← t8：大纲解析、空节、芯片=聚焦集合、确定性、三视图、路由
│   ├── gloss.test.js      # ← 图注与「这张图在讲什么」的契约（句必摘自原文）
│   ├── figure-cards.test.js # ← 图卡的页面匹配与上游重名告警
│   ├── ingest-text-fidelity.test.js # ← 逐页文字保真度（ingest 侧，配合 diagnose 脚本）
│   ├── jpeg-decode.test.js # ← CMYK/灰度 JPEG 解码（ingest 侧，图黑块修复的回归用例）
│   ├── segments.test.js  # ← t25：多段提示两种模式 + 无上限（t53）；从 client.js 的 #segments 块取源码跑
│   ├── search.test.js    # ← t35：检索四种匹配/组合/空结果/来源筛选（从 #search 块取源码跑）
│   ├── order.test.js     # ← t22：文件名白捡四种写法、三级排序、未定位排末尾、v4→v5 升级
│   ├── material-order-tool.test.js # ← t22：设/换/列表、读回确认、多匹配先问、看不懂就拒
│   └── fixtures/                 # 上面两个第三方文件（30 KB + 134 KB）
└── test-support/         # 测试夹具的**构造器**（不在 test/ 里，免得被当测试文件跑）
    ├── pdf-fixture.js    #   手写 PDF：文字/Flate 图/Cambria Math 公式/JBIG2 图
    ├── office-fixture.js #   手写 PPTX 与 EPUB（顺序故意与文件名相反）
    └── zip-writer.js     #   纯 JS ZIP 写（local header + 中央目录 + CRC32）
```

`files` 只列**运行时**文件（`index.js`、`client.js`、`src/**`、`web/`、`locale/`、`icon.svg`、`cordis.patch.yml`、
`README.md`）；`test/`、`test-support/`、`scripts/` 留在仓库里做证据，不进包。`src/**` 这条 glob 覆盖了
`src/` 下的全部模块（含 `src/ingest/**` 与 `src/tools/**`），所以新增 src 模块不需要动 `files`；
`manifest.test.js` 有一条专门守这个覆盖关系。

**哪些进树、哪些不进（两句话）：**

1. **进树的**：运行时（`index.js`、`client.js`、`src/**`、`web/`、`locale/`）＋ `test/**` 测试文件＋
   `scripts/` 下的**取证工具**（`cdp.mjs`、`seed-demo.mjs`、`evidence.mjs`、`evidence-graph.mjs`、
   `evidence-draft.mjs`、`evidence-two-frames.mjs`、`verify-tools.mjs`、`verify-usage.mjs`、
   `diagnose-text-fidelity.mjs`）——它们是要被复跑的命令，名字得能查到。
2. **不进树的**：`evidence*/` 整目录（截图、`steps.json`、`*.txt`、`driver-*.mjs`/`t18-*.mjs` 这类一次性驱动）
   与 `scripts/*-record.json` 这类**命令产物**——它们由命令重跑生成，写进树会让树每跑一次取证就变一次。

**行号自查（改完 README 跑一次）：**

```bash
grep -nEo '(src|test|scripts)/[A-Za-z0-9._/-]+\.(js|mjs):[0-9]+' plugins/study-notes/README.md
# 期望：无输出
```

> **结论更正（t23）**：t20 只清掉了 **`client.js` 的两处**自指行号，当时的结论写成「自指行号剩余 []」
> 是**错的**——`src/*.js` 里还有 **9 处**（`paths.js`、`db.js`×2、`assets.js`×4、`ingest/pdf/content.js`、
> `ingest/index.js`）。这 9 处已在本轮逐处改成**函数名/常量名**（`resolveDataDir()`、`openDatabase()`、
> `ASSET_PREFIX`/`ASSET_TYPES`/`createAssetHandler()`/`resolveAssetFile()`、`assemble()`、
> `materializeFigures()`），上面那条 grep 现在应输出空。引用宿主 bundle 的
> `<dsh>/…/lib/client.js:NNNN` 保留不动——那是别人资产的固定位置，不是会随我们改动漂移的自指。

Host 半边与 Client 半边的分工：

| 半边 | 文件 | 干什么 | 依据 |
|---|---|---|---|
| Host | `index.js` + `src/*.js` | 数据目录与数据库、两条 HTTP 路由 | `<skill>/cordis-plugin-development/references/host-plugin.md:57-64`（两种导出形态，不许混用） |
| Client | `client.js` | 往右侧栏注册一个阅读标签页 | `<skill>/cordis-plugin-development/references/ui-plugin.md:3,7-11` |

## 2. 事实一：半边布局与 `package.json` 的 `dsh` 字段

**结论**：一个包装半边，`dsh.bundle.patch` 指向 Host 的补丁，`dsh.client` 声明浏览器半边；
补丁里**只插 Host 那一行**，Client 半边靠 `dsh.client` 被模块图自动扫到，不要另插行。

```json
"exports": { ".": "./index.js", "./client": "./client.js", "./locale/*.json": "./locale/*.json", "./icon": "./icon.svg" },
"files": ["index.js", "client.js", "cordis.patch.yml", "src/*.js", "web/*.html", "locale/*.json", "icon.svg", "README.md"],
"dsh": {
  "bundle": { "patch": "./cordis.patch.yml" },
  "client": { "platform": "web", "immediately": true }
}
```

依据：

1. 双半边的标准清单形态 —— `<skill>/cordis-plugin-development/templates/decoration/package.json:13-20`
   （`dsh.bundle.patch` + `dsh.client{platform,immediately,inject}` 与 `exports["./client"]` 并列）。
2. 只有 Host 半边的包更简单，**不需要依赖、不需要安装脚本、不需要构建工具** ——
   `<skill>/cordis-plugin-development/references/host-plugin.md:7`，清单样例同文件 `:9-27`。
3. Client 半边就是「`package.json` 里多一个 `dsh.client` 段落 + 一个 `./client` 导出」——
   `<skill>/cordis-plugin-development/references/ui-plugin.md:3`。
4. 打包成一张真表的现成例子：`<profile>/node_modules/dsh-better-sidebar/package.json:53-68`
   （`dsh.bundle.patch` + `dsh.client.inject[]` + `platform: web`），`exports["./client"]` 在同文件 `:22-27`。
5. Host 插件导出只有两种形态、不能混：`apply(ctx, config) [+ inject / Config]`，或者一个 service class
   当默认导出 —— `host-plugin.md:57-64`。`index.js` 用的是前者。
6. Client 半边不是 ESM 模块，而是宿主模块表里的懒工厂：
   `window.__ModuleLoader__.load({ id: '<包名>', factory(require) { return { inject, apply } } })`
   —— `<skill>/cordis-plugin-development/templates/decoration/client.js:1-22`。
   React 从模块表拿（`require('react')`），不要再装一份，也不要走 CDN（`ui-plugin.md:9`）。

**为什么补丁里不插 Client 行**：`client.js` 的工厂 id 必须等于包名，由 Client 模块图按
`dsh.client` 扫描生成；手插一行会得到第二个 id、第二次挂载。

## 3. 事实二：数据落盘

**结论**：数据落在 `$DSH_HOME/study-notes/`，存储用 Node 内置 `node:sqlite`（`DatabaseSync`），
**零依赖、零编译**。schema 现在是 **v8**，历史是一条只增不减的列/表升级链
（`src/db.js` 顶部的版本注释是唯一出处）：v2 加 `materials`；v3 给 `notes` 加来源锚点/图/选区列、
给 `events` 加 `actor`；v4 加 `note_revisions` 与 `quiz_sets`、给 `notes` 加 `rev`/`model_rev`；
v5 给 `materials` 加**阅读顺序位**（`order_key` 等五列，见 §15）；v6 加 FSRS 那套
（`review_log` / `fsrs_params` / `fsrs_active` + `review_state.params_version`）；
v7（t46）给 `graph_edges` 加**关系类型** `relation`（从属/前置/推导/对比，带 CHECK）、
`evidence`（依据，旧边为 NULL）与 `batch_id`，并新增只追加的 `edge_ops`（边操作日志，
支撑「一键撤销这一批」）。**旧边的默认关系是「从属」**：v7 之前的边全部由同册顺序/同标签
连边器写出（`basis` = `同册顺序` / `tag:<标签>`），它们描述的是"在同一本书/同一个标签组里"
这种结构从属关系，不是知识判断——所以既不能凭空给它们编一个「前置」，也不该多造第五种
「未分类」。

v8（t51）把边收成**三类知识关系**（前置 / 推导 / 关联），证据分**两种来源**：
`graph_edges` 加 `evidence_kind`（`anchor` / `user-statement`）与锚点四列
（`evidence_material_id` / `evidence_page` / `evidence_para_start` / `evidence_para_end`）。
模型写的边必须带锚点（资料 → 页 → 段，图上的线能点回原文），用户口述的边只写一句话。
从属 / 对比不再由工具或连边器新建（从属＝tag 父子、对比＝同父兄弟），历史行保留不迁移；
顺序连边器与同标签连边器一并停用——顺序由位置锚点表达，同组由分区表达。
**这一版有一次例外**：v7 的 CHECK 只允许四种关系值，SQLite 改不了 CHECK，所以升级到 v8 时
`graph_edges` 被**重建一次**（`CREATE` 新表 → `INSERT … SELECT` 全列照搬 → `DROP` → `RENAME`，
含 `id`），**旧行逐字节搬过去、没有丢行**；这也是 v1–v8 升级链里唯一的一次重建。
v1–v8 其余各步都只 `ALTER TABLE ADD COLUMN` / `CREATE TABLE IF NOT EXISTS`，不重建、不丢行。

```
$DSH_HOME/study-notes/
├── study-notes.db     # SQLite（八张表，见下）
├── assets/            # 抽出来的图，只读路由就指这里
├── cache/             # 解析后的文字缓存
├── export/            # 导出包：export/<时间戳>/ 一次一个目录，互不覆盖（t59）

```

`$DSH_HOME` 由宿主导出（未设置时回落到 `~/.dsh`）。
`resolveDataDir()` 的优先级：`config.dataDir` → `$DSH_HOME/study-notes` → `~/.dsh/study-notes`
（`src/paths.js` 的 `resolveDataDir()`）。`ds` 官方 `!!js` 表达式里也有同样的家目录入口 `dshHomePath('sessions')`
（`<skill>/cordis-composition-reference/SKILL.md`，Loader patch dialect 一节）。

**数据放在哪、怎么备份**（t59）：

- 完整路径：`$DSH_HOME/study-notes/`（未设置时即 `~/.dsh/study-notes/`）。
  没有 `DSH_HOME` 时是 `~/.dsh/study-notes/`；`config.dataDir` 可以改到别处（`resolveDataDir()`）。
- 里面有什么：`study-notes.db`（SQLite，**唯一真源**：note、版本、图谱边、复习流水、资料登记）、
  `assets/<资料id>/`（从书里抽出来的图）、`cache/<资料id>.json`（解析缓存，删了会自动重解析）、
  `export/`（导出包，`export/<时间戳>/`）。
- **备份 = 整目录复制**：把这一个目录拷走就是完整备份（库与图都在一起，没有外部依赖）。
  恢复 = 把目录拷回来。**不做自动备份功能**：没有定时任务、没有云同步、没有增量包。
- 资源会自动回收（t59）：插件启动时清一次、删除笔记后清一次、**最后一次写入后闲置 30 分钟**再清一次；
  只删 `assets/` 与 `cache/` 里**没有任何引用**的文件，且 5 分钟内动过的文件一律不碰。
  清理是一次性的 `setTimeout`（每次写入重排），进程退出就没有了——**没有常驻服务**。

**运行时实测（这条是本任务最重要的一条核实）**：

```
$ ELECTRON_RUN_AS_NODE=1 "/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness" \
    -e "const {DatabaseSync}=require('node:sqlite'); ..."
node 24.21.0 electron 44.7.0
node:sqlite OK [{"a":1}]
```

宿主进程是用 `ELECTRON_RUN_AS_NODE=1` 跑的 Electron（`/Applications/DeepSeek Harness.app/Contents/Resources/runtime/bin/node`
第 2-3 行就是把这条固定下来的包装脚本），所以**插件 Host 半边真正的运行环境是 Node 24.21.0**，
`node:sqlite` 在那里**不需要任何命令行 flag**。本机 PATH 上的 `node` 是 v26.7.0，同样免 flag 可用。
`package.json` 因此写 `engines.node >= 24`。

**八张表**（`src/db.js` 的 `SCHEMA_TABLES`，前五张对应设计稿 §5；`materials` 是 t2 加的，
`note_revisions`/`quiz_sets` 是 t4 加的）：

| 表 | 干什么 |
|---|---|
| `notes` | 标题、正文、来源（文件+页码）、标签、用的哪版 skill |
| `review_state` | FSRS：stability / difficulty / due / 上次评级 / 复习次数 / 忘了几次 |
| `events` | 流水：`view`/`answer`/`grade`/`edit` + 结果 |
| `skills` | 四类 skill 的版本与来源（`user`/`model`/`imported`） |
| `graph_edges` | 两端 + 依据 + 谁建的（`tag`/`model`/`user`），三色可分辨 |
| `materials` | 登记的资料来源：绝对路径、sha256、白捡的元数据、解析状态，**外加 v5 的阅读顺序位**（§6.5、§15） |
| `note_revisions` | 一张 note 的每一版：谁改的、改了什么字段、改前/改后的正文（模型原稿也在，§12） |
| `quiz_sets` | 一轮题：基于哪一版 note 出的、卡片内容；note 改版后**原样保留、不贴任何状态**（t72；要删要重出由用户说） |

**跨平台注意事项（都是会真出事的那种）**：

1. **绝不拼字符串路径**。一律 `node:path`（`path.join`/`path.resolve`），Windows 的反斜杠与 macOS 的
   正斜杠才不会打架（`src/paths.js`、`src/assets.js` 全篇如此）。
2. **Windows 路径不能加 `file://`**。`DatabaseSync` 收的是纯 OS 路径，`C:\Users\...` 直接传，
   不做 URL 转换——所以本插件在浏览器一侧永远不出现文件路径（见 §4）。
3. **WAL 是"读回来"不是"假定"**：`PRAGMA journal_mode = WAL` 遇到网络盘/部分同步目录会静默退回
   `delete`，而 `:memory:` 只能是 `memory`。代码里 `journalMode()` 把 SQLite 实际选中的模式读回来
   （`src/db.js` 的 `journalMode()`），测试同时覆盖 `memory` 与 `wal` 两种情况。
4. **WAL 会多两个文件**（`-wal`、`-shm`），备份/导出要连它们一起，或者先 `PRAGMA wal_checkpoint`。
5. **`PRAGMA foreign_keys` 是每连接开关、默认关闭**。不开就没有级联、没有外键拦截
   （`src/db.js` 的 `openDatabase()`），测试 `db.test.js` 有两条专门盯这个。
6. **时间一律存 ISO-8601 文本（UTC）**，不用 SQLite 的 `datetime()`：JS 与 SQL 两边读出来是同一个字符串。
7. **不引原生模块**。`better-sqlite3`/`sqlite3` 要 node-gyp，Windows 上就是装不上或装上了跑不起来；
   这也是设计稿 §4.2 已定的"纯 JS、一份代码双平台"的同一件事。`package.json` 里
   `dependencies`/`devDependencies`/`peerDependencies` 全为空，`manifest.test.js` 有一条测试守着它。

## 4. 事实三：图片只读路由 + GenUI 显示

### 正文图片适配与查看大图（2026-11-13）

`c23768b` 修复正文图片缺少尺寸约束导致的横向越界。Markdown 阅读与 CodeMirror 图片嵌入共用边界规则：最大宽度不超过正文、等比缩小、小图不拉伸，沿用 8px 圆角、主题细边框和正文间距，原图内容与颜色不变。

单击图片（键盘 Enter / 空格也可）打开大图，默认完整适应窗口，可切到原尺寸滚动查看；关闭按钮或 Esc 返回正文。共用 `ImageSurface` / `ImagePreview`，使用浏览器原生 dialog 处理焦点和模态；编辑器在图片点击前拦住光标定位，不把图片切成源码。文案沿用现有 `web/study-copy.js`；无新模块依赖、资产副本或数据字段。

验证：隔离真实组件中，1420×760 三联图从撑出 496px 正文变为完整显示；520px 面板和 360px 窗口、明暗主题、阅读/编辑、原尺寸、关闭/Esc、键盘打开及草稿保留通过，Console 无错误。`node --test` 651/651，TDZ/scope/耦合通过。截图见插件 evidence-note-image-fit 目录。桌面文件同步后，已打开的页面仍需重新加载；本机正式 DSH 的 CmdR 不会重载，需在结束使用后正常重开。验证截图来自隔离组件，不代表已重开桌面。


**结论**：是宿主提供的 `ctx.webServer.register(route)`，不是自己起 HTTP 服务；图片给 `image` 组件用
**同源相对地址**（例如 `/study-notes/assets/book-1/fig-001.png`），不给文件路径。

注册口（`cordis_inspect_query` 的 host `Service.listService`，`service: "webServer"` 实测输出）：

```ts
register(route: WebRoute): () => void
interface WebRoute {
  kind: 'exact' | 'prefix'
  path: string
  handler(req: IncomingMessage, res: ServerResponse): void | Promise<void>
}
```

同一次查询给出的其它要点：`getOrigin()` 返回 `http://127.0.0.1:3080` 这种根的 origin；
**重复的 `(kind, path)` 会抛**（路由是组合层契约，撞了就是配置错）；`registerFallback` 只有一个座位。

`webServer` 是 `@deepseek-ai/dsh-host-webserver` 提供的 ——
`<skill>/cordis-composition-reference/references/packages.md:275`
"Web route-registration plugin: HTTP and upgrade routes, index transform taps, and static dist fallback;
knows no harness concepts"。它自己不认识 harness 概念，所以插件要什么路由就注册什么路由。
参考实现：`<dsh>/node_modules/@deepseek-ai/dsh-host-open-in-app`（"the launch endpoint as three webServer routes"）。

**为什么同源相对地址就够**：Web 外壳的 fallback 座位由 `@deepseek-ai/dsh-host-frontend-static` 占着
（`packages.md:271`："owns the webserver fallback seat"），命名路由优先于 fallback 匹配；页面与路由同源，
`src="/study-notes/assets/..."` 直接命中我们注册的 `prefix` 路由。

**GenUI 那一侧**：`image` 组件"展示浏览器可访问的 http(s) 或同源相对图片地址；懒加载；
**不支持 `file:`／`data:` 等本地或主动协议**"（`genui` skill，组件词汇 → 展示 → `image`）。
所以插件**必须**自己把图端出来，这条没有替代方案。

本骨架的落地：`src/assets.js`

- `ASSET_PREFIX = '/study-notes/assets'`（`src/assets.js` 的 `ASSET_PREFIX`）
- 扩展名白名单 `.png/.jpg/.jpeg/.webp/.gif/.svg`（`src/assets.js` 的 `ASSET_TYPES`）
- 围栏：前缀校验 → 百分号解码 → NUL 拒绝 → `..`／空段拒绝 → `path.relative` 包含检查 →
  **`realpath` 再检查一次**（放在 assets 目录里的软链不能指向外面）→ 必须是常规文件
  （`src/assets.js` 的 `createAssetHandler()`）
- 响应头带 `x-content-type-options: nosniff` 与 `content-security-policy: default-src 'none'; ... sandbox`，
  防止恶意源文件里的 SVG 变成可执行文档（`src/assets.js` 的 `resolveAssetFile()`）
- 只答 `GET`/`HEAD`，其它方法 405

## 5. 事实四：阅读界面与框选提问的座位

### 5.1 右侧栏是谁提供的

**两层，要分开说**：

| 层 | 谁提供 | 依据 |
|---|---|---|
| 右侧那一列本身（停靠面、面板、展开按钮、导航服务） | **宿主**：`@deepseek-ai/dsh-client-ui-sidebar-right`（0.2.1-rc.5） | `packages.md:114`："Right Sidebar: the docking surface's session-bound state, its panel and header expand control, and the navigation service over it" |
| 那 6 个内置标签页（资源管理器/ Git / 终端…）+ "+" 菜单 + 我们自己挂的标签页 | **`dsh-better-sidebar`** 的 Client 半边 | `<profile>/node_modules/dsh-better-sidebar/README.md:131`："`ctx.betterSidebar` offers two extension points to every plugin — `registerTab` / `registerFileViewer`; the built-in 6 tabs + 4 viewers use the very same API" |

`dsh-better-sidebar` 不是自己另开一列：它"往 DSH 原生右侧栏里写"——
`<profile>/node_modules/dsh-better-sidebar/lib/types/client/service.d.ts:534`
"The plugin's write face over DSH's native right Sidebar … while the content lands natively"。
原生那一列内部确实有一个标签类型注册表（`sidebarRightTabs`，挂在
`<dsh>/node_modules/@deepseek-ai/dsh-client-ui-sidebar-right/lib/client.js:4965`，
类型登记 `:5029`，定义形状 `{id, kind, priority, title}` 在 `:4840-4847`，正文槽位
`sidebar.right.pane.tab` 在 `:5042-5060`），**但那是包内部接口、没有进插件文档**，
所以下游任务不要直接摸它。

### 5.2 插件能不能往侧边窗挂自定义内容

**能，而且不是只能开文件/文件夹/URL。** 公开契约是 `ctx.betterSidebar.registerTab(descriptor)`：

```ts
registerTab(descriptor: TabDescriptor): () => void          // service.d.ts:603
interface TabDescriptor {
  id: string                                                 // :146
  title: string | (() => string)
  description?: string
  order?: number
  component: (props: TabComponentProps) => ReactNode         // :272 —— 任意 React 内容
  urlTarget?: (url: URL) => boolean                          // :226
  single?: boolean / dedupeKey?: ... / createTab?: ...
  // …settings、badge 等
}
```

`TabComponentProps` 里带着 `{ ctx, store, scope, tab, visible, … }`（`service.d.ts:127` 起），
所以插件在侧边窗里拿到的是完整的会话作用域，不是一张只能显示文件的壳。

"只能打开文件/文件夹/URL"说的是**另一个东西**——`sidebar_open` 这个**给模型用的工具**，
它只有三种 kind：`export type AgentOpenKind = 'file' | 'folder' | 'url'`
（`<profile>/node_modules/dsh-better-sidebar/lib/types/agent-opens.d.ts:4`）。
也就是：**模型**这一侧只能"开东西"，**插件**这一侧能"挂真页面"。两者不冲突。

### 5.3 本骨架选的位置

```
右侧栏 ← dsh-better-sidebar 的标签页 "学习笔记"（client.js 注册）
  └─ 标签页正文 = iframe，指向插件自己端出来的 /study-notes/reader
       └─ 阅读页（web/reader.html）：正文、框选、浮出的操作条
中间列 ← 对话，始终不动
```

为什么用 iframe 而不是纯 React 重写阅读器：

1. 框选要的是**对正文 DOM 的完全控制**（选区边界、原文换行、高亮）。自己写页面最直接。
2. 阅读页 **零构建**：改 `web/reader.html` 重载标签页就生效，不用重装 bundle。
3. 标签条、分屏、拖拽、"+" 菜单留给侧边栏，我们不重造一套停靠系统。

本 profile **确实装了** `dsh-better-sidebar@0.28.0`
（`<profile>/node_modules/dsh-better-sidebar/package.json:2-3`），所以直接挂这个。

**万一没装**：

| 方案 | 做法 | 代价 |
|---|---|---|
| A（首选降级） | 把标签类型直接注册进原生 `ctx.sidebarRightTabs.register({id, kind, priority, title})`，正文进 `sidebar.right.pane.tab` | 包内部接口，没有文档保证，升级时要复核 |
| B（**不可行**） | 用 `sidebar_open` 以 `kind: 'url'` 打开 `/study-notes/reader` | 宿主明确拒开应用自身 origin，见 §5.5.2 |

`client.js` 的 `inject: ['betterSidebar', 'slots']` 意味着这套半边在 better-sidebar 缺席时**不激活**
（而不是抛错）：阅读窗和选区块一起消失，对话本身不受影响。

### 5.4 框选提问：两枚座位，定了

用户要的交互是浏览器插件那套：划选一段 → 就近浮出「问这段 / 变 note」；按住拖一个矩形 →
框里的文字连图一起带走；**输入框上方冒出一枚芯片**「选中：P.42 · 2 段 + 1 张图」，框本身留在原地
直到发送／Esc／点别处。

三件事分三个座位，一个都不在 GenUI 里（GenUI 组件跑不了这套手势）：

| 哪一步 | 座位 | 结论 |
|---|---|---|
| 选区本身（划选 / 拖矩形 / 浮出的操作条 / 留下的选框） | 阅读标签页**自己的文档**里（我们端出的 `/study-notes/reader`） | **能** |
| 芯片（「选中：… · 2 段 + 1 张图」） | `conversation.input.dock` | **能** |
| 芯片能不能放进草稿附件条 `conversation.input.attachments` | 那个座位 | **不能**（单座，已被占用） |
| 选区正文怎么到模型手上 | `ctx.get('conversation').input.for(actx).setDraft(...)` 写进草稿，actx 来自 `ctx.sessions.scope(id)` | **能**（t16 在真会话里实测，写后读回校验，见 §12.9） |

#### 5.4.1 芯片落 `conversation.input.dock`

`conversation.input.dock` 是 `@deepseek-ai/dsh-client-ui-conversation` 自己声明的一个 **`list`**
槽位，挂在 `conversation.content` 下面：

```js
// <dsh>/node_modules/@deepseek-ai/dsh-client-ui-conversation/lib/client.js:19953-19956
"conversation.input.dock": { kind: "list", scope: "session" }
```

它渲染的位置就是**输入框正上方、通栏**，在 `composerStack` 里紧挨着 `conversation.composer.bar`
之前（同文件 `:17899-17909`）：

```js
const composerBar = jsxs("div", { className: composerStack, children: [
  hero && HeroShell, hero && heroWorkspaceRow,
  zone !== void 0 && renderSlot("conversation.input.dock", zone),   // ← 这里是座位
  inputBar,
]})
```

`zone` 在「有会话 + 有输入状态」时就存在（同文件 `:17844-17847`），也就是正常输入状态下这个槽位一直是活的。

**这不是内部技巧，是宿主自己在用的做法**：会话队列的气泡就是同一个槽位的占用者，
注册方式一模一样（同文件 `:17264-17282`）：

```js
ctx.slots.inject("conversation.input.dock", () => ctx.slots.register({
  name: "conversation.input.dock",
  id: "queue", order: 20, locale: NS,
  inject: (sessionId) => ({ updateQueue, notify, loadImage }),
}, QueueDock))
```

所以插件照抄这个形状就行：`kind: list` → 可以多占位；`inject(sessionId)` 拿得到会话 id；
`order` 决定谁在上面。本插件用的就是这条：`client.js` 里 `apply()` 内的
`ctx.slots.inject(DOCK_SLOT, …)` → `ctx.slots.register({ name: DOCK_SLOT, id: 'study-notes-selection', order: 10, inject })`
（按符号定位，不写行号——行号会随任一改动漂移；**改这段时请同步 `ui-contract.test.js` 的断言**）。

#### 5.4.2 为什么不用 `conversation.input.attachments`

那个槽位是**草稿附件条 + drop target**（文件拖进输入框时冒出提示的地方），是本需求的天然候选，
但**用不了**，两条硬理由：

1. 它是 **`kind: "single"`** —— 单座，只允许一个占用者：
   `<dsh>/node_modules/@deepseek-ai/dsh-client-ui-conversation/lib/client.js:20096-20099`
   ```js
   "conversation.input.attachments": { kind: "single", scope: "session-maybe" }
   ```
2. 那个单座**已经被占了** —— `@deepseek-ai/dsh-client-ui-attachment` 注册进去了：
   `<dsh>/node_modules/@deepseek-ai/dsh-client-ui-attachment/lib/client.js:901-903`
   ```js
   ctx.slots.inject("conversation.input.attachments", () => ctx.slots.register({
     name: "conversation.input.attachments", ...
   ```
   它拿到的 props 是 `{ attachments, canAcceptDrop, onAddFiles, onRemoveAttachment, uploads, onRetryFile, dropLimits }`
   （`ui-conversation/lib/client.js:19204-19219`），渲染在草稿编辑器**上方**（`:19204` vs `:19220`）。

结论：**不能**。第二个占用者会顶掉或撞掉附件条——两种结果都不是我们要的。
（"顶掉还是报错"这一层没有实测，标 **未验证**；但无论哪种，都不该这么干。）

想真正长出「跟文件拖进来一样的芯片」，正路是把选区做成**草稿里的引用跨度**而不是占一个槽位：
`@deepseek-ai/dsh-client-ui-reference` 就是靠 `inputTriggers.registerSource(source)` 往 `@` 候选里
挂源的（`<dsh>/node_modules/@deepseek-ai/dsh-client-ui-reference/lib/client.js:368`），
而 `dsh-better-sidebar` 的注释也点明了造芯片需要草稿的 span-CAS 版本号
（`draftRev`，"required to mint a structured file-reference chip"，
`<profile>/node_modules/dsh-better-sidebar/src/context-types.ts:665-668`）。
这条是下一里程碑的活，不是现在。

#### 5.4.3 退路（如果 dock 那条在实机上不成立）

| 退路 | 做法 | 代价 |
|---|---|---|
| 侧边窗自己的底部条 | 芯片画在阅读页里、选框下方，不进中间列 | 用户要的是"输入框上方"，这条不满足；但零风险 |
| 读 `conversation.composer.dock` | 同文件 `:20128-20131` 也是 `list`，挂在 `conversation.composer.bar` 下 | 位置在输入框**下方/内部**工具行那一带，不是正上方 |
| 只写草稿不画芯片 | 现在 `appendToComposer()` 这条路 | 少了"看得见的一枚芯片"，但选区一定送得到 |

#### 5.4.4 选区正文怎么到模型手上

```
阅读页里划选 / 拖框 → 浮出「就问这段」
  → postMessage 给同源的父页（标签页组件）
  → ① 记进 pending（芯片据此渲染）
  → ② 写进该会话 composer 草稿：ctx.conversation.input.for(actx).setDraft(...)
```

依据（`dsh-better-sidebar` 就是把文件引用这么塞进输入框的）：

- `SidebarSessionInput { state.getSnapshot(): {draft, draftRev}; setDraft(text): void }`
  —— `<profile>/node_modules/dsh-better-sidebar/src/context-types.ts:664-671`，注释写明 `setDraft`
  是 "the input machine's single public write path"；
- 拿到它的路径是 `ctx.conversation.input.for(actx)` —— 同文件 `:675-677`；
- 而 `for(actx)` 需要该会话的 Agent 作用域，`ctx.agents.scope(id)` 正是 "the ticket
  `ctx.conversation.input.for` requires to reach that session's composer" —— 同文件 `:630`。

`client.js` 里 `appendToComposer()` 按这条链路实现，两处 service 都用 `ctx.get()` 防御式读取：
任一处缺失就 `console.error` 而不是抛，选区仍留在阅读页和芯片里。

**"点发送后芯片自动消失"没做**：草稿发送是宿主的动作，我们没有钩子。现在芯片只在
点 ×、按 Esc、或阅读页里点别处时消失（`client.js` 的 `pending.delete` + `post('clear')`）。

### 5.5 侧边窗里的自定义页面跑在什么沙箱里

分两种落法，结论不一样，别混：

| 落法 | 谁决定 sandbox | 实际属性 | 结论 |
|---|---|---|---|
| **本骨架**：betterSidebar 标签页 → 我们自己 iframe 自己的页面 | **我们** | `ReaderTab` 里 `<iframe sandbox="allow-same-origin allow-scripts">`（`client.js`，按组件名+属性定位，不写行号；**改这段时请同步 `ui-contract.test.js` 的断言**） | 选区/指针 API 全可用 |
| 走宿主侧栏的 URL 打开（`sidebar_open` 的 `url` 分支） | 宿主 | `sandbox="allow-scripts allow-forms allow-same-origin allow-popups allow-popups-to-escape-sandbox"` | 选区/指针 API 全可用，**但同源页面开不了**（见 5.5.2） |

#### 5.5.1 sandbox 里哪些能力还在

`allow-scripts` + `allow-same-origin` 这对组合下，iframe 里的文档就是它自己的普通文档：
`document.getSelection()`、`pointerdown/move/up`（画矩形全靠它）、`document.caretRangeFromPoint`、
`Element.getClientRects()` / `getBoundingClientRect()`、`window.getSelection().getRangeAt()`
**全部照常可用**。sandbox 关掉的不是 DOM API，而是四类"越界"能力：顶层导航、弹窗、
下载、表单提交目标，以及（去掉 `allow-same-origin` 时的）同源身份。

依据是实测的宿主实现，不是猜：DSH 原生侧栏浏览器用的就是这个组合，
`<dsh>/node_modules/@deepseek-ai/dsh-client-ui-sidebar-browser/lib/client.js:920`：

```js
const WEB_BROWSER_SANDBOX = "allow-scripts allow-forms allow-same-origin allow-popups allow-popups-to-escape-sandbox";
```

`:968-983` 建 iframe、`:974` 挂 sandbox 属性。它自己在里面跑完整的页面渲染，说明这套属性不挡 DOM。

**本骨架的结论：能。** 而且更省事——iframe 是我们自己写的，属性我们说了算。
`web/reader.html` 里的矩形框选就是纯 `pointerdown/pointermove/pointerup` +
`getBoundingClientRect()` 求交集，没有任何需要额外权限的 API。

**代价（要说清）**：`allow-same-origin` + `allow-scripts` 等于几乎没沙箱——框架页能摸到父页的 DOM。
对"我们自己端出来的静态页"可以接受；将来若允许读用户放进来的 HTML，必须去掉 `allow-same-origin`，
那时 `postMessage` 的 targetOrigin 要改成 `'*'` 并在父页做来源校验，`fetch` 也会变成跨源。
（这条是设计约束，不是当前行为。）

#### 5.5.2 「走侧栏 URL 打开」这条路对同源页面**不通**

这是本次最重要的一条否决结论。原生侧栏浏览器在把地址变成标签页之前会做协议+来源校验：

```js
// <dsh>/node_modules/@deepseek-ai/dsh-client-ui-sidebar-browser/lib/client.js:387-393
if (url.protocol === "https:" || url.protocol === "http:") {
  if (applicationOrigin !== void 0 && applicationOrigin !== "null") try {
    if (url.origin === new URL(applicationOrigin).origin) return { ok: false, reason: "application-origin" };
```

错误文案（同文件 `:1477` / `:1506`）：

```
"error.application-origin": "不能在嵌入浏览器中打开 DSH 应用自身。"
```

而且 `start(initialUrl)` → `loadUrl()` 走的是同一个解析器（同文件 `:484-500`），
所以**不是只有地址栏输入才拦，从外部带 URL 进来的种子也一样拦**。

我们的阅读页由 `ctx.webServer` 端出，天生就是**应用自身 origin**（`http://127.0.0.1:53937`）。
所以：

> **结论：不能。** 不能用"宿主侧栏的 URL 打开方式"打开插件自己的同源页面。

要还走 URL 这条路，只有一个绕法：插件另起一个**不同端口**的本地 HTTP 监听
（`node:http` + `127.0.0.1:0` 随机端口），那就是另一个 origin，宿主浏览器不会拦。
代价：多一个监听要自己管生命周期、自己加鉴权、跨源后 `postMessage` 要显式 targetOrigin。
**不建议**，除非 §5.4.1 的 dock 那条在实机上失败。

#### 5.5.3 退回「在对话框里粘贴选区」

| 维度 | 判断 |
|---|---|
| 能不能做 | **能**，而且已经不依赖任何插件能力：`navigator.clipboard.writeText` + 用户 Ctrl/Cmd+V |
| 值不值得退 | 只在上面两条都失败时退。它把"选区→提问"的两步变成四步（选、复制、切列、粘贴），正好是用户想省掉的 |
| 本骨架里的位置 | 阅读页的「只复制」按钮已经在了（`web/reader.html`，`#copy-button`）——退路是现成的，不是纸上的 |

### 5.6 插件客户端代码能不能给宿主页面挂全局监听

**能。** 插件 Client 半边不是跑到某个隔离容器里去的——它是宿主页面里的一个模块，
拿到的 `window`/`document` 就是应用那一份。

证据一（宿主自己的包就这么干）：右侧栏插件在 `apply` 里对 `document` 挂观察器 ——
`<dsh>/node_modules/@deepseek-ai/dsh-client-ui-sidebar-right/lib/client.js:4981`

```js
if (typeof document !== "undefined") ctx.effect(() => observeSidebarFocus(document), "ui-sidebar-right: focus");
```

证据二（生态里的第三方插件也这么干，而且用的正是本需求要的那几个事件）：
`<profile>/node_modules/dsh-better-sidebar/src/client/`

| 文件:行 | 挂的是什么 |
|---|---|
| `AnchoredPopover.tsx:131` | `document.addEventListener('mousedown', onMouseDown, true)` |
| `AnchoredPopover.tsx:132` | `document.addEventListener('keydown', onKeyDown, true)` |
| `md-toc.tsx:90` | `document.addEventListener('pointerdown', onPointerDown)` |
| `ime-guard.ts:105` | `document.addEventListener('keydown', onKey, true)` |

（捕获阶段 `true` 也用得好好的，说明不是"只能在自建容器内"。）

**但有个边界，必须记住**：宿主页面里挂的监听**看不进 iframe**。阅读页在 iframe 里，
所以选区的手势（`pointerdown` 拖框、`getSelection`）只能在**阅读页自己的文档**里挂；
父页那一侧只负责收 `postMessage`。本骨架就是这么切的：`web/reader.html` 里挂手势，
`client.js` 里挂 `window.addEventListener('message')`。

还有一条软约束：`<skill>/cordis-plugin-development/references/ui-plugin.md:13` 明确不许
"读别的插件的 DOM、样式表或组件源码去估算位置"。挂在 `document` 上做自己的手势没问题，
去改别人的 DOM 不行。

### 5.7 一句话汇总（能 / 不能 / 未验证）

| 问题 | 结论 | 依据 |
|---|---|---|
| 右侧栏是宿主提供的还是 better-sidebar 提供的 | **两层**：那一列是宿主的，标签页体系是 better-sidebar 的 | `packages.md:114`；`dsh-better-sidebar/README.md:131` |
| 插件能否往侧边窗挂自定义内容 | **能**（`registerTab` + `component`） | `service.d.ts:603`、`:272` |
| 侧边窗里的自定义页面是否跑在 sandboxed iframe | **本骨架：是我们自己建的 iframe，属性我们定**；宿主 URL 标签页：是，`allow-same-origin` 在 | `client.js`；`sidebar-browser/lib/client.js:920` |
| iframe 里 `getSelection` / 指针画框 / `caretRangeFromPoint` / `getClientRects` | **能** | 同上 sandbox 属性；这些是普通 DOM API |
| 用宿主侧栏 URL 方式打开插件自己的页面 | **不能**（应用自身 origin 被明确拒绝） | `sidebar-browser/lib/client.js:387-393`、`:1477` |
| 退回「粘贴选区」 | **能**，但只在上面失败时才退 | `web/reader.html` 已有「只复制」 |
| 选区块芯片放 `conversation.input.dock` | **能**（`list` 槽位，宿主自己也在用） | `ui-conversation/lib/client.js:19953`、`:17907`、`:17264` |
| 芯片放 `conversation.input.attachments` | **不能**（`single`，已被附件插件占） | `ui-conversation/lib/client.js:20096`；`ui-attachment/lib/client.js:901` |
| 插件客户端代码能否给宿主页挂全局监听 | **能**（但看不进 iframe） | `sidebar-right/lib/client.js:4981`；`dsh-better-sidebar/src/client/AnchoredPopover.tsx:131` |
| 芯片在「点发送」时自动消失 | **未验证／未实现**（宿主没有发送钩子给插件） | — |
| dock 那个槽位在实机上真的画出芯片 | **能**（t4 装进隔离 profile 后真看到，见 §12.3） | `evidence/04-chip-reader-selection.png`、`06-chip-with-figure.png`、`07-chip-graph-selection.png` |

## 6. 事实六：资料摄取层（t2）

**结论**：PDF / PPTX / EPUB / Markdown 都能**按需**解析成「文字 + 每页字数 + 图」；扫描版有判据、有明确标记；
抽不出来的公式和图留 `[公式]` / `[图]`，位置不动；原文件只登记路径与 sha256，**不复制、不修改**。
整层**零依赖**——只用到 Node 内置的 `node:zlib` / `node:crypto` / `node:fs` / `node:path` / `node:sqlite`，
没有任何要编译的东西（`package.json` 的 `dependencies` 仍为空，`manifest.test.js` 有一条守着）。

### 6.1 支持什么、明确不做什么

| 格式 | 怎么读 | 验到什么程度 |
|---|---|---|
| PDF（文字版） | 纯 JS：对象扫描 → 对象流展开 → 页树 → 内容流 → 字体解码（`src/ingest/pdf/`） | **真书实测**：人教五•四学制数学八年级下册，126 页、60561 字、均 480.64 字/页 |
| PDF（扫描版） | 同上，但抽不出字；按 §6.3 判定 | **真书实测**：地理图册八年级下册，52 页、0 字、`scanned=true` |
| PPTX | 纯 JS：ZIP → `presentation.xml` 的 `sldIdLst` + rels 定顺序 → 每页 `<a:t>`；**外加版式几何**（`src/ingest/pptx.js`，t111） | python-pptx 1.0.2 生成的 deck：2 页、顺序正确、标题、图抽出、**图片框 0.55/0.27/0.25/0.25 是文件里的坐标**；自造夹具验两框不同位置与字号、三级缩进 1/2/3、缺 `a:xfrm` 不炸 |
| EPUB | 纯 JS：ZIP → `container.xml` → OPF → `spine` 顺序（`src/ingest/epub.js`） | Project Gutenberg 的《爱丽丝》：14 个文档、132120 字、`linear="no"` 的 nav 被跳过 |
| Markdown（`.md` / `.markdown`） | 纯 JS、零依赖：标题分章 → 代码围栏/`$$` 原样 → 图片按相对路径读盘（`src/ingest/markdown.js`） | 自写样例 11 条（标题/无标题/代码/公式/图/坏 frontmatter/越界路径）；**没拿真实笔记库跑过**，见 §6.10 第 13 条 |
| 老版 `.ppt` / `.doc` / `.xls` | **不做** | 设计稿 §4.2 已定：上古二进制格式没有靠谱纯 JS 解析器，直接报「另存为 pptx」 |
| DOCX / XLSX | **不做**（本任务范围外） | 同属「压缩包 + XML」，路子已经铺好（`zip.js` + `markup.js`），但没实现也没测 |

**PPTX 的版式是「按文件自己的坐标画」，不是转 PDF**（t111）。每页多两个字段：
`shapes[]`（每个形状的 `box` 是**占页面的比例** 0–1、`role` 是 `title`/`subTitle`/`body`、
段落带 `level`（1 起）、每个 run 带 `sizePt` 与 `bold`、图片带 `blobPath`）和
`size`（`p:sldSz` 的 EMU + 宽高比）。这样前端不装 LibreOffice 也能把标题放回左上、图放回右下——
**不用「别人机器上有没有那个程序」来换效果**。缺 `a:xfrm` 的形状按 0,0 全宽处理并记一条 warning；
占位符继承版式（本来就没有 `a:xfrm`）不算异常，不吵。
缓存版本因此从 v5 升到 v6（见 §6.4）：v5 的 PPTX 页没有 `shapes`/`size`，重开时会重解析一次。

不支持的后缀不是静默忽略：`ingestMaterial()` 抛 `IngestError`，`code: 'unsupported-format'`，
`message` 里列出支持的后缀。

### 6.2 占位符：三种，位置不动

| 占位符 | 什么时候出现 | 为什么不是别的 |
|---|---|---|
| `[图]` | 一个图 XObject（或内联图）；**抽得出文件也照样留**，因为它是原文里的位置标记 | 图和公式在 PDF 里可能都是「一块图形」，静默丢掉模型就会以为原文没有图 |
| `[公式]` | ① PPTX 的 OMML、EPUB 的 MathML；② PDF 里**数学字体**（Symbol / Cambria / MT Extra / STIX…）的运行**没有 `/ToUnicode`** | 见下 |
| `[?]` | 普通字体、但字形映射不到 Unicode（CID 字体缺 `/ToUnicode`） | 这是**编码坏了**，不是公式；混成 `[公式]` 等于撒谎 |

**为什么 PDF 里的公式经常是 `[图]` 而不是 `[公式]`**：这些教材的公式是当图片排进去的，
提取器能拿到的就是一个图片对象，它没有可靠的「这是公式」信号。硬猜会把一段文言文标成公式。
所以规则是：**只有拿得到「这是数学」的证据时才写 `[公式]`**，否则一律 `[图]`，并在
`page.images[].reason` 里写清为什么没能出文件。

**数学字体缺 `/ToUnicode` 时为什么整段作废**：Identity-H 的字节是字形号（GID），不是字符。
套 StandardEncoding 去解会把 `\x61` 解成 `a`，而原文可能是 `α`——**读者看不出来，模型更看不出来**。
这时整段写成 `[公式]`，位置保住、字符一个都不编（`src/ingest/pdf/fonts.js` 的 `decode()` 有注释）。
真书里确实会发生：人教版物理选择性必修第三册第 107 页因此得到 3 个 `[公式]`。

### 6.3 扫描版：两个条件同时满足才算

`src/ingest/scanned.js`：

```
scanned = 平均每页可见字数 < 50（DEFAULT_MIN_CHARS_PER_PAGE）
       且 零字页占比 >= 0.8（DEFAULT_EMPTY_PAGE_RATIO）
```

两个都要，原因是**只看平均会误杀**：一张两页的课件平均 22 字，按老规则会被判成扫描版，
然后弹出一个按页收费的 OCR 报价，而它根本不是扫描件（这条是 t2 写测试时真撞上的，见
`ingest-archive.test.js` 那条 PPTX 断言与 `ingest-pdf.test.js` 里 "a scan needs both…"）。

「字数」全链路只有**一个定义**：读者看得见的字符，占位符和空白都不算
（`placeholder-marks.js` 的 `visibleCharCount`）。所以 `page.chars`、`pageCharCounts`、
`stats.avgCharsPerPage`、扫描判定四处的数字永远对得上（有测试断言总和相等）。

判定为扫描版时返回的是**明确标记，不是空白成功**：

```
scanned: true, scannedReason: 'avg-chars-below-threshold',
textAvailable: false, status: 'scanned',
scannedDetail: '每页平均只有 0 个字（阈值 50），且 100% 的页一个字都没有…要读文字得先 OCR…'
```

**OCR 不做，也不会偷偷做**（设计稿 §4.2.1 的红线：整本 OCR 属于大批次花钱，必须本人点头）。
扫描版的图本身照抽：实测地理图册 52 页、52 张图全部落盘，配图不受影响。

### 6.4 元数据：从路径白捡，捡不到就留空

`src/ingest/metadata.js`，只用文件名 + 目录结构，不调模型：

| 字段 | 从哪来 | 实测（人教五•四学制数学八年级下册） |
|---|---|---|
| `subject` | 目录段精确匹配优先，其次最长匹配（`生物学` 赢过 `生物`、`地理图册` 赢过 `地理`） | `数学` |
| `stage` | 段里出现 `小学/初中/高中` | `初中` |
| `grade` | `X年级` / `高X` | `八年级` |
| `volume` | `上册/下册/全一册`、`必修/选择性必修/选修 X`（`第` 可有可无） | `下册` |
| `semester` | 上册→`第一学期`，下册→`第二学期`，**全一册不给学期** | `第二学期` |
| `edition` / `publisher` | 段形如 `人教版-人民教育出版社` | `人教版` / `人民教育出版社` |
| `schooling` | 段里出现 `五•四学制` | `五•四学制` |

每个值都会在 `metadata.evidence` 里记下**它出自哪个路径片段**，便于事后核对；
捡不到的字段一律 `null`（`/tmp/downloads/scan_0012.pdf` 那种路径只留 `title`），不猜。

### 6.5 登记不复制：怎么证明

`materials` 表（`src/db.js`，schema v2，v1 库原地升级）只存**路径事实**：

```
id(路径摘要) path sha256 size format title subject volume semester grade stage
publisher edition status page_count avg_chars_per_page parsed_sha256 parsed_at created_at updated_at
```

插件写盘的东西只有两样：`cache/<id>.json`（文字与统计）和 `assets/<id>/fig-00N.(png|jpg)`（图）。
**原文件永远只读**，证明是三段式：

1. 解析前 `sha256OfFile()`（分块读，不整本进内存两次）；
2. 解析用的缓冲区再算一次 sha256，和①不一致就直接报 `file-changed`，不拿混合快照骗人；
3. 解析后再算一次，不一致同样报错。

`ingest-pdf.test.js` 的断言（不是口头承诺）：解析前后 sha256 相等、`size` 相等、`mtimeMs` 相等，
并且**遍历整个数据目录，没有任何文件的 sha256 等于原文件**（复制会留下副本，改会变哈希）。

### 6.5.1 资料移动或改名后修复路径

可以对助手说「把这份资料的路径改到 /新位置/讲义.pdf」。助手用 `study_source_relink` 接收原资料编号与新绝对路径。程序读取文件的 SHA-256，以原登记或上次解析的内容为准。

新位置空闲时，原资料编号随资料移动。新位置已有同一份文件的登记时，合并为一条可用登记，旧编号仍可用来打开阅读链接。笔记的页码、引文、图片和图谱证据继续可用；来源指向新的位置。不同内容或格式会返回 `content-mismatch`。新文件保持原样。

数据库 v17 新增资料别名表。迁移沿用数据库与 WAL/SHM 备份和读回检查，保留当前复习进度。此功能通过工具显式执行，迁移本身不会合并登记。

### 6.6 缓存与失效

`cache/<id>.json` 存整份解析结果（页文本、字数、图 URL、统计、元数据、警告），
`id` 是**路径**的摘要（书不改名就一直是同一个 id），`sha256` 是**内容**的指纹。命中条件：

- `cacheVersion` 相同（提取器语义变了就 +1，旧缓存自动作废）；
- `sha256` 与当前文件一致；
- 缓存里每个 `image.url` 指向的文件**真的还在**（手删了图就重解析，不返回断链的页）。

实测（8 MB 那本数学，M1，三次取范围）：冷解析 **643–920 ms**，命中缓存 **19–22 ms**
（缓存里最贵的那步是 sha256 与读盘，解析本身被完全跳过）。写入用 `writeFileSync(tmp)` + `renameSync`，
避免半截 JSON 被读到。

### 6.7 实测读数（2026-11-08，node v26.7.0，M1 Mac，`node --test` 58 项全绿）

| 输入 | 格式 | 单元 | 页/章 | 字数 | 均字/页 | 图（找到/出文件） | 占位符 `[图]/[公式]/[?]` | 扫描版 | sha256 前后 |
|---|---|---|---|---|---|---|---|---|---|
| 人教五•四学制 数学八年级下册 | pdf | page | 126 | 60561 | 480.64 | 81 / 74 | 81 / 0 / 80 | 否 | 相同 |
| 地理图册八年级下册 | pdf | page | 52 | 0 | 0 | 52 / 52 | 52 / 0 / 0 | **是** | 相同 |
| python-pptx 生成的《力学讲义》 | pptx | slide | 2 | 44 | 22 | 1 / 1 | 1 / 0 / 0 | 否 | 相同 |
| Gutenberg《Alice》 | epub | chapter | 14 | 132120 | 9437.14 | 1 / 1 | 1 / 0 / 0 | 否 | 相同 |

前 6 页的字数（证明是逐页统计，不是只有总数）：数学 126 页那本 = `[120, 55, 295, 556, 144, 193]`；
地理图册 = `[0, 0, 0, 0, 0, 0]`。

出图格式的实测分布（为什么 §6.10 的第 2 条要写清楚）：

- 地理图册八年级下册：`{jpg: 52}`，即 52/52 全部可显示；
- 数学八年级下册：`{jpg: 74, JPXDecode 失败: 2, CCITTFaxDecode 失败: 3, colorspace 失败: 2}`
  —— 81 张里 74 张出文件，7 张只有 `[图]` + `reason`。

### 6.8 调用形状

```js
import { ingestMaterial } from './src/ingest/index.js'

const result = ingestMaterial({
  filePath: '/abs/path/book.pdf',      // 只读；绝不移动/复制
  paths: { assetsDir, cacheDir },      // 来自 paths.layout(dataDir)
  force: false,                        // true = 忽略缓存重解析
  minCharsPerPage: 50,                 // 可选，覆盖扫描阈值
})

result.pages[0]            // { text, chars, placeholders, images[{url, ok, ext, offset}] }
result.pageCharCounts      // [{ index, chars }]
result.stats               // { pages, chars, avgCharsPerPage, figures{found,extracted}, placeholders{...} }
result.scanned / textAvailable / scannedReason / scannedDetail
result.metadata            // §6.4 那些字段 + evidence
```

图的 `url` 形如 `/study-notes/assets/<id>/fig-001.jpg`——就是 §4 那条只读路由的地址，
可以直接塞进 GenUI 的 `image` 组件（同源相对路径，不需要 `file:` / `data:`）。

### 6.9 跨平台：Mac 上跑通了，Windows 没跑过

**能保证的**（代码结构层面）：

1. **零原生依赖**：只用 `node:zlib`、`node:crypto`、`node:fs`、`node:path`、`node:sqlite`，
   没有 node-gyp、没有预编译二进制；两个平台同一份字节。
2. **路径全走 `node:path`**（`path.join` / `path.resolve`），不拼字符串，不把 `file://` 塞给 `fs`。
3. **压缩包内部路径一律 `path.posix`**（`pptx.js` / `epub.js`）。这一点在 Windows 上很关键：
   ZIP 里的名字是 `/` 分隔且**大小写敏感**，用 `path.join` 会被转成 `\`，直接读不到部件。
   我们是**在内存缓冲里按名字查表**，所以 Windows 的文件系统大小写不敏感也影响不到它。
4. **写盘文件名只有 `fig-001.png` 和 `<16 位小写 hex>.json`**：没有 `:`、`?`、`*`、空格，
   Windows 保留字和非法字符一个都碰不到。
5. **解析时不留打开的文件句柄**：`readFileSync` / `sha256OfFile` 都是读完/算完立刻关，
   所以 Windows 上用户随时可以改名、移动、拿资源管理器打开那本书，不会 `EPERM`。
6. **缓存是"写临时文件再 rename"**：Node 的 `fs.renameSync` 在 Windows 上会覆盖同名文件，
   不会留半截 JSON。
7. **文本一律 LF**，缓存 JSON 用 UTF-8 写；中文书名走 `fs` 的 UTF-8 路径，不经过控制台编码。

**Windows 上的已知风险（没机器，没测过，照实列）**：

1. **MAX_PATH 260**：教材树的目录名长（`初中（五•四学制）/数学/人教版-人民教育出版社/八年级/…`）。
   默认 `$DSH_HOME` 在 `C:\Users\<名>\.dsh\study-notes`，加上 `assets/<16 hex>/fig-001.png`
   仍然短，但**如果数据目录被指到很深的自定义路径**就可能撞 260。办法：Windows 上开长路径支持
   （`LongPathsEnabled=1`），或者把 `config.dataDir` 设在盘根附近。
2. **文件锁/杀毒**：Windows 的实时扫描会让"读 8 MB PDF"慢一些，`EBUSY` 在别的进程正写该文件时
   理论上可能出现。我们的读只在 `readFileSync` 那一下，失败会向上抛成 `IngestError`，不会静默成功。
3. **`fs.realpathSync` 的软链语义**（`src/assets.js` 的围栏）在 Windows 上对 junction/symlink
   的历史行为不一样；测试里的软链逃逸用例在 macOS 上过，Windows 上需要重跑一遍才算数。
4. **大小写不同的同名书**：路径摘要按真实路径算，`Book.pdf` 和 `book.pdf` 在 Windows 上是同一个文件
   （同一个 id），在 macOS 上也一样（默认大小写不敏感卷），Linux 上会是两个 id。可接受，但要知道。
5. **`node:sqlite` 在 Windows 上写 WAL**：和 t1 记的是同一件事（网络盘/同步目录会静默退回 `delete`），
   摄取层只是往里写 `materials` 行，没有额外假设。
6. **CRLF**：缓存 JSON 里如果混进 CRLF 不影响读取（`JSON.parse` 不挑），但测试断言的是我们**写出去**的
   字节，Windows 上没有"文本模式"这一层（Node 不做 CRLF 转换），所以不会漂。

一句话：**结构和写盘面都按双平台写的，但 Windows 上必须真跑一遍 `node --test` 才能算"支持"**。

### 6.10 边界与已知缺口

1. **PDF 只做到"能读"**：不重建版面、不做分栏/表格识别；行边界靠文本矩阵 Y 跳变判断，
   长段落会被切成多行（阅读页后面要重排，这是它该干的活）。
2. **图片解码面**：`DCTDecode`（JPEG）要分两类——
   - **1–3 分量**：浏览器自己能画，原样出 `.jpg`（体积最小）；
   - **4 分量（CMYK/YCCK，Adobe APP14）**：浏览器会画成**近黑矩形**（样本是反相 CMYK，没人替它取反）。
     这类必须自己解码、转 RGB 再出 PNG：`src/ingest/jpeg/decoder.js`（纯 JS 基线解码）+ `png.js`。
     真教材实测：73 张这种图，修前 74 张里只有 1 张（灰度那张）看得见；修后 74/74 可显示，
     浏览器 canvas 实测 meanLum 中位数 187.2、近黑 0 张（`evidence-t14/`）。
   - 8 位 `DeviceRGB`/`DeviceGray` 的 `FlateDecode` 位图同样重编码成 PNG。
   - **JBIG2 / CCITT / JPX / LZW 不解码**，只留 `[图]` + `reason`；渐进式 4 分量 JPEG 也拒绝
     （`jpeg-cmyk:progressive`），绝不发黑块。中文扫描教材大量用 JBIG2，所以扫描版的"图能显示"
     目前只对 JPEG 那部分成立（地理图册 52/52 是 JPEG；某本物理书 721 张里只有 225 张能出文件）。
3. **不做 PDF 表单/注释/图层**，不做旋转页校正，不读 `/StructTree`。
4. **加密 PDF 直接拒**（`PdfError('encrypted')` → `IngestError('parse-failed')`），不猜密码。
5. **公式永远是占位符**：不做公式识别、不转 LaTeX。要还原公式要么看图，要么以后走视觉模型。
6. **没有 OCR**（按设计稿：只报警不动手）。
7. **单文件上限 512 MB**（`MAX_MATERIAL_BYTES`），一本书整块读进内存；没有流式解析。
   1056 本的批量扫描是下一层的事，摄取层一次只保证一本。
8. **没有并发保护**：同一本书被两个调用同时解析会各写一次缓存（后写的赢，不会坏），
   但没有锁文件。宿主里阅读页是单用户串行的，够用。
9. **`materials.status` 由调用方推进**：`ingestMaterial()` 不写库（它不知道 db），
   `markMaterialParsed()` 是给路由/命令层用的；「解析后马上更新状态」等到接线那一步再合并。
10. **CMYK 图的代价**：转换过的图是 PNG，比原 JPEG 大（数学八下 74 张共 5.2 MB），
    摄取从 ~0.9 s 变 ~2.9 s；要压回去得写一个 JPEG 编码器，这轮没写。
    另外解码器只做基线顺序式（`SOF0`/`SOF1`），渐进式/算术编码/12 位一律拒绝并写明 code。
11. **残留 529 个家具串标点：按口径不清**。这些是页眉页脚装饰串里**带页码数字**的片段
    （数学八下实测 `!"#,&-./0` 一类，126 页共 529 个字符 / 123 串）。丢弃规则刻意要求
    「不含字母数字」，所以它们活了下来——**这是有意的取舍**：把规则放宽到「标点+数字」，
    就有把 `(2.4-0.5)` 这类真算式一起杀掉的风险；0.89% 的残留属于「读起来碍眼但不误导」，
    误杀真内容才是大问题。**这条不改规则**，已按队长裁定登记为已知限制。
12. **控制字符已降级为 `[?]`**：CMap 把少数字形映射到控制码（C0 / DEL / C1）时，这些字符
    **不再进正文**，改为与 PUA 同一路径——丢弃并在原位留一个 `[?]`（`fonts.js` 的
    `isControlCode` / `finaliseRun`，`content.js` 的 `reason: 'control-character'`）。
    实测：数学八下从 711 个（84 页）降到 0，代价是 `[?]` 从 310 涨到 584（+274，按 run 计）；
    物理选必三本来就没有，242 → 242 未变，`[图]`/`[公式]` 两本都不变。
    证据：`evidence-t18/`（脚本 + 八个 JSON，含改前/改后与时点）。
13. **Markdown 只测了自写样例**：11 条测试全是我们自己造的字符串，没有拿真实笔记库
    （Obsidian/思源导出、含表格与脚注的长文）跑过。已知没做：**引用式图片**（`![a][id]` +
    `[id]: path`）、**HTML 块**（`<img>`、`<details>`）、**表格对齐**、**脚注**、
    **setext 标题**（下划线式 `===`/`---`）、**围栏内嵌围栏**。这些现在会当普通正文原样保留，
    不会丢字，但也不会被当成结构。
14. **重排阅读器会把相邻短行合并**：`web/reader.html` 的 `groupLines()` 按「句末标点或 160 字」
    才断段，所以 `.md` 里一个代码块会被并成一段、缩进被 trim 掉。**摄取层已经把代码逐行原样保留**
    （测试守着），显示被合并是阅读器那一侧的事，属于跨 owner 的已知限制，未在本轮修。
15. **Markdown 的图片只在资料目录树内解析**：`![](../x.png)` 这类越界路径、绝对路径、
    `http(s):` 远程图一律不读，原位留 `[图: alt]` 并在 `warnings` 里说明原因
    （`outside-material-directory` / `absolute-path` / `external-reference`）。
    这是有意的：一个文档不该让我们去读它目录之外的磁盘。

## 7. 事实七：note 数据层 + 六个模型工具 + 对外接口（t3）

**结论**：note 能建、能改、能删、能按标题/正文/标签检索，来源锚点到「文件＋页码区间＋段落区间」；
设计稿 §4.13 的六个工具（**t3 时就是这六个**；现为 18 个，见 §7.2）都能被模型真实调用（不是桩，
走的是宿主**真实的** `@deepseek-ai/dsh-tools` 注册表）；抽出来的图能按资源编号被浏览器取到（HTTP 200，Content-Type 正确）。
数据只有一处落盘：`$DSH_HOME/study-notes/`。

### 7.1 数据：一处落盘，schema v3 原地升级（t3 当时的版本；现行版本见 §3 与 §15）

| 东西 | 落在哪 | 说明 |
|---|---|---|
| note 行（标题/正文/标签/图/来源锚点/时间） | `study-notes.db` 的 `notes` 表 | 正文**只存库里一份**，不另写 md 副本（见下） |
| 复习排期 | 同一库的 `review_state` | t1 就有的表；建 note 时顺手给 `due`（=排进推送队列） |
| 谁改的、看了什么 | 同一库的 `events` | v3 加 `actor` 列，值 `user` / `model` |
| 连边 | 同一库的 `graph_edges` | `origin` ∈ `tag` / `model` / `user`，`basis` 写清依据 |
| 资料登记 | 同一库的 `materials` | t2 的表，只存路径与哈希 |
| 抽出的图 | `assets/<materialId>/fig-00N.(png|jpg)` | t2 写的，**t3 不复制、不重写**，只按编号引用 |
| 解析缓存 | `cache/<materialId>.json` | t2 写的，t3 只读 |

schema 从 **v2 → v3**，`notes` 新增 7 列、`events` 新增 1 列（`src/db.js` 的 `V3_NOTE_COLUMNS` /
`V3_EVENT_COLUMNS`）：

```
notes.source_page_end     notes.source_material_id   notes.source_para_start / source_para_end
notes.images              notes.selection_id         notes.origin
events.actor
```

升级是**原地**的：`CREATE TABLE IF NOT EXISTS` 不动的老表 + `migrateSchema()` 逐列
`ALTER TABLE ADD COLUMN`（每列自带 `PRAGMA table_info` 判重，中断可重跑），新索引放在迁移**之后**
执行（`POST_MIGRATION_SQL`），否则 v2 库会因为索引引用不存在的列而升级失败。
`test/notes.test.js` 有一条专门造出 v2 库再升级：`user_version` 到 3、8 列都在、老行一条不少。

**为什么没有 `notes/` 目录**：设计稿 §5 提到"目录：note 正文（md）"，但同一份正文存两处就要处理
"哪份算数、谁先写、怎么对账"，所以 t3 起**库就是唯一真源**，正文从不复制到磁盘。
`notes/` 因此在 t59 被**删掉**：它从建出来那天起就没写过任何东西，留着只会让人以为正文有两份。
已经建过它的老库，下次启动会**安全移除**（空才删；非空说明有人手动放过东西，不删、只打一行说明）。

**没有第二套调度/事件系统**：排期还是 `review_state.due`，事件还是 `events` 表 + 方法
`recordEvent()`，没有另起队列、没有内存事件总线。

### 7.1.5 schema 现行版本（2026-11-17 校正）

`src/db.js` 的 `SCHEMA_VERSION = 18`。v13 删 `notes.form`、v14 统一笔记复习行为、
v15 重建日内排期、v16 加 `review_state.learning_step` / `good_count`（Anki 学习阶段）、**v17 支持资料重链**（`2689d42`，`study_source_relink`）。
v18 在彻底删除笔记时一并清除该笔记的全部评分，升级时清理以往已删笔记残留的流水。归档可恢复，保留评分。
升级前备份数据库及 WAL / SHM，升级在一个事务中完成；原文 §7.1 / §15 里的 v2–v5 是历史记录。

### 7.1.7 Anki 式学习步骤（2026-11-17，代码 `46ee500`）

用户后续明确选用 Anki 原生步骤推进，先用默认 **1分钟 → 10分钟**，通过 AI 修改，不新增设置页。该决定覆盖最初派单中的固定30分钟/12小时/三次毕业规则。

| 当前状态 | 忘了（1） | 勉强（2） | 会了（3） | 太简单（4） |
|---|---|---|---|---|
| 新笔记 / 第一步 | 1分钟，回第一步、清零计数 | 5分30秒，留第一步 | 10分钟，进入第二步 | 毕业 |
| 第二步 | 1分钟，回第一步、清零计数 | 10分钟，留第二步 | 毕业 | 毕业 |
| 已毕业 | FSRS 算下次时间 | FSRS 算下次时间 | FSRS 算下次时间 | FSRS 算下次时间 |

“毕业”是进入 FSRS，**不代表马上再推送**。学习期间不更新记忆强度；两种毕业均按 FSRS 的3分建立记忆，原始按钮评分仍保留。毕业后四档正常按各自 FSRS 评分计算。过午夜不清空步骤，同一天再次到期就再次入队。

- 参数沿用 `learningSteps` 数组，支持 `"10m"/"3h"/"1d"` 或数字天数（每步>0且≤4天）；空数组关闭学习步骤。
- 用户只说“想修改复习机制”时，AI先读取参数、解释用途和四档后果，再按用户选定的值应用。有明确数值就直接应用，无需让用户管理版本。
- 自定义三步 `10m → 30m → 12h` 时，首次会了30分钟、第二次12小时、第三次毕业；首次勉强20分钟。不是每次评分都无条件前进。
- 现有 `study_params` 负责应用和重算；`study_review_queue(noteId=...)` 返回该笔记四档预览，即使它还没到期，也不把它算入到期队列。
- 对话做题与评分（`f3d7734`、`d1d4fe3`）：出题读取/保存结果自动附带四档预计时间；询问评分时用队列工具按noteId刷新，评分卡显示各档的间隔与日期时刻，按钮不可用时在对话中用表格。用户确认后模型调用记录工具，回复实际下次时间。侧栏笔记详情只承担阅读、编辑和查看关联题目的职责。题目内容与内部排期统计仍分开。修改skill后当前对话需重新读取出题全文，宿主工具更新需重开DSH。

schema **v16**：增加 `learning_step` / `good_count`。旧行全部标为已毕业，保留原due和记忆；新笔记从0开始。升级前复制数据库及存在的WAL/SHM，读回做完整性、版本、各表行数核验；事务内升级后再核对旧行。原评分流水不改写，切配置或更正旧评分不会把旧笔记当新学习。旧内置步骤数组转换为当前默认，其余自定义数组保留。

采用的是 Anki 的学习步骤推进方式；仍按精确时刻入队，不实现 Anki 的跨日队列取整或随机扰动。规则来源：[Anki 学习步骤说明](https://docs.ankiweb.net/manual/deck-options#learning-steps)。验收见 `docs/学习笔记插件-派单-Anki学习阶段-20261117.md` 顶部补充；其下原派单保留作历史。

### 7.1.6 出题的两条硬要求（2026-11-11）

`skills/quiz.v4.md`（v1 留档）已含这些规则，属模型侧、不改代码：

1. **数值题必须真正算出来**：题面给出的数就用那组数算一遍，答案给精确值（不是「约」或代公式）；
2. **出题前先自己解一遍**：解得通才发题，解不通就换题或换角度。

### 7.2 模型工具

> 2026-11-09 校正：`TOOL_NAMES.length = 16`（新增 `study_set_language`、`study_graph_focus`）。此前正文写 10/11 是历史值，已按代码对齐。

> 表里前六个是设计稿 §4.13 的六个（t3 交付）；后四个是后续任务加的，本表按**当前注册表**列全：
> `study_material_order`（t22，用户 2026-11-08「顺序靠标签」的定案，读数见 **§15**）、
> `study_review_queue` / `study_review_record` / `study_params`（t29，FSRS 复习闭环：只读队列 / 只追加一条复习事件 / 查看、试算或应用参数）、
> `study_note_delete`（t119/t121，删 note：**先列全部标题问确认，再删**；不设张数上限）。

| 工具 | 参数 | 做什么 | 明确不做什么 |
|---|---|---|---|
| `study_note_create` | `knowledgePoint`、`body`、`sources`、`selectionId`、`title`、`push` | 保存一篇完整正文，资料按页码链接，也可保存用户指定的选段 | 创建新笔记 |
| `study_note_find`（t3） | `query`、`tag`、`limit` | 标题/正文/**标签**检索，返回候选 + 编号 | 不打开、不建 |
| `study_note_open` | `noteId`（省略时按发消息时打开的笔记）、`showInSidebar` | 读取正文和来源；明确要求时在当前会话打开并等待回执 | 只读笔记内容 |
| `study_note_update` | `noteId`、`rev`，以及要修改的 `body`、`title`、`tags` 或 `sources` | 将指定字段保存为同一张笔记的模型修订，版本冲突会提示重新读取 | sources 填完整列表，省略保留，空列表清空；正文和来源一起保存 |
| `study_note_delete`（t119 / t121） | `noteId` 或 `noteIds`、`confirmed`（默认 false） | 删 note：**两步**——不带 `confirmed` 只回读**每一张**标题与合计影响（共 N 张；将删排期 X 条、事件 Y 条、图谱边 Z 条、评分流水 W 条），带 `confirmed: true` 才真删。**不设张数上限**（用户 2026-11-08 定）：安全阀是「列全部标题 + 你点头」，不是数字 | 不存在的 id 只报「没有这张」不算错；真删条数与给的对不上会如实报差 |
| `study_quiz_start` | `noteId`、可选 `questions` | 读笔记及已考角度，或保存模型写好的题 | 不建 note、不改 note、不重排期 |
| `study_source_open`（t3） | `materialId` / `path` / `query` / `page` | 打开资料并翻到某页；多个匹配就**反问** | 不读正文、不建 note |
| `study_source_relink` | `materialId` / `path` | 核对同一份文件后修复资料路径 | 保留旧阅读链接及笔记来源 |
| `study_pipeline_run`（t3） | `materialId` / `path`、`targetChars`、`maxNotes`、`linkGraph` | 摄取 → 切 note → 连图谱，一次跑完 | 不建题、不改已有 note、不插别的东西 |
| `study_material_order`（t22） | `materialId` / `query`、`order`、`swapWith`、`list` | 设/换资料顺序位；`list` 只读当前顺序表 | 不猜章节、不解析文档结构；多匹配就返候选不改库 |
| `study_review_queue`（t29 / t74 / t115 / t116 / t118） | `limit`（可选，不给就全列）、`previewDays`（1–14）、`noteId`、**`scope`**（tag 根，可选） | 只读到期末复习队列——**到期多少列多少，做多少自己决定**（t74 删掉了每日上限 15、连错减半、一天一次那套节流）；或按「今天都答会了」预演每天到期量。复习时按用户本轮要求与出题 skill 决定怎么考。队列给标题、标签和到期时间；用 `study_quiz_start` 读取出题所需正文和已考角度。返回里固定带四档映射（忘了=1 / 勉强=2 / 会了=3 / 太简单=4）与「答完调 `study_review_record`」的记分方式 | **不写任何东西**；不设每日上限；参数里没有时间字段（时间由宿主注入）；**t116/t117：范围是工具参数，不是设置项**——用户说「复习凝聚态」由模型翻译成 `scope: "凝聚态"`，说「A+B 两门」就传 `["凝聚态","热力学"]`（**多根取并集**，不是全部；重复根只算一次；**空数组/空串 = 不限**）；返回里逐个根报命中数、没命中的根单独写「热力学：0 张」；**t118 起日期说人话**——每条带 `dueText`（「今天 / 明天 / 后天 / 3 天后（11-11 周三）/ 已到期 2 小时前 / 逾期 10 天」），原始 `due` 时间戳照留；`previewDays` 预演给 `label`（今天 / 明天 / 3 天后）+ `day`，不列纯 ISO；匹配是 **tag 前缀**（`凝聚态/电子状态` 属于 `凝聚态`，`凝聚态物理` 不属于），返回里回显「范围：凝聚态」或「范围：全部」，传了却 0 条会写清「没有属于「X」的到期 note」 |
| `study_review_record`（t29 / t118） | `noteId`(必填)、`grade`(必填，1–4) | 只追加一条复习事件 + 重算这一张的排期，写后读回核对；**t118 起回执说人话**：`nextDueText`（「4 天后（11-12 周四）」）+ 原始 `nextDue` 并存，message 里两个都给 | 不改历史（触发器挡 UPDATE/DELETE）；不改参数；同样没有时间字段 |
| `study_params`（t29） | `action`(get/propose/apply)、`version`、`params`、`weights`、`sampleSize` | `get` 查看；`propose` 只试算；`apply` 按用户明确要求应用参数或切回已有配置并重算排期（`0e265d3`） | **`propose` 不注册版本、不切生效、不动排期**；`apply` 事务注册及切换，失败回滚，不修改评分流水 |

三条参数原则怎么落地的：

1. **选区用编号，不复述正文**（§4.13 原则 1）。`study_note_create` 的参数只有
   `knowledgePoint / selectionId / title / push`，`test/tools.test.js` 有一条断言
   `body`、`text`、`content`、`markdown`、`quote`、`excerpt` **都不存在**——不是"约定别传"，是
   schema 里就没有这个字段，模型想传也传不进来。正文原样来自选区：测试断言入库的 `body` 与
   选区文本**逐字相等**（含 `$\varepsilon$` 这种公式）。
2. **标签给新值就自动建**（原则 2）。没有"知识点表"要先建，`tags` 就是 note 上的一行 JSON 数组；
   `study_note_find` 的 `tag` 是精确匹配，`query` 也会搜标签（"找关于法拉第的笔记"命中标签
   `法拉第电磁感应定律`）。
3. **一个工具只做一件事**（原则 3）。`study_note_create` 没有 `start_quiz` 开关：测试里
   `find → open → quiz` 是三段独立调用，每一步都断言"没有顺手改库"。

### 7.3 选区：编号活着才有正文，失效就明说

`src/selections.js` 是**内存**里的一条活动选区（"一次只有一个活动选区，再框一次就替换旧的"，
§4.12）。它**故意不落盘**：进程重启后选区编号必然失效，这正是设计稿要的——
"选区已经不存在，工具直接报「选区已失效，请重新框选」，不许拿缓存里的旧内容猜"。

- 失效文案只有一处定义：`SELECTION_EXPIRED_MESSAGE = '选区已失效，请重新框选'`；
- 失效的四种情形（从没框过、编号对不上、被新选区替换、超过 TTL 30 分钟）走**同一个**
  `SelectionExpiredError`，`message` 就是那句话；
- 测试断言：失效时工具**只**返回这句话，且库里一条 note 都没多（不许拿缓存里的旧正文建 note）；
- HTTP 边界也保留原文（`/study-notes/selection` 的错误体里 `error` 就是这句话），客户端可以原样显示。

### 7.4 对外 HTTP 接口（**十条**路由：t3 五条 + t4/t7/t8 五条）

`src/reader.js` 的 `registerHostRoutes()` 是**唯一**注册处，十条互不重叠。
`test/host.test.js` 的期望清单（`ctx.routes.map(([kind, path]))`）就是这十条，顺序与下面两张表一致，
本轮已逐行对照；改路由时先改 `src/reader.js`，再改 `host.test.js` 的清单，最后改这张表。

**t3 的五条**（note / 资料 / 只读图 / 选区 / 阅读页）：

| 路由 | 类型 | 用途 |
|---|---|---|
| `/study-notes/assets` | **prefix** | 抽出的图（只读、Content-Type 走白名单、nosniff + CSP sandbox） |
| `/study-notes/reader` | **prefix** | 阅读页（`web/reader.html`） |
| `/study-notes/note` | **prefix** | note 页（HTML）/ JSON / 改（PUT）/ 删（DELETE）/ 列表 |
| `/study-notes/material` | **prefix** | 一本资料的 JSON（按需解析；`?page=`、`?force=1`） |
| `/study-notes/selection` | **exact** | 阅读器活动选区的 GET / POST / DELETE |

**t4/t7/t8 的五条**（图谱选区 / 题库 / 模板 / 图谱视图 / token 用量）：

| 路由 | 类型 | 用途 | 加它的任务 |
|---|---|---|---|
| `/study-notes/graph-selection` | **exact** | 图谱活动选区（与阅读器选区**两套 store、两条路由**，互不清除） | t4 |
| `/study-notes/quiz` | **prefix** | 一轮题的**读取**：列出一张 note 的各轮（不作任何版本判定，t72）、`?question=<id>` 取单题；**没有作答页面**（t70） | t4 / t70 / t72 |
| `/study-notes/template` | **prefix** | 三个教学模板（GenUI `dsh-ui` spec） | t4 |
| `/study-notes/graph` | **prefix** | 图谱三视图（章节图 / 标签分组 / 内容关系） | t4 建、t8 扩 |
| `/study-notes/usage` | **exact** | 本会话 token 用量（200 真数 / 400 无会话 id / 404 会话不在本进程） | t7 |

**阅读页（t4）要按这三个契约接**：

```http
# ① 框选完 → 把选区交给 Host，拿到编号
POST /study-notes/selection        content-type: application/json
{ "text": "…原文…", "title": "人教…数学 八年级下册", "materialId": "<16 hex>",
  "page": 42, "pageEnd": 42, "paraStart": 2, "paraEnd": 3, "blocks": 2,
  "images": ["<materialId>/fig-001.jpg"] }
→ 200 { "ok": true, "selection": { "id": "s-1a2b3c…", "chars": 96, "images": [...] } }
# 取消选区：DELETE /study-notes/selection
```

```http
# ② 打开一本资料：阅读页自己读 query，再从 JSON 端点取正文
打开地址：/study-notes/reader?material=<16 hex>&page=42
取正文：  GET /study-notes/material/<16 hex>       → { ok, material, pages:[{index,text,chars,images:[{url,ok,ext}]}], pageCount, unit, scanned, textAvailable }
单页：    GET /study-notes/material/<16 hex>?page=7
```

```http
# ③ note 页与编辑
GET    /study-notes/note/<id>               → HTML（服务端渲染，已转义，CSP 禁脚本）
GET    /study-notes/note/<id>?format=json   → { ok, note }
PUT    /study-notes/note/<id>  {title?,body?,tags?} → { ok, note }（写 events.actor='user'）
DELETE /study-notes/note/<id>
GET    /study-notes/note?query=&tag=&limit=  → { ok, notes:[...], tags:[{tag,notes}] }
```

`study_source_open` 返回的 `url` 就是第 ② 条那个地址，`dataUrl` 是 JSON 端点；
`study_note_open` 返回的 `url` 是第 ③ 条那个地址。**工具与页面用同一套地址，不各造一套。**

### 7.5 图片：资源编号复用摄取的产出，不复制、不另造路径

图的"资源编号"就是摄取层已经写好的相对路径：`<materialId>/fig-001.jpg`。
`src/assets.js` 新增 `figureRef()` / `figureUrl()` / `resolveFigure()` 三个纯函数，
note 的 `images` 列存的是编号（不是文件路径），note 页里再拼成 `/study-notes/assets/<编号>`。

**编号全书唯一**，由 `materializeFigures()`（`src/ingest/index.js`）统一分配，PDF/PPTX/EPUB 共用这一处出口：
一个跨页递增的计数器把每张图重编成 `fig-001…fig-0NN`（第一张仍是 `fig-001`，URL 形状不变），
所以一个编号永远只对应书中一张图（修前多页的图会撞到同一个文件名上、互相覆盖，见 §7.9 的更正）。

- 安全：`resolveFigure()` **直接复用** t1 的 `resolveAssetFile()`，所以前缀、解码、NUL、`..`、
  realpath 软链、扩展名白名单这些围栏**只有一份**（t1 的穿越用例一条没改，全部还在跑）；
- Content-Type：按扩展名白名单映射（`.jpg/.jpeg/.png/.webp/.gif/.svg`），并带
  `x-content-type-options: nosniff` 与 `default-src 'none'; sandbox` 的 CSP；
- **真图实测**（`test/routes.test.js`）：夹具 PDF 经 `ingestMaterial()` 解析出图 → 请求走
  `createAssetHandler` → **HTTP 200**、`content-type: image/png`（Flate 位图重编码）与
  `image/jpeg`（DCT 直出）各验一次、返回字节与磁盘文件**逐字节相等**、PNG/JPEG magic 正确；
- **真教材实测**（这条也是可复跑的：`test/routes.test.js` 最后一项，本机没有
  `ChinaTextbook/` 就 skip 并写明原因）：人教五•四学制数学八年级下册抽出的一张图
  （`358e89f492aa3378/fig-002.jpg`，142706 字节）经真实 HTTP 服务器取回 →
  `200 image/jpeg`，magic `ff d8`；测试里断言返回字节与磁盘文件逐字节相等。

### 7.6 `study_pipeline_run`：先报一句，再接着跑

一次调用做完三件事，**没有确认闸门、没有 dryRun 开关**：

```
摄取（ingestMaterial，缓存命中就不重解析）
  → 按页切 note（默认每张约 1200 字；空页不单独成 note；扫描版直接报错说"没有文字可切"）
  → 连图谱（顺序边 origin=model；标签组 ≤8 张才连，42 张同标签全连是 861 条噪声边，不连）
```

**估算行**在写第一张 note **之前**产生，同时进 Host 日志（`ctx.logger.info`）和返回值第一行：

```
预计 42 张 note（60561 字，每张约 1200 字，约 43057 token 量级）；本轮切分不调模型，实际花费 0 元。
```

花费为什么写 0 元：本轮的 note 正文是**书自己的文字**，切分是确定性的，不调模型；
估算行里的 token 量级是"以后若用模型重写/出题时的输入规模"，不冒充账单。单价不编。

**真教材实测**（人教五•四学制数学八年级下册，8 MB、126 页）：

| 读数 | 值 |
|---|---|
| 估算行 | 预计 **42 张** note（60561 字，每张约 1200 字，约 43057 token 量级）；本轮 0 元 |
| 新建 | 42 张（`origin='pipeline'`，`form='summary'`，正文是原文） |
| 连图谱 | 41 条顺序边；3 个标签组（`数学`/`八年级`/`下册`）各 42 张 → **按规则不连**（>8） |
| 首张 note | `数学八年级下册 · P.1–6`，正文 1717 字 |
| 带图的 note | 31 张（图编号指向摄取已写好的文件） |
| 冷跑（含解析） | **743 ms** |
| 再跑一次 | 新建 **0** 张、跳过 42 张、**26 ms**（缓存命中）——同一本书不会重复建 note |

扫描版不会被当成"切出 0 张"混过去：`test/tools.test.js` 断言 pipeline 对扫描夹具抛
「扫描版…没有文字可切」且库里零 note。

### 7.7 十三个工具在**宿主真实注册表**里各调了一次

`node --test` 用的是**照着宿主契约写的桩**（`register` 收定义、`schemas()` 只投
`name/description/parameters`）。为了不停在"形状对了"这一步，另有一个脚本直接挂宿主的真注册表：

```bash
ELECTRON_RUN_AS_NODE=1 "/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness" \
  plugins/study-notes/scripts/verify-tools.mjs
```

它做的事：`createRequire` 从 `app.asar/dsh/package.json` 取 `@deepseek-ai/cordis` 与
`@deepseek-ai/dsh-tools` → 起真 `Context` + 真 `ToolRuntime`（`mode: 'native'`）→
`registerTools()` 注册 10 个工具 → `ctx.tools.schemas()` 读模型可见 schema →
`ctx.tools.execute({name, callId, arguments, signal})` 逐个真跑（参数校验、输出 schema 校验、
`output.render`、守卫、post-execute、结果物化全走真管线）。

t3 当时的实测（2026-11-08，宿主运行时 Node **24.21.0**；**那时是六个工具、8 次调用**）：

```
tools visible to the model: study_note_create, study_note_find, study_note_open,
                            study_quiz_start, study_source_open, study_pipeline_run
calls: 8（1 次是故意的失效选区调用，0 次意外失败）
registry schemas: 6
```

8 次调用：`create`（成功，建出 note + 1 张图 + 排进推送）→ `create`（**故意**用已失效的
选区编号，输出 `Error: 选区已失效，请重新框选`）→ `find` → `open` → `quiz_start` →
`source_open`（按关键词，命中 1 本）→ `source_open`（按编号 + 翻页）→ `pipeline_run`。
记录（含每次的入参、`isError`、模型可见 `content`、结构化 `value`）写在
`scripts/tool-call-record.json`，是这条命令的产物、不是手写的。

**t30 之后的同一脚本**：按 `TOOL_NAMES` 断言逐个工具非零调用（t28 改的数量断言），并补上了 t22/t29 的四个工具
（`review_record` 写的是脚本自己的**内存库**，进程结束即丢）——读数为 **10 个 schema / 13 次调用**
（1 次预期失败=故意用失效选区，0 次意外），产物里 `toolCounts` 十项全非零。

### 7.9 图编号跨页重复：2026-11-08 已修复（t10），保留为回归说明

> **更正（2026-11-08，t10 已修）**：下面这一段是 t3 当时实测到的真实缺陷与读数，**保留作记录，不再代表现状**。
> 现状：图编号**全书唯一**，由 `materializeFigures()`（`src/ingest/index.js`）统一分配，PDF/PPTX/EPUB 共用这一处出口。
> 复测（同一本真教材，`force` 重解析）：126 页、81 张图（74 张可出文件）、**74 个不同编号 / 磁盘 74 个文件**
> （编号 `fig-001`…`fig-081`，未抽出的图也占号）、`auditFigures().collision: false`——修前是 74 张图只有 5 个文件。
> 回归信号不变：`collision` 一旦变 `true` 就说明编号退化了（措辞统一取 `src/figure-warning.js` 的 `FIGURE_REGRESSION_SENTENCE()`，t32），属 blocker，不是可以忽略的提示。


**这是 t3 实测撞出来的真问题，不是推测**：`src/ingest/pdf/content.js` 的 `assemble()`（`fig-NNN` 在那里生成） 的图编号是在**每页内部**
从 `fig-001` 重新开始编的：

```js
label: `fig-${String(images.length + 1).padStart(3, '0')}`   // images 是这一页的数组
```

而 `src/ingest/index.js` 的 `materializeFigures()` 把 `${label}.${ext}` 写进**一本一个**目录。于是不同页的同名图
互相覆盖。真教材实测（人教五•四学制数学八年级下册）：

| 读数 | 值 |
|---|---|
| 有可出图的页 | 49 页 |
| 抽出的图 | **74 张** |
| 不同的编号 | **5 个**（`fig-001` … `fig-005`） |
| 磁盘上的文件 | **5 个** |

后果：图**能**通过只读路由取回（HTTP 200、Content-Type 正确、字节真实），但它**不一定是你那一页的图**。
这条直接影响第一里程碑的"图能显示"——显示错了比不显示更糟。

**为什么 t3 不自己修**：文件命名的上游是解析层（谁产出编号、谁决定文件名）。按分工，t3 改的是
落盘与对外接口，不该越界改 `src/ingest/*`。t3 做的是**让这件事不再静默**：

- `src/figures.js` 的 `auditFigures()` 数「抽出的图」与「不同编号」；
- `/study-notes/material/<id>` 的响应里多一个 `figures: {found, extracted, distinctLabels, collision, detail}`；
- `study_pipeline_run` 的返回里同样有 `figures`，发生覆盖时在文字里直说一句
  「74 张图只有 5 个不同文件…可能不是那一页的图」；
- `test/pipeline.test.js` 有一条专门造出"每页 fig-001"的形状断言 `collision: true`。

**落地的事实（一句话）**：图编号**全书唯一**，由 `materializeFigures()`（`src/ingest/index.js`）
用一个跨页递增的计数器重编 `label`（`fig-001` 起，未抽出的图也占号），**文件名仍是 `${label}.${ext}`**；
所以 `notes.images` 与资源 URL 的格式 `<materialId>/<file>` 没有变，消费方零改动即正确。
回归信号：`auditFigures().collision` 应当恒为 `false`，真教材那本实测已从 `true` 变 `false`
（见本节开头的更正）。

### 7.10 skills/ 是文本契约，学习模式是它的开关（t63）

`skills/` 下现有 **14 个 .md**（截至 2026-12-04）：骨架（讲解 / 出题 / 拆分 / 图谱 / 笔记 / 创新题 / 精讲）+ 三份学科口径（物理 / 数学 / 通用）+ 对照表 README，另有历史版本留档（`quiz.v1`–`v3`、`split.v1`）。逐行用途见 §1 的目录树。

**它们现在是"接上了"的**：阅读器顶部有一条「本会话：学习模式 [开/关] · 学科 [物理/数学/通用]」。
- 开关按 **会话 id** 存（`<数据目录>/study-mode.json`），关掉时注入为空——普通编程会话零影响；
- 开启时 DSH 自动把一条学习指引交给当前会话。讲解、出题、拆分时，模型按任务调用 `study_skill_text`，拿到对应篇正文及已采纳的个人规则。日常提问无需点名 skill。给出题目和课件后说「按这道题给我讲这份课件」，会单独读取可编辑的 `skills/sprint.v1.md`，沿用讲解篇的个人规则。先讲题目涉及的内容，也教相关计算和完整推理。给了时间预算时，用它选择本轮推进到哪里；已有笔记的粒度仍按知识点决定。
- 目录和单篇分别使用 `SKILL_INDEX_MAX_CHARS` 和 `SKILL_MAX_CHARS` 控制长度。
- **技能读到哪一篇、内容有没有变，现在有提示**：`src/skill-change-notice.js` 的 `createSkillContext()` 记录本会话读过的 skill 与它们的 sha，`createSkillChangeObserver()` 在文件变化后把提示挂到对话回复下方（`index.js:23` 装配）。这样「改了 skill 到底有没有生效」不用靠猜。
- **不新建宿主 preset、不改宿主配置**：宿主的 `agentPresets` 只能在建会话时选，中途换要重开会话，
  插件在组装上下文时读取当前会话开关，中途切换后，下一次组装就使用新状态。

**还没做的**（别把这里读成"已完成"）：
- `skills` 表里**没有任何一行**指向这些文件；skill 的导入/导出、以及设计稿 §8 的三道闸门
  （攒 ≥3 条 → 弹卡看改前改后 → 用户点才生效）**都还没有代码**。四篇的"判据不许模型自改"目前只是文本约定。

### 7.8 一处口径更正（来自队长 2026-11-08 的文档核对）

早先的说法「`ingestMaterial()` 只解析不落盘」**是错的**。实际代码会写
`cache/<id>.json` 与 `assets/<id>/fig-00N.*`（`src/ingest/index.js` 里 `materializeFigures` 与
`writeCache`）。正确说法：**摄取会写缓存与图片目录；它不负责推进 `materials` 表状态**，
那一步由路由层调 `markMaterialParsed()`。t3 按这个口径实现：
`src/material-api.js` 与 `src/pipeline.js` 在解析后调 `markMaterialParsed()`，
note 落盘与摄取的 `cache/`、`assets/` 是**同一棵树下的两个区**（库 + 缓存/图），互不覆盖。

## 8. 测试命令与实测记录

只用 Node 内置 test runner（`node:test` + `node:assert/strict`），**不装任何东西、不走 pnpm**。

```bash
# 从仓库根跑（推荐，写进 CI/交接单用这条）
node --test "plugins/study-notes/test/**/*.test.js"

# 或者进插件目录跑（`package.json` 的 `scripts.test` 就是 `node --test`）
cd plugins/study-notes && node --test

# 只跑某个文件
node --test plugins/study-notes/test/db.test.js
```

**实测记录**（2026-11-08 **11:34:57 GMT**，`node v26.7.0`；宿主运行时为 Node 24.21.0）。
**一个数字只由一条命令产出**，两条命令的分工写在数字后面：

| 数字 | 由哪条命令产出 | 本轮读数 |
|---|---|---|
| 测试项数 | `cd plugins/study-notes && node --test "test/**/*.test.js"` | **285 项全过，0 失败 0 跳过**（t35 实测） |
| **裸跑**（不带 glob，队长要的那条） | `cd plugins/study-notes && node --test` | 同样 **285 项全过，0 失败 0 跳过**（2026-11-08 12:34 GMT；并发方的 coupling/figure-wording-guard 等也一并算进去了） |
| 仓库根复跑 | `node --test "plugins/study-notes/test/**/*.test.js"` | 同样 **217 项全过**（同一批文件，只是 cwd 不同） |
| `.js` / `.mjs` 文件数 | `find . -name '*.js' -not -path './node_modules/*' \| wc -l`（`.mjs` 同理） | **86 个 `.js` + 16 个 `.mjs`** |
| 目录内文件总数 | `find . -type f -not -path './node_modules/*' \| wc -l` | **215 个**（含 `evidence*` 截图与夹具） |
| 语法检查 | 对上面 `find` 出来的每个 `.js`/`.mjs` 逐个 `node --check` | 全部通过（0 失败） |

逐文件项数（同一轮 `node --test` 的分项，按文件名排序）：
assets 6 / coupling 12 / db 9 / figure-cards 5 / figure-wording-guard 5 / fsrs-tools 6 / fsrs 9 /
gloss 6 / graph-views 11 / host 6 / ingest-archive 8 / ingest-metadata 9 / ingest-pdf 13 /
ingest-real 3 / ingest-text-fidelity 4 / ingest-thirdparty 2 / jpeg-decode 4 / manifest 7 /
material-order-tool 6 / note-create-range 10 / notes 15 / order 10 / panel 14 / pipeline 9 /
routes 7 / search 10 / segments 9 / selections 11 / tools 12 / ui-contract 18 / usage 29 = **285**。

- t2 原有 58 项；t10 在 ingest-pdf 追加 3 条回归断言；t3 新增 51 项；t4 新增 32 项；
  t7 新增 33 项；t8 新增 12 项；t16 新增 1 项（ui-contract 的「已送进必须真送进」）；
  t20 新增 1 项（`READER_PATH` 主客一致）+ 1 项（`event.source` 归属，见 §12.10）；此后 ingest 侧（t14/t17/t18）又加了
  jpeg-decode 4 / ingest-text-fidelity 4 / ingest-real +1；**t22 新增 16 项**
  （order 10 + material-order-tool 6，阅读顺序，见 §15）；
  **这是 2026-11-08 11:49 GMT 的时点读数**，之后再改测试请同步这张表与 §0。
- 其中 **ingest-real 那 3 项是真教材**（本机有 `ChinaTextbook/` 才跑，没有就 `skip` 并写明原因），
  **ingest-thirdparty 那 2 项是第三方软件产的文件**（python-pptx 的 deck、Gutenberg 的 EPUB），
  两个文件都提交在 `test/fixtures/` 里，所以离线也能复跑；
- 夹具构造器放在 `test-support/`、**不放在 `test/`**：Node 会把 `test/` 下所有 `.js` 当测试文件载入，
  放里面会让项数虚增（t2 时"58 项"会虚增成 61，实测过），数字就不干净了；
- `scripts/verify-tools.mjs` **不进 `node --test`**：它需要宿主 app bundle 里的 `@deepseek-ai/*`，
  在只有 Node 的机器上跑不起来。它是一次显式的验算，不是每个提交都要跑的门；
- **`node --test plugins/study-notes/test/`（传目录）在 Node 26 上会报 `MODULE_NOT_FOUND`**：
  新版把位置参数当 glob/文件，不再当目录递归。旧写法别用。
- **10 个工具**（§4.13 的六个 + t22/t29 的四个）在宿主真实注册表里各调一次以上（`scripts/verify-tools.mjs`）→
  **10 个 schema 可见、13 次调用、0 次意外失败**（§7.7）。数量断言按 `TOOL_NAMES` 而不是写死的数字
  （t28），四个后加的工具由 t30 补齐（`review_record` 写内存库，不留脏事件）；
- 其中 **ingest-real 那 2 项是真教材**（本机有 `ChinaTextbook/` 才跑，没有就 `skip` 并写明原因），
  **ingest-thirdparty 那 2 项是第三方软件产的文件**（python-pptx 的 deck、Gutenberg 的 EPUB），
  两个文件都提交在 `test/fixtures/` 里，所以离线也能复跑；
- 夹具构造器放在 `test-support/`、**不放在 `test/`**：Node 会把 `test/` 下所有 `.js` 当测试文件载入，
  放里面会让项数虚增（t2 时"58 项"会虚增成 61，实测过），数字就不干净了；
- `scripts/verify-tools.mjs` **不进 `node --test`**：它需要宿主 app bundle 里的 `@deepseek-ai/*`，
  在只有 Node 的机器上跑不起来。它是一次显式的验算，不是每个提交都要跑的门；
- **`node --test plugins/study-notes/test/`（传目录）在 Node 26 上会报 `MODULE_NOT_FOUND`**：
  新版把位置参数当 glob/文件，不再当目录递归。旧写法别用。

## 9. 怎么装

**正式安装**（会改你正在用的 profile，t4 没在 `desktop` 上做）：

```bash
# 用宿主自带的安装口，不要手改 profile 的 package.json / cordis.patch.yml
# plugin_manager: action=install_bundle, target=<此目录的绝对路径>
```

插件目录是 `plugins/study-notes/`，绝对路径落在工作区里，安装器会把整个目录链进 profile。
装完要重新确认的三件事：`list_plugins` 里出现 `study-notes` 行、页面右侧栏的 "+" 里出现"学习笔记"、
点开后阅读页真的能显示。

**t4 实际用的隔离安装**（可复跑、可一键拆掉，命令在 §12.6）：新建 `~/.dsh/profiles/sn-iso`，
把本目录链进它的 `node_modules`，用宿主自己的运行时启动。**`~/.dsh/profiles/desktop` 一行没动**，
验证完连 profile 目录一起删掉了。

## 10. 未验证项（别当已知用）

1. ~~**没安装过**，标签页/iframe/芯片没在页面上看过~~ —— **t4 已关**（§12）：装进一个**隔离 profile**
   （`~/.dsh/profiles/sn-iso`，用完已删），右侧栏三个标签页、iframe 正文、两枚芯片都真看到并截了图。
   `~/.dsh/profiles/desktop` 至今**没有被装过**，也没有被改过。
2. **`ctx.effect(callback, label)` 的第二个参数**是按 `dsh-better-sidebar` 的用法写的，没在本插件里实测。
3. ~~**外壳的 CSP 是否允许同源 iframe** 没验证~~ —— **t4 已关**：隔离 profile 里 iframe 正常加载并渲染
   126 页正文（§12 截图 01）。
4. ~~**草稿写入与作用域**~~ —— **已由 t16 更正并实测**：client 侧取会话作用域是
   `ctx.sessions.scope(id)`（`agents` 在客户端不存在，t4 那版向它要作用域，导致
   `conversation.input.for(actx)` 从未被调用、失败只进 `console.error`），写草稿后**读回校验**，
   真会话里实测通过（读数见 §12.9；对照实现 `dsh-better-sidebar/src/client/conversation-draft.ts`）。
5. ~~**`conversation.input.dock` 的注册形状没实测**~~ —— **t4 已关**：芯片真出现在输入框正上方
   （§12 截图 04/06/07），两套文案都出过。
6. **`conversation.input.attachments` 被二次注册时是报错还是顶掉**：没实测。两种都不要，
   所以只在 §5.4.2 写成"不能"。
7. **`single: true` 的去重语义**：同一个标签类型第二次打开会聚焦已有标签、**新 URL 不会应用**。
   所以"一本书一个标签页"（对着不同书开不同阅读页）需要给 `createTab` 按 URL 生成 id，
   这是下一个里程碑的活，现在只有固定一页。
8. **模型侧还开不了这个标签页**：`sidebar_open` 只认 file/folder/url，而 url 那条被宿主拒开
   应用自身 origin（§5.5.2）。要"一句话打开第 2 周的资料"，得给标签类型加 `urlTarget`
   且按 URL 生成 id，或者让模型走一个插件自己的工具。
9. **点"发送"时芯片不会自动消失**（仍成立）：宿主没有把发送动作开给插件。
   现在只有 ×／Esc／点别处会清。这是 t4 唯一一处"用户说要、我们没做到"的交互。
10. **摄取层只在 macOS 上跑过**：Windows 一次都没跑。§6.9 列了 7 条结构层面的保证和 6 条
    真实风险（MAX_PATH、软链/junction、杀毒与文件锁…），**都不等于"在 Windows 上验证过"**。
11. **没在宿主进程里跑过摄取**：`node --test` 用的是本机 `node v26.7.0`；宿主里是
    Electron 44.7.0 的 Node 24.21.0。摄取层只用 `zlib`/`crypto`/`fs`/`path`，能力面在 24 上都有，
    但"在宿主里调用 `ingestMaterial()`"这件事没发生。
12. ~~**`materials` 表的接线没做**~~（**已被 t3 更正**）：`/study-notes/material/<id>` 与
    `study_pipeline_run` 解析完都会调 `markMaterialParsed()`，把 `status/page_count/avg_chars_per_page`
    推进到 `parsed` / `scanned`；`test/routes.test.js` 有断言。阅读页本身还没读这条 JSON（见 16）。
13. **中文 PPTX / EPUB 没拿到第三方的**：中文那两份是 `test-support/` 手写的夹具（结构合法、
    但出自我们自己的手）；真跑过的是 python-pptx 的英文 deck 和 Gutenberg 的英文 EPUB。
14. **PDF 的 `[?]` 没有回退手段**：CID 字体缺 `/ToUnicode` 时那些字形（真书里 80~1156 个/本）
    现在是 `[?]`。技术上可以解析内嵌 TrueType 的 `cmap` 反查字形号→Unicode，没做。
15. **没做 OCR、没做公式识别、没做版面重排**（§6.10 的 1/2/5/6）——这三件都会花钱或很大，
    不该顺手做。
16. **CMYK 图的"看得见"只在 macOS + Chrome 156 上量过**（`evidence-t14/`：74/74 可显示、
    meanLum 中位数 187.2）。Safari / Firefox / Windows 的 JPEG 与 canvas 行为没有实测；
    同一份 PNG 是标准 8 位 RGB，理论上到处一样，但"理论上"不算证据。
17. **4 分量但非 Adobe 约定**（无 APP14 的普通 CMYK JPEG）只做了合成夹具的单元测试
    （`test/jpeg-decode.test.js`），真教材里没遇到。
18. ~~**阅读页还没读正文**~~ —— **t4 已关**：阅读页读 `/study-notes/material/<id>` 并重排（§12）。留档原文：它要读
    `/study-notes/reader?material=<id>&page=n` 再从 `/study-notes/material/<id>` 取正文、
    并把选区 POST 到 `/study-notes/selection`——**这三条契约已经就绪并有测试**（§7.4），
    但页面接线是 t4 的活，t3 没碰 `web/reader.html` 与 `client.js`。
19. ~~**工具没在"真对话"里被模型调用过**~~ —— **已部分消掉**：真会话里模型自己调用过
    `study_source_open` / `study_note_create` / `study_note_open`（工具调用流水在
    `evidence-t5/session-tool-calls.json`，三条 `isError: false`；t15 的 `evidence-t15/README.md`
    也记了它那次的 `study_source_open`（会话 seq 19）与 `study_note_create`（seq 34），note 真落盘）。
    **仍挂的是 `study_pipeline_run` 与 `study_quiz_start`**：这两个还没有真会话调用记录，
    目前只有 t3 在宿主真实注册表里的自测入参。
    （更正：t21 引的 `evidence-t15/session-tool-calls.json` 不存在，那份流水在 `evidence-t5/`。）
20. **`study_note_open` / `study_source_open` 只返回地址，没有真的把侧边窗切过去**：
    切标签页要客户端半边配合（t1 已知 `sidebar_open` 拒开应用自身 origin，§10 第 8 条）。
    现在模型能拿到 URL，用户能点开，但"一句话就跳过去"还差客户端那一步。
21. **对话出题**：模型按出题 skill、当前材料和用户要求确定题型与题量。工具读取笔记及已考角度，保存时接收写好的题目。
22. **Windows 上这些东西一次都没跑**：`node --test` 217 项只在 macOS（Node 26.7.0）跑过；
    schema 迁移、`node:sqlite` 写入、路径围栏三条都只在这一个平台上验过。
23. ~~**图的编号跨页重复**~~（**2026-11-08 t10 已修**，见 §7.9 的更正）：现在编号全书唯一，由
    `materializeFigures()` 一个计数器分配、三格式共用；复测 74 张图 / 74 个文件 / `collision: false`。
    留一条回归信号：`collision` 变 `true` 即 blocker。
24. **工具与路由都没做鉴权**：`/study-notes/note/<id>` 谁都能读、能改（同源页面而已）。
    单机单用户够用，多人共用一台 Host 就是漏洞——没做，也没假装做。

## 11. 下一步最小闭环

1. ~~装进 profile，确认右侧栏真的出现"学习笔记"，阅读页真的显示~~ —— **t4 已在隔离 profile 里关掉** §10 的 1、3；
2. ~~划一段 → 输入框上方出现芯片，草稿里出现引用~~ —— **t4 关了芯片、t16 关了草稿**（§12.9）：
   真会话里点「就问这段」，输入框拿到那段正文与选区编号；
3. ~~按住 Alt 拖一个矩形 → 文字和图一起被算出段数/图数~~ —— **t4 已关**（框内 `1 段 + 1 张图`，
   host 选区里带 `fig-012.jpg`）；
4. ~~把 `web/reader.html` 的占位正文换成真书~~ —— **t4 已关**：阅读页读 `/study-notes/material/<id>`，
   重排成 60–75 字的正文，`[图]` 按页内顺序换成真图；
5. ~~解析完调 `markMaterialParsed()`~~ 已由 t3 完成（`src/material-api.js`、`src/pipeline.js`）；
6. ~~note 落库、选区 POST、芯片显示编号~~ —— **t4 已关**（§12.3/§12.4）；
7. ~~**还差的一步**：在真会话里让模型自己调一次 `study_note_create`~~ —— **t15 已关**：
   隔离 profile 的真会话里模型自己调了 `study_source_open`（seq 19）与 `study_note_create`（seq 34），
   note 真落盘、重开能看（`evidence-t15/README.md` §2/§4/§5）；草稿那半边由 t16 关掉（§12.9）。
   只剩 §10 第 19 条里的 `study_pipeline_run` / `study_quiz_start` 还没有真会话调用记录；
8. 之后才是下一里程碑：模型侧的出题与讲解 skill、`createTab` 按 URL 生成（一本书一个标签页）、
   扫描版 OCR。

## 12. 事实十二：侧边窗阅读 + 两种选区 + 两枚芯片 + 笔记编辑 + 教学模板（t4，真装上跑过）

**结论**：把插件装进一个**隔离 profile**（`~/.dsh/profiles/sn-iso`：`@deepseek-ai/dsh-base` +
`@deepseek-ai/dsh-web-app` + `dsh-better-sidebar` + 本插件，`dataDir` 指向 `/tmp/sn-iso-data`），
用**宿主自己的运行时**（`app.asar` 里的 `@deepseek-ai/dsh/lib/bin.js`，0.2.1-rc.5）启动，
再用无头 Chrome 真点了一遍：**15 步 0 失败**，截图在 `evidence/`，逐步读数在 `evidence/evidence.json`。
`~/.dsh/profiles/desktop` 全程没有被安装、没有被修改。

### 12.1 座位：t1 的判断在实机上全部成立

| 座位 | 结论 | 实测（§12.6 可复跑） |
|---|---|---|
| `ctx.betterSidebar.registerTab` → 右侧栏标签页 | **能** | 标签条出现三个："学习笔记 / 知识图谱 / 笔记与讲解" |
| 标签页正文 = 我们自己的 iframe | **能** | iframe 加载 `/study-notes/reader`，126 页正文渲染在里面 |
| 对话留在中间列 | **能** | 中间是正常 composer，侧栏正文与对话同屏（截图 01/04） |
| 芯片落 `conversation.input.dock` | **能** | 芯片出现在输入框正上方、通栏（截图 04/06/07） |
| `conversation.input.attachments` | **没用** | 单座、已被附件插件占用（t1 的结论不变） |
| 给宿主页面挂全局监听 | **能，但看不进 iframe** | 手势全部在阅读页自己的文档里；父页只收 `postMessage` |

### 12.2 阅读器：重排，不是 PDF 画布

- **版式**：行宽滑块 60–75 字（`--sn-measure` 60ch）、字距 0.00–0.08em、行高 1.5–2.2，
  写进 `localStorage['study-notes.reader.layout']`
  （实测值 `{"measure":60,"tracking":4,"leading":21}` → `60ch / 0.04em / 2.1`）。
- **翻页**：空格 / `j` 下一页、`Shift+空格` / `k` / `PgUp` 上一页、`Esc` 取消选区。
  实测：`P.12 → 空格 P.13 → j P.14 → k P.13`（`scrollTop` 落到第 13 页顶部 8906px）。
- **进度**：顶部 2px 细条（宽度 = 滚动比例）+ 页码 `P.33 / 126 · 26%`，实测进度条 `26.42%`。
- **正文重排**：PDF 给的是"一行一行"的碎片，阅读页按句合回段落（字符全部来自原文、顺序不变，
  不造字）；`[公式]` / `[?]` 保留但标成不同样式，不冒充正文。
- **图**：按页内顺序把 `[图]` 占位符换成 `<figure><img src="/study-notes/assets/...">`，
  图注是 `书名 · P.n`，下面一行是「这张图在讲什么」。

### 12.3 两种手势 + 两枚芯片（t4 的核心验收）

| 手势/通道 | 实测读数 |
|---|---|
| 划选一段 | 就近浮出操作条：按钮 `["就问这段","只复制"]`、计数 `1 段`、条在视口内（`inViewport: true`） |
| 点「就问这段」 | POST 选区 → 编号 `s-da0424cfaa52`；芯片 `选中：数学八年级下册 · P.12 · 1 段 ×`；状态行「已送进输入框 · 选区编号 …」 |
| 同上，阅读页是否被打断 | **没有**：`scrollTop 7950 → 7950`，iframe URL 不变（早期版本会在接受选区时重载 iframe，已修） |
| Alt + 拖矩形 | 框可见且 `pinned=true`，框内 `1 段 + 1 张图`；**框留在原地**直到 Esc／点别处／送出 |
| 拖框送出 | 框与浮条消失（"送出即结束"），芯片 `选中：数学八年级下册 · P.12 · 1 段 + 1 张图 ×`；宿主选区里带图 `358e89f492aa3378/fig-012.jpg` |
| Esc 取消 | 框在（`display:block`、`pinned=true`）→ 按 Esc → `display:none`、浮条关、芯片空、宿主 `/study-notes/selection` 变 `null`（`evidence/15-esc-dismisses-frame.png`；这条是 `05` 之后补测的一次，独立于 15 步跑批） |
| 图谱选 2 张 | 芯片 `选中：2 张笔记 ×`；宿主 `/study-notes/graph-selection` 里 count=2 |
| 两路互不影响 | 阅读器选区仍在（`/study-notes/selection` 的 page=12），图谱选区在另一条 store；`DELETE` 任一不会清掉另一条 |
| 切面板 | 切到图谱/笔记 → 图谱芯片在、阅读器芯片收起；切回阅读器 → 阅读器芯片原样回来（数据保留） |

**做不到的一条**：宿主没把"发送"动作开给插件，所以**点发送不会自动清芯片**；现在只有
×／Esc／点别处会清。这是 t4 唯一一处"用户要了、没做到"的交互（§10 第 9 条）。

### 12.4 note 编辑 / 版本 / 回退 / 题库过期

- **编辑保存**：改正文 → 保存 → 「已保存 · 第 2 版 · 谁改的：user · 改了什么：body」；
  改动记录逐版列出（`第 2 版 你 修改 body` / `第 1 版 模型 创建 title、body、tags`）。
- **回退模型原稿**：「已回退到模型原稿（第 1 版的内容，记为第 3 版）」——历史**追加**，
  被回退掉的那次编辑仍在列表里（这是"回退"和"当作没改过"的区别）。
- **题库过期**：改 note 后，基于第 1 版的那轮题变成「与当前正文不一致」并在列表里保留；
  在对话里让模型再出一轮 → 新一轮标「基于第 2 版」，旧题不删。判据是
  `note.rev > set.note_rev`，不是谁记得去改标记。（t70 起侧边栏不再有「重新出题」按钮。）
- **schema v4**：`note_revisions`（每版全文）、`quiz_sets`（哪一版出的题）、`notes.rev`、
  `notes.model_rev`。v3 库**原地升级**（有一条测试专门造 v3 再打开，行数不变、`rev` 默认 1）。

### 12.5 资料图与三个教学模板

- **图卡**是 GenUI `image` 节点：`{type:'image', src:'/study-notes/assets/…', alt:'资料图',
  caption:'数学八年级下册 · P.12'}`，下面一行「这张图在讲什么：<同页原句>」。
  `glossSource` 明确记录这句话来自 `page-text`；封面页只有拼音/装饰字符时直接说
  「这一页没有抽到可读的中文说明」，不硬凑一句。
- **三个教学模板已删除**（2026-11-08 用户拍板，2026-11-09 复核代码零命中）：
  「概念导入」与笔记内容重复、「推导演示」改成直接让模型画图、「检查理解」由 FSRS 复习接管。
  反向断言见 `test/ui-contract.test.js`（三个词必须 0 命中）。
- 面板自带一个 **GenUI 子集渲染器**（`client.js` 里的 `SpecNode`），只实现模板会发出的节点；
  这样插件保持零依赖（不引 `@changfenhuang/dsh-genui`），而**文档格式就是 GenUI 的**：
  同一份 spec 明天可以由模型原样发进对话里渲染。

### 12.6 怎么复现这轮证据 / 怎么拆干净

```bash
# ① 造一个隔离 profile（只写 ~/.dsh/profiles/sn-iso，不碰 desktop）
mkdir -p ~/.dsh/profiles/sn-iso/node_modules
cat > ~/.dsh/profiles/sn-iso/package.json <<'JSON'
{ "name": "dsh-profile-sn-iso", "private": true,
  "dsh": { "profile": { "bundles": ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-web-app",
                                    "dsh-better-sidebar", "study-notes"] } } }
JSON
cat > ~/.dsh/profiles/sn-iso/cordis.patch.yml <<'YML'
- id: study-notes
  config: { dataDir: /tmp/sn-iso-data }
YML
ln -s "$PWD/plugins/study-notes" ~/.dsh/profiles/sn-iso/node_modules/study-notes
ln -s ~/.dsh/profiles/desktop/node_modules/dsh-better-sidebar ~/.dsh/profiles/sn-iso/node_modules/dsh-better-sidebar

# ② 播一本真教材（126 页 / 74 张图 / 3 张 note，其中 1 张带一轮题）
node plugins/study-notes/scripts/seed-demo.mjs --data /tmp/sn-iso-data

# ③ 用宿主自己的运行时启动（⚠️ 系统 PATH 里的 dsh 是 0.2.0-rc.2，装不了 better-sidebar）
ELECTRON_RUN_AS_NODE=1 "/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness" \
  "/Applications/DeepSeek Harness.app/Contents/Resources/app.asar/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js" \
  --profile sn-iso --port 5963 --no-open
# 日志里那行 `dsh web: http://127.0.0.1:5963/?token=…` 就是要打开的地址

# ④ 跑批：每步一个断言 + 一张截图，读数写进 evidence/evidence.json
node plugins/study-notes/scripts/evidence.mjs \
  --url "http://127.0.0.1:5963/?token=…" --material <materialId> --page 12

# ⑤ 拆：profile、数据目录、Chrome 临时 profile 全部删掉
rm -rf ~/.dsh/profiles/sn-iso /tmp/sn-iso-data
pkill -f sn-cdp-profile
```

本轮产物（提交在 `plugins/study-notes/evidence/`）：`01`–`14` 共 14 张截图 +
`evidence.json`（15 步、0 失败），外加 `15-esc-dismisses-frame.png`（Esc 分支的单独一测）。
截图对应的断言写在 `scripts/evidence.mjs` 里，不是看图说话。

### 12.7 真没做的事（别当已知）

1. **点发送不清芯片**：宿主没有发送钩子（§10 第 9 条）。
2. ~~**草稿是否真的写进了输入框**~~ —— **t16 已关**（§12.9）：写后读回校验通过，
   失败时阅读页说「没能写进输入框」而不是「已送进」。
3. **面板渲染器是子集**：只画模板会用的节点（text/list/keyvalue/callout/image/code/plot/
   radio/submit/divider/badge/stat/card/row/col/grid/steps/table/quiz）。别的 `dsh-ui` 节点
   会显示一行"面板还没实现"，不假装支持。
4. **gloss 是引用，不是理解**：它是同一页文字里的一句（关键词优先），不是模型写的解读；
   页面没有中文正文时它明确说没有。
5. **模板里的题是确定性生成**：Q1 出自原文、Q2 问页码、Q3 问标签；**不是模型出的题**
   （模型出题走 quiz/skill 那条路）。三项都是"能对回去核对"的题，不是理解题。
6. **题目在对话中给出**：一张笔记可以对应多道题，按需保存到原有题库。
7. **选区存在内存**：重启宿主后选区编号按设计失效（工具会报「选区已失效，请重新框选」）。
8. **没有鉴权**：`/study-notes/*` 同源可读可改；单机单用户够用，多人共用一台 Host 就是漏洞。
9. **阅读页的"页"是解析出的页**：PDF 的页序按文档页树，不按印刷页码；扫描版只有图没有字。
10. **PDF 文字的乱码噪声**：字体缺 `ToUnicode` 时正文里会带 `!"#$%&'()*` 这类字符
    （真教材实测有），阅读页原样显示——这是摄取层的已知限制（§10 第 14 条），不是阅读页的排版问题。

### 12.8 测试读数（2026-11-08）

- `cd plugins/study-notes && node --test "test/**/*.test.js"` → **144 项全过，0 失败 0 跳过**；
- t2/t3 的 109 项**一项没删**；对既有断言的改动只有两处，都是契约长大：
  `test/host.test.js` 的期望路由表 +5 条（graph-selection / quiz / template / graph），
  `test/panel.test.js` 与 note 的 `revision` 投影多了 `changed` 字段（面板要显示"改了什么"）；
- 109 → 144 = **+35**，其中 **t4 新增 32 项**：`panel.test.js` 14（版本/回退/v3→v4 升级/
  题库过期/模板 spec/图卡/两路选区/graph）、`ui-contract.test.js` 7（阅读页与 client.js 的静态契约）、
  `gloss.test.js` 6（图注必摘自同页原文、拼音与装饰字符不算说明）、`figure-cards.test.js` 5
  （图卡匹配页码、上游重名告警）；另外 **t10 在 `ingest-pdf.test.js` 追加 3 条**图编号回归断言
  （10 → 13），两者合计 +35；
- 逐文件项数：manifest 7 / host 5 / db 9 / assets 6 / ingest-pdf 13 / ingest-archive 8 /
  ingest-metadata 9 / ingest-real 2 / ingest-thirdparty 2 / notes 15 / selections 9 / tools 11 /
  pipeline 9 / routes 7 / panel 14 / ui-contract 7 / gloss 6 / figure-cards 5；
- 61 个 `.js` + 2 个 `.mjs` 全部 `node --check` 通过。

### 12.10 两个阅读窗同时打开时，一次点击只能写一份草稿（t20）

侧栏可以**分栏**，两个窗各开一个「学习笔记」标签页时，页面上就有两个 reader iframe。
t4 那版的 `onMessage` 挂在 `window` 上、不看来消息的是哪个 iframe，于是**每个标签页都会处理每一条选区消息**：
一次点击写两份草稿，`draft-result` 还可能回到另一个窗（t6 的 F 发现）。

**修法（取 t6 给的②，并顺手把「回执给谁」做对）**：

1. `ReaderTab` 的监听先认来源：`if (event.source !== frameRef.current?.contentWindow) return`
   （按 `frameRef` 定位，不写行号）；
2. 草稿回执**回给提问的那个窗**：`event.source?.postMessage({ type: 'draft-result', … })`，
   不再从全局单帧里挑一个；
3. `store.registerFrame` 从「单个 poster」改成 **按标签页 id 存的 `Map`**，`postToFrame` 广播——
   `clear`（芯片 ×）本来就该通知所有开着的阅读窗，每帧自己判断有没有选区可清。

**实机证据**（`scripts/evidence-two-frames.mjs`，4 步 0 失败；隔离 profile，分栏两个阅读窗，
同一个空会话；`evidence/30-two-reader-frames.png` 可看到两个 P.12 窗与输入框里的两段引用）：

| 读数 | 值 |
|---|---|
| 阅读 iframe 数 | **2**（宽 377 / 378 px，两个「学习笔记」标签页） |
| 第 0 窗点一次「就问这段」 | `appended = 1`（不是 2）；状态 `已送进输入框 · 选区编号 s-97c6f47c6d70 · 1 段` |
| 第 1 窗点一次「就问这段」 | `appended = 1`；状态 `已送进输入框 · 选区编号 s-5ea7a30e6d77 · 1 段` |
| 两窗状态 | 各自保留自己的编号（`s-97c6…` vs `s-5ea7…`），没有被对方覆盖 |
| 输入框 | 两段「关于这段资料（数学八年级下册 · P.12）」+ 两个不同编号，共 **2** 份而不是 4 份 |

`ui-contract.test.js` 另加一条静态契约钉住这件事：`event.source !== frameRef.current?.contentWindow`
与 `event.source?.postMessage(` 必须在，且帧注册是 `frames: new Map()`（源码定位，不写行号）。

### 12.9 F2 修复：说「已送进输入框」必须真的送进去了（t16）

t5 端到端实测 F2：在有会话 id 的会话里点「就问这段」，阅读页状态栏说「已送进输入框 · 选区编号 s-…」，
但中间列输入框是空的。**这是谎报，比不工作更糟**——用户看到「已送进」就不会再点第二次。

**根因（不是"宿主没开口子"）**：t4 那版写草稿的代码向 `ctx.get('agents')` 要会话作用域，
而客户端根本没有 `agents` 服务（客户端里对应的是 `sessions`），于是
`conversation.input.for(actx)` 从未被调用，`appendToComposer()` 静默返回 false 只打了一行
`console.error`，阅读页却无条件打印"已送进"。对照 `dsh-better-sidebar` 的可用写法：
`src/client/conversation-draft.ts:172` 取 `ctx.sessions.scope(sessionId)`，`:182` 取
`conversation.input.for(actx)` 后 `input.setDraft(next)`——这条口子是开的。

**修法（三处，都是"让提示由事实推导"）**：

1. `client.js` 的 `writeDraft(ctx, sessionId, text)`：用 `ctx.sessions.scope(id)` +
   `conversation.input.for(actx)` 写入，然后**读回草稿**（`input.state.getSnapshot().draft`）
   校验这段真的在里面；返回 `{ ok, reason, detail }` 而不是 `true/false`。
   失败原因分得清：`no-session`（落地页）/ `no-sessions-service` / `no-conversation-service` /
   `no-session-scope` / `no-input` / `write-not-landed` / `threw`。
2. 阅读标签页把结果 postMessage 回 iframe（`type: 'draft-result'`）；**阅读页不再自己宣布成功**，
   先显示「选区已登记 · 编号 s-… · 正在写进输入框…」，收到 `ok: true` 才显示
   「已送进输入框 · 选区编号 …」；`ok: false` 或 3 秒无回音则显示
   「没能写进输入框（原因）；已复制选区原文，粘贴到输入框即可」（剪贴板不可用时提示点「只复制」）。
3. 顺手修掉同一类问题：`reader.html` 的 `post()` 原来没带 `selectionId`，草稿里只有引文没有编号；
   现在带上，模型拿到的是「选区编号 s-…（建 note 时传这个编号，不要复述正文）」。
   图谱 / 笔记面板的「写进输入框」也走同一个 `writeDraft`，失败时不再说"已写进"。

**实测证据**（`scripts/evidence-draft.mjs`，4 步 0 失败；隔离 profile，真教材；用的是页面里
新建的**空会话**——只建会话、不发消息，不产生模型调用）：

| 步骤 | 读数 |
|---|---|
| 真会话 | `sessionId = session-4781088c-…`，composer 存在 |
| 阅读页 | `/study-notes/reader?material=…&page=12&session=…`，`P.12 / 126` |
| 点「就问这段」 | 状态栏 `已送进输入框 · 选区编号 s-24c92380717c · 1 段`；**输入框 innerText 里确有这段正文**，且 `/选区编号：(s-[0-9a-f]+)/` 的**同一个 id**（`statusShowsSameId: true`）；`evidence/28-draft-write-verified.png` |
| 写入失败 | 先把标签页的回执拦掉（模拟宿主无法写草稿），状态栏停在「正在写进输入框…」，再投递 `ok:false` → 变成「没能写进输入框（测试用：宿主拒绝写入）；请点「只复制」再粘贴」，`claimsSuccess: false`；`evidence/29-draft-failure-is-truthful.png` |

**仍然成立的老限制**：点"发送"时芯片不会自动消失（宿主没把发送动作开给插件，§10 第 9 条）——
但这条与"选区有没有送进输入框"是两件事，前者没做，后者现在是真的。

### 12.11 多段引用

在阅读器中每划选一次并点「加入选段」，聊天区就增加一枚选段标签。点单枚标签上的 × 可以移除该段。点「写入输入框」会把各段的原文、资料名和页码追加到现有草稿。可以继续编辑问题，准备好后按聊天区的发送按钮。需要保存笔记时，在对话中明确告诉 Agent。

草稿写入确认成功后清空选段。写入失败时保留选段，可重试。多段按选择顺序累积，超过 8 段时显示数量提示。

2026-11-08 的体验反馈「整节/整页加入感觉怪怪的」保留为历史记录。需要多段内容时可以依次划选。

### 12.12 t53：删除与归档入口（`client.js` 的 NotesTab）

用户 2026-11-08：「没有删除/归档入口这个真得做」。

数据层只有硬删（`deleteNote()` → `DELETE FROM notes`），没有 `archived_at` 这样的列，也没有归档路由。
所以界面用**保留标签** `已归档` 实现可恢复的归档（走既有的 `PUT /study-notes/note/<id>` 改 tags），两步删：

| 动作 | 位置 | 语义 |
|---|---|---|
| 「归档」/「恢复」 | 列表每行 | 给 note 加/去掉 `已归档` 标签；持久、可逆、重启仍在 |
| 「删除」 | 列表每行（未归档的） | **二次确认**，文案写明「会先移进归档（可从归档恢复）」；确认 = 打上归档标签 |
| 「彻底删除」 | 列表每行（已归档的） | 二次确认，文案写明「不可恢复」；确认 = `DELETE`，真的删掉 |
| 归档筛选 | 搜索框下方下拉 | 「不含归档（默认）」「全部（含归档）」「只有归档」 |

`filterArchived(notes, mode)` 是纯函数（`#segments` 块外、NotesTab 内），默认把归档项筛掉。

### 12.14 没有独立题目页面（t70）

用户 2026-11-08 15:45：「**砍掉独立题目页面**」——题目在对话里出、对话里答、对话里评分，侧边栏只管阅读与划选。

- **作答界面不存在**：`web/` 里只有 `reader.html`（从来没有过题目页文件，git 历史可查）；侧边栏三个标签是 学习笔记 / 笔记与讲解 / 知识图谱，没有答题标签。`/study-notes/quiz` 是**纯 JSON 路由**，返回的是数据，不是页面。
- **侧边栏也不再「出题」**：笔记详情里原来的「重新出题」按钮删掉了（那是侧边栏里的出题入口，与「题目只在对话里出」冲突）。
- **保留单题读取**：`GET /study-notes/quiz?question=<id>` 仍然返回 `{id, title, angle, angleLabel, prompt, answer, href, sourceNote}`——note 里的「相关题目」要靠它看到内容（`test/questions.test.js` 有守卫）。
- **相关题目只读、可展开**：笔记详情的「展开相关题目（N 组）」列出每轮题的题干与**完整**参考答案（不再是 80 字截断），展开前后都不显示任何统计数字（做过几次 / 对错几次都不在这里）。

### 12.13 人工检索框：图谱与笔记列表同一个筛（t35）

用户 2026-11-08：「模型操控图谱是未来才做的事，现在不能只靠『跟模型说一句』来检索。」
设计稿 §4.1.2.1 已定：一个真输入框，匹配标题 / 正文关键词 / tag / 页码，输入即筛，筛不到要说清。

**一套逻辑，两处使用。** `client.js` 里有一个标记块 `// #search:begin … // #search:end`：

| 函数 | 做什么 |
|---|---|
| `parseSearchQuery(text)` | `tag:热力学 P.44 勾股` → 三个词，全部命中才算（`\s` 分词；裸数字当页码，兼容 `44` / `P.44` / `第44页`） |
| `matchesRecord(record, query)` | 标题、正文、tag 都是**大小写不敏感子串**；页码精确比（含 `pageEnd`）。不做词干、不做同义、不做模糊 |
| `matchesSource(origin, source)` | `user` → `origin === 'user'`；`model` → `model`/`pipeline`；`all` → 全要（含 `tag` 来源的边，它既不是模型断言也不是你的修改，只在「全部」出现） |
| `filterRecords(records, text, source)` | 返回 `{ rows, total, shown, filtered, describe }` —— `describe` 就是零结果行要引用的「当前筛选」 |
| `describeFilter(text, source)` | 「tag:热力学 · 只看我改的」 |

`SearchRow` 组件在**图谱页顶部**与**笔记列表顶部**各渲染一次，读的是同一个 store 状态
（`state.search = { text, source }`），所以两个页面不会各写一套。图谱侧另需正文与来源：
`noteRecord()` 把列表接口返回的 note 拍成统一记录，图谱用 `state.notesIndex`（同一份缓存）补齐
body/origin，再交给同一个 `filterRecords()`——**没有新增任何路由参数**。

**界面**：输入框 `type="search"`、`autoComplete="off"`、无 datalist / 无 combobox（不做联想）；
旁边三个来源按钮（`全部` / `只看我改的` / `只看模型加的`）、条数、`清空`。
零结果时两行都说清：`0 条（当前筛选：tag:绝对不存在的标签zzz）—— 没有笔记符合，换个词或点「清空」回到全部`。

**实测**（`scripts/evidence-search.mjs`，7 步 0 失败；隔离 profile、真教材、3 张播种 note）：

| 步骤 | 读数 |
|---|---|
| 图谱有真输入框 | `type=search`，placeholder `检索：标题 / 正文 / tag:热力学 / P.44`，三个来源按钮齐全，`datalist` 0 个 |
| 打字即筛 | 输入「等腰」→ 3 个 note 节点变 1；标题行「1 条（当前筛选：等腰）」；清空回 3 |
| 正文关键词 | 「每个小方格」（只出现在正文、不在任何标签里）→ 1 条，证明图谱确实拿到了 body |
| 页码 | `P.10` → 1 条 |
| tag | `tag:第22页` → 1 条 |
| 标题 | 「两条平行线」→ 1 条 |
| 零结果 + 一键清空 | 「0 条（当前筛选：tag:绝对不存在的标签zzz）」+ `清空` 可见；点清空回到 3 条、输入框空 |
| 来源筛选 | 只看模型加的 → 3；只看我改的 → 0（播种 note 都是模型稿）；全部 → 3 |
| 笔记列表同一套 | 同一个 placeholder 出现，输入乱词 → 0 行，清空 → 3 行 |

截图 `evidence/37-search-graph-empty.png` … `41-search-note-list.png`，读数 `evidence/evidence-search.json`。
单测 `test/search.test.js`（10 项，从 `#search` 块取源码跑）：四种匹配各一条、组合条件、空结果、来源筛选、
不做联想；另在 ui-contract 之外独立存在，避免和图谱/列表 UI 混在一起。

**边界**：匹配是子串、不分词（中文没有空格，「勾股」命中「勾股定理」）；页码只认 1–4 位数字；
`tag:` 前缀区分大小写不敏感；没有「最近使用」「自动补全」「拼写纠错」——按用户原话刻意不做。
图谱的结构节点（书/章/节）在筛选时保留：它们描述这本书的骨架，不是对 note 的断言；被筛掉的只是 note 与 note 之间的边。

## 13. 事实十三：本会话花了多少 token（t7，读宿主计量口子）

用户要的是**实数**：界面上能看到当前会话花了多少 token，不许拿估算冒充实数。

### 13.1 宿主到底开了几个口子（先查，不猜）

宿主里跟 token 有关的官方口子有**两个**，它们量的是不同的东西，混了就全错：

| 口子 | 是什么 | 依据 |
|---|---|---|
| `ctx.sessionProjections` 的 **`tokenUsage`** 投影 | 本会话**累计花了多少**（模型每次调用自己报的 `usage` 折出来的 durable 状态） | `@deepseek-ai/dsh-token-meter/lib/index.js:393-421`，`key: "tokenUsage"`、`stateVersion: 2`；由该包在构造时 `ctx.sessionProjections.register(...)`（`:694`） |
| `ctx.tokenMeter.measure(session)` | **下一轮请求会带多少**（上下文压力），压缩后会掉下来，不是花费 | 同文件 `:722-761`，`totalTokens = baseline.tokens + surfaceDeltaTokens`（`:761`） |

`tokenUsage` 的桶形状（同文件 `:320-331`，四个桶互不重叠）：

```
totals: { uncachedInputTokens, outputTokens, cacheReadTokens, cacheWriteTokens }
last:   { turn, step, buckets } | null
```

**这两个服务在本 profile 里确实挂着**：`cordis_inspect_query` 的 host `Config.listConfigs`
按名字查 `@deepseek-ai/dsh-token-meter` 返回一行 `id: include:token-meter`（patchId `token-meter`）。
不是"文档里的假设"，是这台机器上正在跑的配置。

### 13.2 为什么不能自己把事件加起来（这条是实测出来的，不是推的）

`tokenUsage` 是**重放折叠**，不是日志求和。规则在 `lib/index.js:401-421`，实测结论：

| 情形 | 宿主的折叠 | 手写求和 |
|---|---|---|
| 同一 turn/step 再来一次、样本不同 | **替换**（`addReplacing`，`:333-338`） | 会多加 |
| 同一 turn/step 再来一次、样本相同 | 幂等（`bucketsEqual`，`:412`） | 会多加 |
| `llm/retry-started` 之后重试再结算 | **累加**（真的跑了一次，真的花了钱） | 一致 |
| 不同 step | 累加 | 一致 |

`scripts/verify-usage.mjs` 在真宿主上把四行都跑了一遍并写进 `scripts/usage-probe-record.json`
（见 §13.4）。所以：**主口径用投影，日志求和只作降级，并且明确标出来源**。

### 13.3 插件这一侧怎么拿、怎么显示

```
阅读页（iframe）顶部状态行 #usage
   └─ 每 5 秒 GET /study-notes/usage?session=<id>（页面隐藏时不发）
        └─ Host：ctx.agents.get(id).session → summarizeUsage + 投影 + tokenMeter
```

- **会话 id 从哪来**：阅读标签页的 `props.scope.sessionId`，拼进 iframe 地址
  （`client.js`，`params.set('session', sessionId)`）。换会话 → 地址变 → 页面重载 → 数归属正确；
  刷新页面同理，id 仍在 URL 里。没有会话 id 的落地页明确显示「拿不到」。
- **显示什么**：`12.3k token · 7 次调用`，鼠标悬停给出完整口径（四个桶怎么加、
  哪几步是回答步/工具步、下一轮上下文压力多少）。数字来自宿主；本插件**没有**任何
  `字符数 ÷ 4` 之类的估算（`test/ui-contract.test.js` 有一条断言钉住这一点）。
- **拿不到时**：状态行原文打印 `token：拿不到`，`title` 说明是哪一层缺（没有会话 id /
  会话不在本进程 / 没有 tokenMeter / 投影没注册）。**不打印 0**。

`/study-notes/usage` 的状态码是给 UI 判断用的：`200` 真数、`400` 没带会话 id、
`404` 会话不在这个宿主进程里。`tokenMeter` 挂掉**不算错误状态**——`spent` 照样是真的，
只有 `pressure.available: false` 说明压力那一半缺。

### 13.4 真宿主实测（`scripts/verify-usage.mjs`）

```bash
ELECTRON_RUN_AS_NODE=1 \
  "/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness" \
  plugins/study-notes/scripts/verify-usage.mjs
```

它挂的是**真的** `@deepseek-ai/dsh-session-projection` + `@deepseek-ai/dsh-token-meter` +
`@deepseek-ai/dsh-session`（Node 24.21.0，app.asar 里那一份），造一段真的
turn/step/assistant 序列，然后：

```
A host projection buckets          {"uncachedInputTokens":3100,"outputTokens":510,"cacheReadTokens":0,"cacheWriteTokens":0}
A host tokenUsage total            3610
A plugin report source             projection
A plugin report total              3610        ← 与宿主的数逐位相同
A naive event sum (over-counts)    5910        ← 手写求和会多报 2300
A tokenMeter pressure              2424 (baseline usage)
B host total (retry billed twice)  1100        ← 真重试两次都算钱
B naive sum                        1100
OK: spend and pressure both read from the Host; a re-settled step counts once, a real retry counts twice.
```

读数落在 `scripts/usage-probe-record.json`（生成物，不是手写）。这条脚本的意义是：
**"数据来自宿主"不是一句声明，而是同一段日志上两个数字并排给你看。**

### 13.5 按动作分

`byKind` = `answer`（只出文字）/ `tool`（只发工具调用）/ `mixed`（边调边答），
分组用的是**同一批 provider `usage`**，只做归属不做重算。
因为分组走的是日志、累计数走的是投影，两者在"同一步被重新结算"时会不一致——
那时 `spent.splitReconciles === false`，界面**不显示**分组，只写一行
「按动作分：未给出（分组与累计数对不上，通常是重试步）」。宁可少给一个视图，也不给一个对不上的数。

### 13.6 测试读数（2026-11-08）

- `cd plugins/study-notes && node --test "test/**/*.test.js"` → **177 项全过，0 失败 0 跳过**
  （t4 结束时 144；t7 新增 **33** 项：`test/usage.test.js` 29（其中 8 条专测投影路径）、
  `test/ui-contract.test.js` +3（两条用量契约 + 内联脚本可编译）、
  `test/host.test.js` +1（用量路由是否真的接到 `ctx.get(...)` 三个口子）；
- 对既有断言的改动**只有一处**，是契约长大：`test/host.test.js` 的期望路由表 +1 条
  `['exact', '/study-notes/usage']`，原有 9 条一条没动；
- `test/ui-contract.test.js` +3 条：阅读页必须打印「拿不到」、必须标「上下文压力，不是花费」、
  且**不许出现 `length / 3|4` 这类估算**；`client.js` 必须把 `session` 拼进 iframe 地址。

### 13.7 这一轮真没做的事（别当已知）

1. **没在真对话里看过这个状态行**：数是从宿主真服务读的（§13.4），但"装进 profile、
   打开侧边栏、真的看到一个数"没有重跑一遍证据链（t4 那套 `scripts/evidence.mjs` 没重跑）。
2. **`byKind` 在真实会话里没有对照样本**：单元测试里的分类是构造的；真会话里
   工具步/混合步的比例没统计过。
3. **多会话并发没测**：界面按 URL 里的会话 id 取值，逻辑上不会串；但没有两个标签页
   同时开不同会话实测过。
4. **`tokenMeter.measure()` 是 O(surface)**，5 秒一次的轮询在超长会话里可能有感；
   没做过大会话的耗时测量（真会话里 measure 的耗时未知）。

## 14. t8：图谱视图（章节图为默认）+ 标签分组 + 内容关系

**结论**：右侧栏「知识图谱」打开**默认就是章节图**：按「书 → 章 → 节」画，note 挂在所属节下，
**空节画成虚线圈并写「没有 note」**，工具栏直说「4 章 · 10 节 · 2 节空着」。另有标签分组
（学科 / 周 / 标签三种维度）与内容关系（按连线来源分色）。布局坐标由 Host 算好再发给浏览器，
**同一张图两次打开坐标完全一致**（实测 23 个节点，`equal: true`），没有力导向、没有随机顺序。
芯片上的数字就是 `memberNodeIds.length`，点开后高亮的也是同一个数组（4 组逐组核对全等）。
在隔离 profile 里真装上跑了 8 步、0 失败，截图在 `evidence/20`–`27`。

**学科配色（2026-11-16，`29e19f7`→`2f5b933`→`402f5b1`→`78146e7` 四步收敛）**：
同一顶级 tag（`凝聚态`、`粒子物理`）共用一个色相，子分组只按层数微调（色相 +7°/层、亮度 ±5%）。
色相取自 **Okabe–Ito 色盲友好色卡**前 8 个（前 8 个学科），超过后按黄金角 137.508° 续生成，不设固定色表；
排序播种，所以同一批数据刷新不变色。**学科色只用于区域填充/虚线/卡片底色与边框，文字永远用主题墨色**——
第一版把区域名也染成学科色，黄学科出现「黄字黄底」看不清（`78146e7` 修正）。

### 14.1 章节从哪来：从正文里认出「书 → 章 → 节」

不建第二张「章节表」——章节结构本来就在正文里（`第二十四章 / 勾股定理 / 24.1 勾股定理`），
解析缓存里已经有这段文字。`src/outline.js` 只做三件事，每条都有测试：

| 规则 | 为什么必须 | 真教材读数（126 页） |
|---|---|---|
| **目录页要跳过** | 目录把每个标题都列一遍，当成正文章节会把章放到错误页、还会在书前造出节 | `tocPages = [5, 6]`：判据是「一页里 ≥2 个章标题 + 它们各自跟着页码」或含「目录」 |
| **节必须属于本章** | 正文里的 `0.5`、`2.2` 这类小数会被误认成节；只接受 `本章号码.x` | 二十四章 → 只认 `24.x`；误判的 `2.2@12`、`0.5@12` 全部消失 |
| **页范围唯一** | note 靠 `source.page` 落节；范围重叠就会同时挂两处 | 4 章 10 节，页区间无重叠（每页匹配 0 或 1 章，有断言） |

真教材解析结果：`第二十四章 8–26（24.1@9–17 / 24.2@18–26）`、`第二十五章 27–56`、
`第二十六章 57–96`、`第二十七章 97–126`。章节标题认不出来（比如 EPUB 没有「第X章」）时，
note 落到 **「未分章」** 桶里并在图上写明原因，不是悄悄不画。

### 14.2 三个视图与「芯片计数 = 聚焦集合」

| 视图 | 节点 | 分组（芯片） | 芯片计数含义 |
|---|---|---|---|
| **章节图**（默认） | 书 / 章 / 节 / note | 每个**章**一组（书根与「章外」note 归「整本」组） | 该章下的节点数（章 + 节 + note） |
| 标签分组 | 分组头 + note | 每个**学科 / 周 / 标签**一个组 | 该组节点数（头 + note） |
| 内容关系 | note | 每个**连通分量**一组（孤立 note 自成一组） | 该组 note 数 |

设计稿 §4.1.1 第 3 条「每个节点只属于一个分组，芯片计数恒等于点开后聚焦出的集合」是靠**构造**保证的：
分组在 `src/graph-views.js` 里就是 `memberNodeIds`，芯片显示 `count = memberNodeIds.length`，
点击时客户端直接高亮 `group.memberNodeIds`——**同一个数组，没有第二套过滤逻辑**。
`test/graph-views.test.js` 逐个视图、逐个组核对三件事：`count === memberNodeIds.length`、
`focusNodes(group.id)` 与 `memberNodeIds` 全等、所有组合起来是节点集合的一个**划分**（不重不漏）。
浏览器里另有一条：逐组点击后数「未被淡化的节点数」，4 组全等（`evidence/22`，读数见 §14.6）。

### 14.3 确定性布局与并列比较

- 「全部」使用完整笔记集。资料、学科和搜索范围内的直接命中也全部载入，边只能连到本次图上的节点。搜索及学科仍按原规则显示一跳邻居，并报告超出邻居展开范围的数量。
- Host 的 `src/graph-layout.js` 仍提供分区视图坐标。知识图谱在浏览器使用 `web/relation-graph-layout.js`：前置关系从上向下，先学的内容在上，后续内容在下。标签子树保留各自区域。
- `a6e7c2a` 收紧卡片间距：全图层距 200 → 118、同层净距 32 → 24、区域内边距 24 → 16（模型像素，沿用卡片的 8px 内边距单位）。
- 选学科后，能在近档并排容纳的同级分支保持左右排列、前置层级对齐，方便比较自由电子与束缚电子；较宽的集合继续使用既有折行排列。
- 「全部」和单学科都按 tag 层级分区。同一 tag 内，关系约束相同的笔记都按标题自然排序（第 2 节排在第 10 节前）。
- 所有连线都参与相邻排序，优先把有关系的卡片及区域挨着摆；只有前置关系改变上下层级。排序是确定性启发式，不保证每条边都最短；区域归属和范围外邻居的独立位置仍需保留。
- `29415aa` 修复同组卡片被全局第 0 层拉开的情况：没有前置约束的卡片靠近最具体的标签分支已有起点摆放，不增加前置边，也不改变真实前置层号。当前图谱结构中的双分格、分子各两张卡片均在同一行，区域高分别由 873 / 637 收紧到 165（模型像素）。
- `663cb33` 统一二维摆放规则：前置方向优先；层级区间不交错的分区可上下紧接，按连接端点对齐；区间交错的分区保持并排和共同层级；一般关联只影响邻近顺序；独立分区按画布比例成块排列。候选排法在满足这些约束后再比较长宽比例，不按学科名写特殊分支。
- 同区多卡片按卡片尺寸、标题留白和画布比例选择列数，少量卡片保持并排。无前置约束的卡片可利用组内锚点附近的空位；同区存在更高层卡片时仍为折行保留空间。跨分区有外部前置边的子树不能独自改动层级原点，以免破坏连线方向。缩放只改变显示细节，不触发布局重排。
- 旧版17节点结构（480px模型宽、画布比例1.05）：近自由电子由一行6张改为2列3行，衍射分区放在能带下方；全图2728×1126→1320×1355，布拉格到Bloch的连线长度约1684→205（模型像素）。`test/relation-graph-layout.test.js` 分别覆盖折行、上下紧接、层级交错、独立分区，以及既有并列对齐和区域包围要求。
- 每个相连的布局块保留原有横向顺序和前置层号，缩短有余量的纵向间隔。父区轮廓随卡片和子区收拢，并预留标题空间。镜像兜底保留卡片间距。父区标题在远景沿用预留位置，放大后移到左上内边距。
- 图谱顶部的“刷新”重新取数据。应用磁盘上的布局代码走「开发热重载」。
- 验证：`test/relation-graph-layout.test.js` 覆盖并列对齐、关联靠近、倒序输入稳定、前置方向、区域包围及密集折行。早期合成6节点/4边对照证明并列对齐；此前以实际17节点结构重放并核对桌面39%视图，衍射已在能带下方。近自由电子128%下的2列3行及66%上下分区同屏已在隔离实际组件验证；桌面近档点击受原生窗口控制限制，未再次核对。

#### 开发热重载

在 `plugins/study-notes` 目录运行，参数填**准备更新的 DSH profile 目录**。下面的路径以已设置 `DSH_HOME` 并存在隔离 profile 为例。

```sh
node scripts/sync-dev.mjs "$DSH_HOME/profiles/sn-dev"
node scripts/sync-dev.mjs "$DSH_HOME/profiles/sn-dev" --host
```

- 默认同步 `client.js` 和本插件前端资源。资源按内容生成路径，复制完后再替换浏览器入口，由 DSH 热重载。相同内容不会重新写入口。旧版本留在安装副本 `web/` 下的隐藏目录 `.revisions`，供已经打开的页面取用。关闭该 profile 后可清理。
- 后台有代码变更时加 `--host`，等学习笔记工具空闲时再用。脚本请求 DSH 重新加载 profile，只更新 profile patch 文件顶部的一行注释，其余内容原样保留。`hostReloadRequested` 表示已发起，实际加载结果以宿主状态为准。一次同时修改前后端接口时，验证两个入口均已加载。
- 这是对**已复制安装**的开发同步。包清单、依赖、插件声明或宿主依赖变化走正常安装。同步不带上 skills 或数据库文件。前端组件被换下时，临时选区、未提交草稿和界面筛选可能重置。

### 14.4 交互：图是入口，不是陈列

- **点 note 行尾「打开」→ 直接进「笔记与讲解」那张 note 的编辑器**（实测打开后的标题与节点标题一致）。
- 章节 / 小节 / 书节点**点击即聚焦**（其余节点淡化），出现面包屑「全部 › 章 › 第二十五章」与
  「聚焦：5 个节点（2 张 note）」+「返回全部」。
- note 行首的小方框是**选择**（不是打开）：勾选后走图谱选区（`选中：N 张笔记` 芯片），可「写进输入框」。
- 空节：空心虚线圈 + 副标题「没有 note」；工具栏与提示行都写了「空节画成虚线圈」。
- 现为**两种视图**（分区图 / 知识图谱），用顶部两个按钮切换；分区图内另有一行维度切换（知识点 / 资料 / 章节 / 顺序）。

### 14.5 与阅读器的分界（两套选区）

图谱写自己的 store 与路由（`src/graph-selection.js` → `/study-notes/graph-selection`），
阅读器那套是 `src/selections.js` → `/study-notes/selection`。浏览器实测（`evidence/27`）：
先划选一段（芯片 `选中：数学八年级下册 · P.12 · 1 段`），再到图谱勾一张 note
（芯片 `选中：1 张笔记`）；**点图谱芯片的 ×** → 图谱选区清空，而宿主 `/study-notes/selection`
仍是 P.12；切回阅读器标签页，阅读器芯片原样回来。两套数据互不覆盖、清除互不影响。

### 14.6 怎么复现这轮图谱证据

```bash
# ① 隔离 profile（同 §12.6；dataDir 指向 /tmp/sn-iso-data）
# ② 播一本真教材，并把 note 撒到多章多节，留两节空的
node plugins/study-notes/scripts/seed-demo.mjs --data /tmp/sn-iso-data --pages 10,22,30,50,60,80,100,110
#    实测产出的章节图读数：4 章 · 10 节 · 8 节有 note · 2 节空（26.3 课题学习 / 27.3 一元二次方程与实际问题）
# ③ 用宿主自己的运行时启动（§12.6 第 ③ 步）
# ④ 跑图谱证据：8 步、每步一个断言 + 一张截图
node plugins/study-notes/scripts/evidence-graph.mjs   --url "http://127.0.0.1:5963/?token=…" --material 358e89f492aa3378
```

本轮读数（`evidence/evidence-graph.json`，8 步 0 失败）：

| 步骤 | 读数 |
|---|---|
| 默认视图 | `views=[{章节图,on:true},{标签分组},{内容关系}]`；节点 `book1 / chapter4 / section10 / note8` |
| 空节可见 | `emptyCount=2`、标签 `26.3 课题学习`、`27.3 一元二次方程与实际问题`、`dashed=true` |
| 芯片=聚焦 | 4 组：`5/5/5`、`6/6/6`（显示数/高亮节点数/面包屑节点数），`allMatch=true` |
| 点节点开 note | `noteId=n-…e206b0`，打开的编辑器标题 `等腰直角三角形有上述性质，（P.10）`，`editorVisible=true` |
| 位置确定 | 23 个节点，两次打开 `equal=true` |
| 标签视图 | 维度 `学科 / 周 / 标签`；切换后 `第 45 周（2026）· 9` |
| 关系视图 | 35 条线、两种来源色 `#2f6bff`（模型）/`#b07d16`（标签）、图例三条 |
| 两套选区 | 两枚芯片共存（P.12 / 1 张笔记）→ 清图谱后 Host 仍是 P.12 → 切回阅读器芯片回来 |

### 14.7 边界与没做的（别当已知）

1. **大纲只认中文教材的两种写法**：`第X章` 与 `X.Y`。EPUB／英文书没有这种标题时，note 落到
   「未分章」桶；本任务没做通用目录解析（PDF 书签、EPUB nav）。
2. **「周」是按 note 创建时间算的 ISO 周**，不是课程周次；课程周要等有「第几周」资料元数据。
3. **关系视图的分组 = 连通分量**，不是「模型发现的簇」——模型连线怎么分组还没有产品定义。
4. **标签维度按主标签**（第一个标签 / 学科 / 周），一张 note 多标签时其余标签不参与分组
   （设计稿要求「每个节点只属于一个分组」，多标签归多组会破坏芯片计数恒等）。
5. **书的「整本」芯片只在有「章外 / 未分章」note 时出现**：没有这类 note 时它只会聚焦一个书根节点，
   点它等于全图变淡，所以不显示（数据里这一组仍然存在，测试照样核它）。
6. **大图没压测**：一次把全部节点画进 SVG；note 上百张时的性能没测，也没做虚拟化或折叠。
7. **不做**路径 / 自然 / 语义三种视图（设计稿明确不做），也没做拖拽重排、手工连边。

### 14.8 测试读数（2026-11-08）

- `cd plugins/study-notes && node --test "test/**/*.test.js"` → **194 项全过**（时点读数）：
  t8 新增 12 项（`graph-views.test.js` 11 + `ui-contract.test.js` 1），t7 结束时 177，加上同期
  t10 的 5 项（`jpeg-decode.test.js` 4 + `ingest-real.test.js` 1）正好 194；既有断言只有
  `graphPayload` 的返回**新增字段**，旧字段与旧断言一条没改；
- 新增/改动对既有断言的唯一影响：`graphPayload(db)` 多返回 `defaultView` 与 `views`，
  旧的 `nodes/edges` 原样保留（t4 的断言一条没改）；
- 真教材那条大纲测试会打印 `real outline: 4 chapters, 10 sections, toc pages 5,6`，
  机器上没有 `ChinaTextbook/` 时 skip 并写明原因。

## 15. 事实十五：阅读顺序——靠标签，不靠解析文档结构（t22）

**结论**：资料的先后由一个**显式的、可空的顺序位**决定；能从这个文件名/路径白捡到就捡
（`week3` / `Lecture 5` / `第3讲` / `2024-10-07`），捡不到就**留空**，排到末尾并标「未定位」。
资料内部的 note 顺序是 **页 → 段落起始位置**，两个数都是框选时已经记进 `notes` 的锚点，
**不重新解析任何结构**。模型有一个工具（`study_material_order`）专门改这个顺序。

这是用户 2026-11-08 的定案：**顺序靠标签，不靠解析文档结构**。三层里第 1、2 层在本任务落地，
第 3 层（学科/主题 tag 分组）是另一张表的事，不在这里。

### 15.1 数据：`materials` 加五个列（schema v5）

| 列 | 存什么 | 为什么 |
|---|---|---|
| `order_key` | REAL，可空 | 排序只用它；空 = 未定位（**不是 0**） |
| `order_label` | TEXT，可空 | 人看的写法：`week3` / `第3讲` / `2024-10-07`，可追「这个顺序是从哪来的」 |
| `order_kind` | `index`/`date`/`manual` | 两种量纲不混为一谈（见 §15.4） |
| `order_source` | `path`/`user` | 白捡的还是人定的 |
| `order_set_at` | ISO-8601 | 什么时候定的 |

**为什么是列而不是 tag**：排序键要**可空 + 数值**；tag 是自由文本（`"10"` 会排在 `"9"` 前面）、
不能为空、而且是跨 note 的共享词表——给每个位置都塞一个 tag，等于把「学科/主题」的词表污染成
位置表。空位、量纲、来源这三件事，tag 一个都表达不了。

**原地升级**：v4 → v5 只 `ALTER TABLE materials ADD COLUMN ...`（五列逐列判重，中断可重跑），
不删表、不搬数据；索引 `idx_materials_order` 在迁移**之后**建（否则 v4 库会因列不存在而升级失败）。
`test/order.test.js` 有一条造出 v4 形状的库（`materials` 无顺序列、带一行旧数据 + 一条旧 note），
升级后断言：`user_version = 5`、五列都在、**materials 的旧行与 note 都还在**、旧行第一次被读时
从路径拿到 `week7`；并断言 v5 只加了索引、没加表。

### 15.2 白捡：认得什么、拒绝什么

| 写法 | 例子 | 结果 |
|---|---|---|
| 周次 | `week3`、`Week 3`、`wk12` | `index` 3 / 12 |
| 讲次 | `Lecture 5`、`lec5`、`lesson 07` | `index` 5 / 5 / 7 |
| 中文第 N 周/讲/课/次 | `第3讲`、`第三周`、`第十二次` | `index` 3 / 3 / 12（中文数字真解析，不是猜） |
| 日期 | `2024-10-07`、`2024_10_07`、`20241007` | `date`，key = 距 1970-01-01 的天数（20003），非法日期（`2024-02-31`）拒收 |
| **不认** | `第3章`、`第3节`、`第3单元`、`chapter3`、`scan_0012`、`期末复习`、`weekend` | **留空**，不乱猜 |

- **文件名优先，其次最近的目录**：`/books/week2/lecture3/handout.pdf` 取 `lecture3`；
  `/books/week2/slides/第5讲.pdf` 取文件名的 `第5讲`。
- **不解析「第X章」**：章/节/单元是文档内部结构，用户明确否定用它排资料；将来要画章节边界
  只能用**书自带目录**做可选增强，不是这里的必需品。
- **只填一次，不重算**：material id 是**路径的摘要**（`materialId()`），改名会产生新行、旧行的
  path 不会变，所以「每次读都重算」没有收益，反而会把用户刚做的互换按各自文件名改回去
  （这条是写测试时真撞上的：互换后 `ensure` 又把两边都推回原值）。现在 `ensureMaterialOrder()`
  只在**空位**里填；一旦有值（白捡的或人定的）就归用户，只有工具能改。

### 15.3 排序键：`(资料顺序, 页, 段落起始)`

- **资料之间**：`order_key` 升序；`NULL` 一律**排末尾**，并在每个返回项上带 `order.missing = true`
  与 `order.label = '未定位'`——不会默认塞到开头或中间。
- **资料之内**：`source_page` 升序 → `source_para_start` 升序；某一级为空时排在该级最后
  （「没页码」不等于「第 0 页」）。这两列是 t3 存下的选区锚点，**不重新解析**。
- 三处出口共用同一套规则：`src/order.js` 的 `compareMaterials` / `compareNoteOrder`、
  `GET /study-notes/material`（列表已按顺序返回，每行带 `order` 与 `position`）、
  `GET /study-notes/note?order=reading`（note 的阅读顺序，可加 `materialId=` 过滤）。
  `notesInReadingOrder()` 也走 `ensureMaterialsOrder()`——阅读视图本身就是「读这份资料」。

### 15.4 一处必须说清的口径：两种量纲

`week3` 的 3 和 `2024-10-07` 的 20003 都是数字，所以排序是确定的；但把两类混在一张表里，
**所有带日期的资料都会排在所有带周次的资料后面**。这条不归一化、不悄悄改数：
`order_kind` 把量纲记录下来、工具输出里能看到，用户不满意就用工具给个显式数字。
`20241007` 这种八位数字按日期读（不是序号），因为更可能真是日期。

### 15.5 工具：`study_material_order`

| 你说 | 参数 | 它做什么 |
|---|---|---|
| 「这份资料是第三周」 | `materialId` 或 `query` + `order: "第三周"` | 写成 `user` 顺序位，**读回确认**后报「已把 X 设为第三周」 |
| 「这两份换一下」 | `materialId` + `swapWith` | 交换两行的整个顺序位（连 label/source 一起），读回确认两边 |
| 「现在是什么顺序」 | `list: true`（或不给 order/swapWith） | 只读，按顺序列出来，未定位的带「未定位」 |

- **一次只做一件事**：`order` 与 `swapWith` 同时给会被拒（「一次只做一件事」）。
- **定位不到就反问**：关键词匹配到多本 → 返回候选、**一个字节都不改**（`code: 'ambiguous'`）。
- **失败要明说**：看不懂的顺序写法抛「没看懂这个顺序位：…（可以写…）」，只改一处失败不改别的。
- **读回才算数**：`verified` 只用「写后再读数据库」的结果说话；读回与请求不一致时返回
  `verified: false` 并让用户再看一次顺序表。

### 15.6 读数（2026-11-08 11:49 GMT）

- `cd plugins/study-notes && node --test`（**裸跑，不带 glob**）→ **217 项全过，0 失败 0 跳过**，
  exit 0（11:49:20Z 起、11:49:28Z 止）；
- `node --test "test/**/*.test.js"`（带 glob）→ 同样 **217 项全过**；
- 102 个 `.js`/`.mjs` 逐个 `node --check` → 0 失败；
- t22 新增 16 项：`order.test.js` 10（四种白捡写法 + 文件名优先于目录 + 拒绝章/节/单元 +
  中文数字 + 只填空位 + 资料排序未定位末尾 + note 三级排序 + 交换连来源一起搬 + 比较器确定性 +
  v4→v5 原地升级）与 `material-order-tool.test.js` 6（list / set 读回 / 日期与纯数字 / 拒绝乱写 /
  swap 读回 / 多匹配先问 / 未知编号与混用请求）。

**一处既有断言的处置（队长要求说明）**：`test/panel.test.js` 那条「v3 库升级」断言的是
`user_version === 4` 这个**字面量**。它是 t4 留下的**过时读数**，不是缺件——升级逻辑本身没坏
（同一条测试里 `note_revisions`/`quiz_sets`/`rev` 的断言都没动，仍然在验真）。v5 把版本推到 5 后
它必然红，所以只改了这一处：改成断言 `=== SCHEMA_VERSION`（从 `src/db.js` 导入），语义从
「版本号恰好是 4」变成「升级落在本代码实现的版本上」，以后再升版不会因为一个字面量而假红。
该文件其余内容一行未动。

### 15.7 本任务没做（边界）

- **UI 还没按这个顺序排**：图/列表怎么排是 UI 那侧接的事；这边已经把顺序、`position` 与
  `未定位` 标记都放在 `GET /study-notes/material` 与 `?order=reading` 的返回里了。
- **不动摄取层**：不碰 `src/ingest/`，白捡只用已登记的 `materials.path`。
- **不重开图谱**（t8 的实现没动），**不解析章节**（见 §15.2）。
- **tag 分组（第三层）不在本任务**，也没有顺手造第二套词表。

## 16. t32：图编号文案只留一版，并由一条会真变红的守卫看着

**症状**：`pipeline-run.js` 曾经把摄取层描述成「按页重编、同名覆盖」，t12 与 t28 各修一次，第三轮审计仍说它还在（行号漂到 127）。

**查清（证据）**：全仓 grep（`src/`、`scripts/`、`test/`、`README.md`、`package.json`）只剩三处命中，且**都不在 `src/tools/pipeline-run.js` 里**：

| 位置 | 性质 | 处理 |
|---|---|---|
| `src/figures.js:68` | `figures.collision` 审计文案（回归口吻） | 越界：归摄取层 owner，等下一单统一措辞 |
| `README.md:1048` | §7.9 历史说明 | 改写成「修前多页的图会撞到同一个文件名上、互相覆盖」 |
| `README.md:1133` | 回归信号 | 改成「一旦变 true 就说明编号退化了」，并指向常量 |

**结论**：不是同一句被复制到 `pipeline-run.js` 的多份，也不是回退——t12/t28 改的是**运行时那句事实陈述**，而这三处是**另外三个文件各自的复述**；带行号的审计把别处的命中算回了工具文件（现在 `pipeline-run.js:127` 是 `if (value.figures?.collision === true) {`，文件里已无该措辞）。所以问题从「改文案」变成「没有单一出处 + 没有守卫」。

**做法**：
- `src/figure-warning.js`：`FIGURE_REGRESSION_SENTENCE(summary)` 是回归告警的唯一措辞（不含旧措辞）；`STALE_FIGURE_PATTERNS` + `REGRESSION_MARKERS` + `findStaleClaims()/findMentions()` 是检测规则（同一行出现旧措辞且没有回归标记才算「过期陈述」）。
- `src/tools/pipeline-run.js` 不再内联那句话，改为调用常量。
- `test/figure-wording-guard.test.js`（5 项）：`src/tools/**` 与 `scripts/**` 里旧措辞**一处都不许有**；其余路径（`src/` 其他、`README.md`、`test/**`）只允许「同一行是回归口吻」；`PENDING` 名单（目前只有 `src/figures.js`）一旦文件不再命中就要求删条目，否则测试失败；渲染出的告警必须逐字等于常量；检测器自身正反例各三条。
- **反向验证**：临时在 `scripts/` 放一个含旧措辞的文件 → 守卫测试变红（`stale figure-numbering phrasing is not allowed in src/tools or scripts`）；删掉后 5 项全过。

**守卫覆盖范围**：`src/**`、`scripts/**`、`test/**`、`README.md`、`package.json`；**不覆盖** `web/`、`client.js`、`evidence/`、插件目录之外的文件（`docs/` 等）。


## 正文表格中的公式与行内竖线（2026-11-13）

`9b4fe0a` 修复表格先按竖线切列、再解析行内语法导致的内容碎裂/截断。选择临时保护方案：复用现有数学、wiki、代码、普通链接和图片的行内规则记录原文区间；仅在原 table 规则切列期间保护内部竖线，随后在 inline 渲染前还原。保留 vendored table 的对齐、嵌套、终止及普通分隔符语义，没有复制 table 实现或引入依赖。使用 pinned markdown-it 的 Ruler 内部规则表取得原规则；后续升级 vendor 时须运行此回归组。

表格中的 `$\langle A|\hat H|B\rangle$`、`$|x|$`、同一行的 `$$…$$` / `\(…\)` / `\[…\]`、wiki 别名、行内代码和普通链接/图片内部的竖线不再需要额外转义。已有代码和 wiki 别名中的 `\|` 继续兼容；数学中的 `\|` 保留 TeX 范数意义。多行数学块、代码围栏、普通列分隔符和 HTML 转义沿用原行为。

同时修复自定义 math/wiki 规则在 silent 预检成功时未推进位置而抛出解析异常的问题；数学闭合符按前导反斜杠的奇偶判定，合法换行命令不会吞掉闭合符。普通链接里不生成嵌套的 wiki 锚点。

`test/render.test.js` 新增7条回归，原有断言未放宽：两列狄拉克/绝对值（每格KaTeX且无裸美元）、数学表头/对齐/引用、代码/转义、错误回退/重复渲染、wiki/图片/代码竖线、普通链接及图片/链接内公式、闭合符奇偶与链接边界。全套 `node --test` 658/658，TDZ/scope/耦合通过（86模块229边，无新增依赖）。隔离浏览器实际HTML对照：每行两格、各有KaTeX、无裸美元、Console无警告/错误；完整HTML与截图见插件 evidence-table-math 目录。

图片路径未改：`![[图.png]]` 仍生成 wiki-image，页面按来源资料解析为 `/study-notes/assets/<materialId>/<file>`。本次仅修改仓库插件，未同步安装副本、未重启DSH、未重打安装包。
