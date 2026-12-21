# 学习笔记插件 · 耦合登记表（t33）

> **耦合可以存在，但必须被登记**。
> 没登记的向上/同层依赖，`test/coupling.test.js` 直接红；**循环依赖一律红**（写理由也不行）。
>
> 本文件两段：
> - **机器段**由 `scripts/coupling-report.mjs` 从真实 import 图生成，**不许手改**（改了测试红）。
> - **人工段**只写同层依赖与向上例外，每条必须有「为什么」和「什么条件下可以删掉」。
>   不抄清单：清单在机器段，抄一遍必然过期。

## 判定口径（脚本执行，不靠自觉）

| 情况 | 要求 |
|---|---|
| 向下（高层 → 低层，含跨级） | 不用登记，机器段已列出 |
| **同层互相依赖** | 必须在本表登记（类型=同层），否则红 |
| **向上依赖**（低层 → 高层） | 必须登记为「向上例外」，写明原因与移除条件，否则红 |
| **循环依赖** | 一律禁止，写理由也不行 |
| 机器段与实际图不一致 | 红（多一条 / 少一条都算） |

模式里 `*` 只匹配一段路径（`src/tools/*.js` 不含子目录），`**` 可跨段。

### 本图覆盖范围（2026-11-13 明确）

**只覆盖宿主侧 import 图**：扫描起点是 `index.js` 与 `client.js`，只跟随可解析的**相对/包导入**（`./src/...`、`node:...`、npm 包）。

**`web/` 下的浏览器模块通常不在本图范围**（如 `web/relation-graph-layout.js`、`web/study-copy.js`、`web/render.js`、`web/pdf-excerpt.js`）。原因：它们由 `client.js` 用**绝对 URL 动态导入**（`import('/study-notes/web/…')`），运行在浏览器、依赖 DOM 与静态资源路由，塞进宿主 import 图会产生跨环境假边（例如「浏览器模块 ← 宿主模块」这类根本没有实际调用关系的边）。

例外：`web/text-search.js` 是无 DOM、无宿主依赖的共享纯函数，由 `src/material-api.js` 和浏览器共同使用；已显式纳入机器图并归 L1。`web/search-highlight.js` 仅操作 DOM，仍由下方运行时契约登记。

因此：`COUPLING.md 与当前 import 图一致` **不代表** `web/` 模块的依赖也被检查过。要改浏览器模块之间的分层约定，另立清单，不要指望本表。

学习模式在 DSH 的 `agent/pre-step` 准入后检查本会话开关。每轮首次启用或中途换组时，以本插件来源写一条按任务取篇指引。宿主工具从调用上下文取会话，读取对应篇和本机规则。没有配置该宿主服务时仍可手动取篇。插件卸载时 Cordis 一并移除提示。个人规则的作用范围只引用学习模式登记的技能组。读取依会话选中的组装配公共与本组规则；单篇合计超过上限时保留正文和个人规则，学科补充按提示另取。旧偏好沿用原编号及原有跨组行为。

学习笔记通过宿主的 `tools/execute` 把修改回执放入本次工具结果的 `additionalContexts`，由对话记录显示与回放。客户端在可选的 `conversation.chat.turnTail` 位置只展示修改回执（notice）；指引（instructions）和读取结果（snapshot）保留在执行过程的原生注入行。读取标识来自本次取篇实际拼装并返回的内容，同一回执通道按轮显示，无需再次读文件或查询当前学科。个人规则取已提交结果，文件编辑对照当前安装目录的篇目内容。此展示约定使用 DSH 公开接口，不依赖记忆插件。

**连续复习与审题**。沿用 `src/tools/index.js` 到 `src/tools/quiz-next.js` 的只读队列注入，工具注册条件、guard、可选的 `subagents` 及会话和学习模式清理。每会话只保留下一题任务和当前解答。备题员只能经 `review` 提交题面、解答、可选步骤和意图。复核通过的具体内容绑定 `questionId`。取用时刷新 `practice`，不把 `latestAttempt` 自动转给审题方。外审仅接收拟题内容、去标识意图和必要的给式摘要，`independent` 使用受限同模型会话，`codex` 使用已启用的 Codex provider，`self` 不委派。修改后重新复核，失败不降级。范围、笔记修订、到期、考法和规则变化使原题失效，发布后再次备题不覆盖当前解答。无排期写入。

**题面展示与步骤求助**。`study_quiz_next` 通过 DSH `output.presentationMeta` 仅投影本次公开的 `studyQuiz` 内容。客户端复用可选的 `uiConversation`、`conversation.chat.turnTail` 和本轮 `tool-call` 根结果，按 `callId` 渲染题面或答后解答。历史回放不查笔记库。选步骤使用现有 `writeDraft` 追加到同一会话，不发送。普通答疑仍按工具视图选用宿主 `ask_user_question` 或回编号。无新数据库字段、包依赖、跨插件调用或会话扫描。移除功能时同步移除工具挂载、子任务与订阅、提示、对话槽注册、展示文案和专项测试。

**考法证据**。沿用两个出题入口到 `src/notes.js` 的依赖。考法以当前笔记的 `events` 内 `edit/model`、`exam-evidence:` 前缀保存，仅按该命名空间更正。与个人 `answer/model` 错步分开，不更新正文、排期、评分或图谱。主对话按笔记取摘要与错步，后台同取摘要，沿用已有快照校验，写题员看不到来源路径。只有显式查询详情返回出处。无新表、宿主接口或外部记忆插件依赖。

## 机器段（脚本生成）

<!-- coupling:machine:begin（由 scripts/coupling-report.mjs 生成，请勿手改）-->

模块 92 · 依赖边 258 · 同层 113 · 向上 0 · 环 0

| from | to | 层级 | 方向 |
|---|---|---|---|
| index.js | src/assets.js | L5 装配 → L2 摄取 | down |
| index.js | src/db.js | L5 装配 → L1 数据 | down |
| index.js | src/explanation-feedback.js | L5 装配 → L1 数据 | down |
| index.js | src/figure-cards.js | L5 装配 → L3 接口与呈现 | down |
| index.js | src/gc.js | L5 装配 → L1 数据 | down |
| index.js | src/gloss.js | L5 装配 → L2 摄取 | down |
| index.js | src/graph-layout.js | L5 装配 → L3 接口与呈现 | down |
| index.js | src/graph-route.js | L5 装配 → L3 接口与呈现 | down |
| index.js | src/graph-selection.js | L5 装配 → L3 接口与呈现 | down |
| index.js | src/graph-views.js | L5 装配 → L3 接口与呈现 | down |
| index.js | src/ingest/index.js | L5 装配 → L2 摄取 | down |
| index.js | src/ingest/registry.js | L5 装配 → L2 摄取 | down |
| index.js | src/material-route.js | L5 装配 → L3 接口与呈现 | down |
| index.js | src/note-context-route.js | L5 装配 → L3 接口与呈现 | down |
| index.js | src/note-page.js | L5 装配 → L3 接口与呈现 | down |
| index.js | src/note-route.js | L5 装配 → L3 接口与呈现 | down |
| index.js | src/notes.js | L5 装配 → L1 数据 | down |
| index.js | src/outline.js | L5 装配 → L2 摄取 | down |
| index.js | src/paths.js | L5 装配 → L1 数据 | down |
| index.js | src/pipeline.js | L5 装配 → L3 接口与呈现 | down |
| index.js | src/quiz-route.js | L5 装配 → L3 接口与呈现 | down |
| index.js | src/quizzes.js | L5 装配 → L1 数据 | down |
| index.js | src/reader.js | L5 装配 → L3 接口与呈现 | down |
| index.js | src/revisions.js | L5 装配 → L1 数据 | down |
| index.js | src/selection-route.js | L5 装配 → L3 接口与呈现 | down |
| index.js | src/selections.js | L5 装配 → L1 数据 | down |
| index.js | src/sidebar-command-route.js | L5 装配 → L3 接口与呈现 | down |
| index.js | src/skill-change-notice.js | L5 装配 → L3 接口与呈现 | down |
| index.js | src/study-mode.js | L5 装配 → L2 摄取 | down |
| index.js | src/tools/index.js | L5 装配 → L4 工具 | down |
| index.js | src/usage.js | L5 装配 → L1 数据 | down |
| src/assets.js | src/figure-ref.js | L2 摄取 → L1 数据 | down |
| src/db.js | src/review-log.js | L1 数据 → L1 数据 | same |
| src/export-md.js | src/gc.js | L2 摄取 → L1 数据 | down |
| src/export-md.js | src/notes.js | L2 摄取 → L1 数据 | down |
| src/export-md.js | src/questions.js | L2 摄取 → L2 摄取 | same |
| src/figure-cards.js | src/assets.js | L3 接口与呈现 → L2 摄取 | down |
| src/figure-cards.js | src/gloss.js | L3 接口与呈现 → L2 摄取 | down |
| src/figure-cards.js | src/material-api.js | L3 接口与呈现 → L3 接口与呈现 | same |
| src/figure-cards.js | src/paths.js | L3 接口与呈现 → L1 数据 | down |
| src/figures.js | src/figure-warning.js | L2 摄取 → L2 摄取 | same |
| src/fire.js | src/fsrs.js | L2 摄取 → L1 数据 | down |
| src/fire.js | src/notes.js | L2 摄取 → L1 数据 | down |
| src/fire.js | src/review-log.js | L2 摄取 → L1 数据 | down |
| src/fsrs.js | src/vendor/fsrs/fsrs7.js | L1 数据 → L1 数据 | same |
| src/gc.js | src/paths.js | L1 数据 → L1 数据 | same |
| src/graph-edges.js | src/graph.js | L1 数据 → L1 数据 | same |
| src/graph-route.js | src/graph-edges.js | L3 接口与呈现 → L1 数据 | down |
| src/graph-route.js | src/graph-views.js | L3 接口与呈现 → L3 接口与呈现 | same |
| src/graph-route.js | src/http.js | L3 接口与呈现 → L3 接口与呈现 | same |
| src/graph-route.js | src/ingest/index.js | L3 接口与呈现 → L2 摄取 | down |
| src/graph-route.js | src/ingest/registry.js | L3 接口与呈现 → L2 摄取 | down |
| src/graph-route.js | src/notes.js | L3 接口与呈现 → L1 数据 | down |
| src/graph-route.js | src/outline.js | L3 接口与呈现 → L2 摄取 | down |
| src/graph-route.js | src/paths.js | L3 接口与呈现 → L1 数据 | down |
| src/graph-views.js | src/graph-layout.js | L3 接口与呈现 → L3 接口与呈现 | same |
| src/graph-views.js | src/notes.js | L3 接口与呈现 → L1 数据 | down |
| src/graph-views.js | src/outline.js | L3 接口与呈现 → L2 摄取 | down |
| src/ingest/epub.js | src/ingest/markup.js | L2 摄取 → L2 摄取 | same |
| src/ingest/epub.js | src/ingest/zip.js | L2 摄取 → L2 摄取 | same |
| src/ingest/index.js | src/assets.js | L2 摄取 → L2 摄取 | same |
| src/ingest/index.js | src/ingest/epub.js | L2 摄取 → L2 摄取 | same |
| src/ingest/index.js | src/ingest/markdown.js | L2 摄取 → L2 摄取 | same |
| src/ingest/index.js | src/ingest/metadata.js | L2 摄取 → L2 摄取 | same |
| src/ingest/index.js | src/ingest/pdf/index.js | L2 摄取 → L2 摄取 | same |
| src/ingest/index.js | src/ingest/placeholder-marks.js | L2 摄取 → L2 摄取 | same |
| src/ingest/index.js | src/ingest/pptx.js | L2 摄取 → L2 摄取 | same |
| src/ingest/index.js | src/ingest/registry.js | L2 摄取 → L2 摄取 | same |
| src/ingest/index.js | src/ingest/scanned.js | L2 摄取 → L2 摄取 | same |
| src/ingest/markdown.js | src/ingest/placeholder-marks.js | L2 摄取 → L2 摄取 | same |
| src/ingest/markup.js | src/ingest/placeholder-marks.js | L2 摄取 → L2 摄取 | same |
| src/ingest/pdf/content.js | src/ingest/pdf/document.js | L2 摄取 → L2 摄取 | same |
| src/ingest/pdf/content.js | src/ingest/pdf/fonts.js | L2 摄取 → L2 摄取 | same |
| src/ingest/pdf/content.js | src/ingest/pdf/images.js | L2 摄取 → L2 摄取 | same |
| src/ingest/pdf/content.js | src/ingest/pdf/lexer.js | L2 摄取 → L2 摄取 | same |
| src/ingest/pdf/content.js | src/ingest/placeholder-marks.js | L2 摄取 → L2 摄取 | same |
| src/ingest/pdf/document.js | src/ingest/pdf/lexer.js | L2 摄取 → L2 摄取 | same |
| src/ingest/pdf/fonts.js | src/ingest/encodings.js | L2 摄取 → L2 摄取 | same |
| src/ingest/pdf/fonts.js | src/ingest/pdf/document.js | L2 摄取 → L2 摄取 | same |
| src/ingest/pdf/fonts.js | src/ingest/pdf/lexer.js | L2 摄取 → L2 摄取 | same |
| src/ingest/pdf/images.js | src/ingest/jpeg/decoder.js | L2 摄取 → L2 摄取 | same |
| src/ingest/pdf/images.js | src/ingest/pdf/document.js | L2 摄取 → L2 摄取 | same |
| src/ingest/pdf/images.js | src/ingest/pdf/lexer.js | L2 摄取 → L2 摄取 | same |
| src/ingest/pdf/images.js | src/ingest/pdf/png.js | L2 摄取 → L2 摄取 | same |
| src/ingest/pdf/index.js | src/ingest/pdf/content.js | L2 摄取 → L2 摄取 | same |
| src/ingest/pdf/index.js | src/ingest/pdf/document.js | L2 摄取 → L2 摄取 | same |
| src/ingest/pdf/index.js | src/ingest/pdf/lexer.js | L2 摄取 → L2 摄取 | same |
| src/ingest/pptx.js | src/ingest/markup.js | L2 摄取 → L2 摄取 | same |
| src/ingest/pptx.js | src/ingest/zip.js | L2 摄取 → L2 摄取 | same |
| src/ingest/registry.js | src/db.js | L2 摄取 → L1 数据 | down |
| src/ingest/registry.js | src/ingest/metadata.js | L2 摄取 → L2 摄取 | same |
| src/ingest/scanned.js | src/ingest/placeholder-marks.js | L2 摄取 → L2 摄取 | same |
| src/material-api.js | src/assets.js | L3 接口与呈现 → L2 摄取 | down |
| src/material-api.js | src/figures.js | L3 接口与呈现 → L2 摄取 | down |
| src/material-api.js | src/gloss.js | L3 接口与呈现 → L2 摄取 | down |
| src/material-api.js | src/ingest/index.js | L3 接口与呈现 → L2 摄取 | down |
| src/material-api.js | src/ingest/placeholder-marks.js | L3 接口与呈现 → L2 摄取 | down |
| src/material-api.js | src/ingest/registry.js | L3 接口与呈现 → L2 摄取 | down |
| src/material-api.js | src/order.js | L3 接口与呈现 → L1 数据 | down |
| src/material-api.js | src/paths.js | L3 接口与呈现 → L1 数据 | down |
| src/material-api.js | web/text-search.js | L3 接口与呈现 → L1 数据 | down |
| src/material-route.js | src/http.js | L3 接口与呈现 → L3 接口与呈现 | same |
| src/material-route.js | src/material-api.js | L3 接口与呈现 → L3 接口与呈现 | same |
| src/material-route.js | src/order.js | L3 接口与呈现 → L1 数据 | down |
| src/material-route.js | src/paths.js | L3 接口与呈现 → L1 数据 | down |
| src/note-context-route.js | src/http.js | L3 接口与呈现 → L3 接口与呈现 | same |
| src/note-page.js | src/assets.js | L3 接口与呈现 → L2 摄取 | down |
| src/note-page.js | src/notes.js | L3 接口与呈现 → L1 数据 | down |
| src/note-route.js | src/db.js | L3 接口与呈现 → L1 数据 | down |
| src/note-route.js | src/figure-cards.js | L3 接口与呈现 → L3 接口与呈现 | same |
| src/note-route.js | src/http.js | L3 接口与呈现 → L3 接口与呈现 | same |
| src/note-route.js | src/ingest/registry.js | L3 接口与呈现 → L2 摄取 | down |
| src/note-route.js | src/note-page.js | L3 接口与呈现 → L3 接口与呈现 | same |
| src/note-route.js | src/notes.js | L3 接口与呈现 → L1 数据 | down |
| src/note-route.js | src/order.js | L3 接口与呈现 → L1 数据 | down |
| src/note-route.js | src/paths.js | L3 接口与呈现 → L1 数据 | down |
| src/note-route.js | src/questions.js | L3 接口与呈现 → L2 摄取 | down |
| src/note-route.js | src/quizzes.js | L3 接口与呈现 → L1 数据 | down |
| src/note-route.js | src/revisions.js | L3 接口与呈现 → L1 数据 | down |
| src/notes.js | src/db.js | L1 数据 → L1 数据 | same |
| src/notes.js | src/quote-locate.js | L1 数据 → L1 数据 | same |
| src/notes.js | src/revisions.js | L1 数据 → L1 数据 | same |
| src/order.js | src/db.js | L1 数据 → L1 数据 | same |
| src/order.js | src/notes.js | L1 数据 → L1 数据 | same |
| src/pipeline.js | src/assets.js | L3 接口与呈现 → L2 摄取 | down |
| src/pipeline.js | src/figures.js | L3 接口与呈现 → L2 摄取 | down |
| src/pipeline.js | src/graph.js | L3 接口与呈现 → L1 数据 | down |
| src/pipeline.js | src/ingest/index.js | L3 接口与呈现 → L2 摄取 | down |
| src/pipeline.js | src/ingest/registry.js | L3 接口与呈现 → L2 摄取 | down |
| src/pipeline.js | src/notes.js | L3 接口与呈现 → L1 数据 | down |
| src/pipeline.js | src/paths.js | L3 接口与呈现 → L1 数据 | down |
| src/quiz-route.js | src/http.js | L3 接口与呈现 → L3 接口与呈现 | same |
| src/quiz-route.js | src/notes.js | L3 接口与呈现 → L1 数据 | down |
| src/quiz-route.js | src/questions.js | L3 接口与呈现 → L2 摄取 | down |
| src/quiz-route.js | src/quizzes.js | L3 接口与呈现 → L1 数据 | down |
| src/reader.js | src/assets.js | L3 接口与呈现 → L2 摄取 | down |
| src/reader.js | src/graph-route.js | L3 接口与呈现 → L3 接口与呈现 | same |
| src/reader.js | src/graph-selection.js | L3 接口与呈现 → L3 接口与呈现 | same |
| src/reader.js | src/http.js | L3 接口与呈现 → L3 接口与呈现 | same |
| src/reader.js | src/ingest/registry.js | L3 接口与呈现 → L2 摄取 | down |
| src/reader.js | src/material-route.js | L3 接口与呈现 → L3 接口与呈现 | same |
| src/reader.js | src/note-page.js | L3 接口与呈现 → L3 接口与呈现 | same |
| src/reader.js | src/note-route.js | L3 接口与呈现 → L3 接口与呈现 | same |
| src/reader.js | src/paths.js | L3 接口与呈现 → L1 数据 | down |
| src/reader.js | src/quiz-route.js | L3 接口与呈现 → L3 接口与呈现 | same |
| src/reader.js | src/selection-route.js | L3 接口与呈现 → L3 接口与呈现 | same |
| src/reader.js | src/selections.js | L3 接口与呈现 → L1 数据 | down |
| src/reader.js | src/study-mode-route.js | L3 接口与呈现 → L3 接口与呈现 | same |
| src/reader.js | src/usage-route.js | L3 接口与呈现 → L3 接口与呈现 | same |
| src/review-log.js | src/fsrs.js | L1 数据 → L1 数据 | same |
| src/revisions.js | src/db.js | L1 数据 → L1 数据 | same |
| src/selection-route.js | src/http.js | L3 接口与呈现 → L3 接口与呈现 | same |
| src/selection-route.js | src/selections.js | L3 接口与呈现 → L1 数据 | down |
| src/selections.js | src/figure-ref.js | L1 数据 → L1 数据 | same |
| src/sidebar-command-route.js | src/http.js | L3 接口与呈现 → L3 接口与呈现 | same |
| src/skill-change-notice.js | src/study-mode.js | L3 接口与呈现 → L2 摄取 | down |
| src/study-links.js | src/graph-edges.js | L2 摄取 → L1 数据 | down |
| src/study-links.js | src/notes.js | L2 摄取 → L1 数据 | down |
| src/study-mode-route.js | src/http.js | L3 接口与呈现 → L3 接口与呈现 | same |
| src/study-mode-route.js | src/study-mode.js | L3 接口与呈现 → L2 摄取 | down |
| src/tools/explanation-feedback.js | src/study-mode.js | L4 工具 → L2 摄取 | down |
| src/tools/explanation-feedback.js | src/tools/define.js | L4 工具 → L4 工具 | same |
| src/tools/export-md.js | src/export-md.js | L4 工具 → L2 摄取 | down |
| src/tools/export-md.js | src/paths.js | L4 工具 → L1 数据 | down |
| src/tools/export-md.js | src/tools/define.js | L4 工具 → L4 工具 | same |
| src/tools/graph-edge.js | src/graph-edges.js | L4 工具 → L1 数据 | down |
| src/tools/graph-edge.js | src/tools/define.js | L4 工具 → L4 工具 | same |
| src/tools/graph-focus.js | src/ingest/material-search.js | L4 工具 → L2 摄取 | down |
| src/tools/graph-focus.js | src/ingest/registry.js | L4 工具 → L2 摄取 | down |
| src/tools/graph-focus.js | src/tools/define.js | L4 工具 → L4 工具 | same |
| src/tools/index.js | src/explanation-feedback.js | L4 工具 → L1 数据 | down |
| src/tools/index.js | src/note-context-route.js | L4 工具 → L3 接口与呈现 | down |
| src/tools/index.js | src/paths.js | L4 工具 → L1 数据 | down |
| src/tools/index.js | src/selections.js | L4 工具 → L1 数据 | down |
| src/tools/index.js | src/study-mode.js | L4 工具 → L2 摄取 | down |
| src/tools/index.js | src/tools/explanation-feedback.js | L4 工具 → L4 工具 | same |
| src/tools/index.js | src/tools/export-md.js | L4 工具 → L4 工具 | same |
| src/tools/index.js | src/tools/graph-edge.js | L4 工具 → L4 工具 | same |
| src/tools/index.js | src/tools/graph-focus.js | L4 工具 → L4 工具 | same |
| src/tools/index.js | src/tools/material-order.js | L4 工具 → L4 工具 | same |
| src/tools/index.js | src/tools/note-create.js | L4 工具 → L4 工具 | same |
| src/tools/index.js | src/tools/note-delete.js | L4 工具 → L4 工具 | same |
| src/tools/index.js | src/tools/note-find.js | L4 工具 → L4 工具 | same |
| src/tools/index.js | src/tools/note-open.js | L4 工具 → L4 工具 | same |
| src/tools/index.js | src/tools/note-update.js | L4 工具 → L4 工具 | same |
| src/tools/index.js | src/tools/params.js | L4 工具 → L4 工具 | same |
| src/tools/index.js | src/tools/pipeline-run.js | L4 工具 → L4 工具 | same |
| src/tools/index.js | src/tools/quiz-next.js | L4 工具 → L4 工具 | same |
| src/tools/index.js | src/tools/quiz-start.js | L4 工具 → L4 工具 | same |
| src/tools/index.js | src/tools/review-queue.js | L4 工具 → L4 工具 | same |
| src/tools/index.js | src/tools/review-record.js | L4 工具 → L4 工具 | same |
| src/tools/index.js | src/tools/set-language.js | L4 工具 → L4 工具 | same |
| src/tools/index.js | src/tools/source-open.js | L4 工具 → L4 工具 | same |
| src/tools/index.js | src/tools/source-relink.js | L4 工具 → L4 工具 | same |
| src/tools/index.js | src/tools/study-skill.js | L4 工具 → L4 工具 | same |
| src/tools/material-order.js | src/ingest/registry.js | L4 工具 → L2 摄取 | down |
| src/tools/material-order.js | src/order.js | L4 工具 → L1 数据 | down |
| src/tools/material-order.js | src/tools/define.js | L4 工具 → L4 工具 | same |
| src/tools/note-create.js | src/assets.js | L4 工具 → L2 摄取 | down |
| src/tools/note-create.js | src/material-api.js | L4 工具 → L3 接口与呈现 | down |
| src/tools/note-create.js | src/note-page.js | L4 工具 → L3 接口与呈现 | down |
| src/tools/note-create.js | src/notes.js | L4 工具 → L1 数据 | down |
| src/tools/note-create.js | src/quote-locate.js | L4 工具 → L1 数据 | down |
| src/tools/note-create.js | src/tools/define.js | L4 工具 → L4 工具 | same |
| src/tools/note-delete.js | src/notes.js | L4 工具 → L1 数据 | down |
| src/tools/note-delete.js | src/tools/define.js | L4 工具 → L4 工具 | same |
| src/tools/note-find.js | src/note-page.js | L4 工具 → L3 接口与呈现 | down |
| src/tools/note-find.js | src/notes.js | L4 工具 → L1 数据 | down |
| src/tools/note-find.js | src/tools/define.js | L4 工具 → L4 工具 | same |
| src/tools/note-open.js | src/figure-cards.js | L4 工具 → L3 接口与呈现 | down |
| src/tools/note-open.js | src/note-page.js | L4 工具 → L3 接口与呈现 | down |
| src/tools/note-open.js | src/notes.js | L4 工具 → L1 数据 | down |
| src/tools/note-open.js | src/tools/define.js | L4 工具 → L4 工具 | same |
| src/tools/note-update.js | src/material-api.js | L4 工具 → L3 接口与呈现 | down |
| src/tools/note-update.js | src/note-page.js | L4 工具 → L3 接口与呈现 | down |
| src/tools/note-update.js | src/notes.js | L4 工具 → L1 数据 | down |
| src/tools/note-update.js | src/tools/define.js | L4 工具 → L4 工具 | same |
| src/tools/params.js | src/fsrs.js | L4 工具 → L1 数据 | down |
| src/tools/params.js | src/review-log.js | L4 工具 → L1 数据 | down |
| src/tools/params.js | src/tools/define.js | L4 工具 → L4 工具 | same |
| src/tools/pipeline-run.js | src/figure-warning.js | L4 工具 → L2 摄取 | down |
| src/tools/pipeline-run.js | src/paths.js | L4 工具 → L1 数据 | down |
| src/tools/pipeline-run.js | src/pipeline.js | L4 工具 → L3 接口与呈现 | down |
| src/tools/pipeline-run.js | src/tools/define.js | L4 工具 → L4 工具 | same |
| src/tools/quiz-next.js | src/notes.js | L4 工具 → L1 数据 | down |
| src/tools/quiz-next.js | src/quizzes.js | L4 工具 → L1 数据 | down |
| src/tools/quiz-next.js | src/study-mode.js | L4 工具 → L2 摄取 | down |
| src/tools/quiz-next.js | src/tools/define.js | L4 工具 → L4 工具 | same |
| src/tools/quiz-start.js | src/fire.js | L4 工具 → L2 摄取 | down |
| src/tools/quiz-start.js | src/notes.js | L4 工具 → L1 数据 | down |
| src/tools/quiz-start.js | src/quizzes.js | L4 工具 → L1 数据 | down |
| src/tools/quiz-start.js | src/review-log.js | L4 工具 → L1 数据 | down |
| src/tools/quiz-start.js | src/study-links.js | L4 工具 → L2 摄取 | down |
| src/tools/quiz-start.js | src/tools/define.js | L4 工具 → L4 工具 | same |
| src/tools/review-queue.js | src/fire.js | L4 工具 → L2 摄取 | down |
| src/tools/review-queue.js | src/fsrs.js | L4 工具 → L1 数据 | down |
| src/tools/review-queue.js | src/notes.js | L4 工具 → L1 数据 | down |
| src/tools/review-queue.js | src/review-log.js | L4 工具 → L1 数据 | down |
| src/tools/review-queue.js | src/schedule.js | L4 工具 → L1 数据 | down |
| src/tools/review-queue.js | src/study-links.js | L4 工具 → L2 摄取 | down |
| src/tools/review-queue.js | src/tools/define.js | L4 工具 → L4 工具 | same |
| src/tools/review-record.js | src/fsrs.js | L4 工具 → L1 数据 | down |
| src/tools/review-record.js | src/review-log.js | L4 工具 → L1 数据 | down |
| src/tools/review-record.js | src/tools/define.js | L4 工具 → L4 工具 | same |
| src/tools/review-record.js | src/tools/review-queue.js | L4 工具 → L4 工具 | same |
| src/tools/set-language.js | src/tools/define.js | L4 工具 → L4 工具 | same |
| src/tools/source-open.js | src/ingest/material-search.js | L4 工具 → L2 摄取 | down |
| src/tools/source-open.js | src/ingest/registry.js | L4 工具 → L2 摄取 | down |
| src/tools/source-open.js | src/paths.js | L4 工具 → L1 数据 | down |
| src/tools/source-open.js | src/reader.js | L4 工具 → L3 接口与呈现 | down |
| src/tools/source-open.js | src/tools/define.js | L4 工具 → L4 工具 | same |
| src/tools/source-relink.js | src/ingest/registry.js | L4 工具 → L2 摄取 | down |
| src/tools/source-relink.js | src/tools/define.js | L4 工具 → L4 工具 | same |
| src/tools/study-skill.js | src/study-links.js | L4 工具 → L2 摄取 | down |
| src/tools/study-skill.js | src/study-mode.js | L4 工具 → L2 摄取 | down |
| src/tools/study-skill.js | src/tools/define.js | L4 工具 → L4 工具 | same |
| src/usage-route.js | src/http.js | L3 接口与呈现 → L3 接口与呈现 | same |
| src/usage-route.js | src/usage.js | L3 接口与呈现 → L1 数据 | down |

<!-- coupling:machine:end -->

## 人工段（手写）

<!-- coupling:manual:begin -->

| 从 | 到 | 类型 | 为什么（具体到「不看这条会踩什么坑」） | 什么条件下可以删掉 |
|---|---|---|---|---|
| `src/tools/index.js` | `src/tools/*.js` | 同层 | 工具注册表必须逐个认识 10 个工具的定义（`createToolDefinitions` 里显式构造再注册）。不登记的话，新增工具时漏了哪张清单没人知道——`TOOL_NAMES` 与真实注册表就会对不上，宿主看到的工具集和插件声明的不一致（t28/t30 都在这条上栽过）。 | `src/tools/*.js` 改成自注册（每个文件导出 `{name, definition}` 并扫描目录收集），注册表不再逐个 import。 |
| `src/tools/*.js` | `src/tools/define.js` | 同层 | 所有工具都必须按宿主注册表契约构造（参数 schema 子集校验、output.render、execute 包装），这是唯一构造器；绕过它自己拼 `{name, description, parameters}` 会漏掉校验，宿主侧表现为「工具在册但调不动」。 | 宿主提供官方工具定义构造 API，统一改调宿主 API 并删除 `define.js`。 |
| `src/notes.js` | `src/quote-locate.js` | 同层 | 合并笔记和旧切分共用段落编号与逐字判定。引文定位是纯函数，由笔记写入口调用；读资料通过调用方传入的函数。 | 废止引文建笔记，或摄取统一提供等价的带位置引文接口时移除。 |
| `src/reader.js` | `src/*-route.js` | 同层 | 阅读页是所有 HTTP 路由的装配点：把 material / note / quiz / selection / template / graph / usage 七条路由挂到 `/study-notes` 前缀下。少挂一条，对应界面就 404，而插件仍显示「已加载」。 | 路由改为在 `index.js`（L5 装配）逐个挂载，`reader.js` 只负责渲染阅读页。 |
| `src/*-route.js` | `src/http.js` | 同层 | 七个路由共用同一套状态码/头部/JSON 约定；各写一份就会出现「这个路由 404、那个 400」「有没有 Content-Type 不一致」，客户端必须按路由分支处理。 | 宿主提供统一响应构造器，或路由合并成一个带子路径的处理器。 |
| `src/note-route.js` | `src/figure-cards.js` | 同层 | 笔记页要带图卡（图 + 书名页 + 一句说明），图卡生成已在 figure-cards 实现过一次；笔记页与模板卡都从它取，才能保证同源 URL 与同一句说明一致。 | 图卡改为随 note 一起在数据层投影（`notes.js` 返回 `cards`），路由不再依赖呈现模块。 |
| `src/note-route.js` | `src/note-page.js` | 同层 | 笔记页 HTML 渲染在 note-page，路由只取数据、定状态码。把 HTML 拼回路由，页面与 JSON 两个出口就会各实现一次「哪段正文、哪几张图」。 | 笔记页改为走 GenUI 卡片（不再服务 HTML），或 note-page 并入 note-route。 |
| `src/material-route.js` | `src/material-api.js` | 同层 | `/material/<id>` 返回的 JSON 形状（order / figures / pages）由 material-api 唯一定义，工具与界面读同一份投影。路由自己拼 JSON 会出现「界面能画、工具读不到」的字段漂移。 | 投影下沉为数据层 `materialPayload`，路由只做 HTTP 转换。 |
| `src/graph-route.js` | `src/graph-views.js` | 同层 | 图谱三条视图的数据（章节图/标签图/内容关系图）由 graph-views 计算，路由只序列化。两处各算一遍会出现「图谱页点数与笔记列表对不上」。 | 视图数据改为在 `src/graph.js`（L1）算完，路由与渲染读同一份。 |
| `src/graph-views.js` | `src/graph-layout.js` | 同层 | 视图要给节点坐标，力导向/分层布局只有 graph-layout 一份；两处各写一个布局，同一条边会在两个视图里画到不同位置。 | 布局改由渲染端（`web/`）负责、服务端只出拓扑时。 |
| `src/reader.js` | `src/note-page.js` | 同层 | 阅读页与笔记页共用同一套正文排版（行宽、字距、行高）：阅读页要把「笔记正文」按同一套排版渲染，才能和阅读时的观感一致；两处各写一份 CSS/分段规则，笔记页就会和阅读页长得不一样（t4 实测过行宽 60–75 字的差异）。 | 笔记页改为走 GenUI 卡片渲染（不再服务 HTML），或排版规则抽成共享样式模块时。 |
| `src/figure-cards.js` | `src/material-api.js` | 同层 | 图卡要带「这张图在讲什么」，说明取自 material-api 投影的页面文字（`gloss` 的输入），所以图卡必须从 material-api 的投影里取页文本，而不是自己去摄取层再解析一遍——再解析一遍就等于两条取字路径，图注可能对不上图。 | material-api 的页面投影拆成独立 `src/pages.js`（数据层），图卡改为依赖它时。 |
| `src/reader.js` | `src/graph-selection.js` | 同层 | 阅读页要在「图谱选区」和「文字选区」两条通道上给出芯片状态，而两者状态机不同（段落 vs N 张笔记），所以阅读页必须同时认识两个 store。 | 两个选区合并成一个带 `kind` 的 store 之后。 |
| `src/ingest/index.js` | `src/ingest/*.js` | 同层 | 摄取总入口按扩展名分派到 epub/pptx/pdf，并调用 registry（登记）、scanned（扫描版判据）、metadata（白捡元数据）。少一个分支，对应格式会静默解析成空（t2 的扫描版判据就是这样被验出来的）。 | 格式改成自注册（每个 `src/ingest/<fmt>.js` 导出 `{extensions, parse}`，目录扫描收集）。 |
| `src/ingest/index.js` | `src/ingest/pdf/index.js` | 同层 | PDF 是唯一有子目录的格式（词法/对象/内容/字体/图分开写），总入口要显式进 `pdf/index.js`；把 pdf 内部细节拉平到总入口，pdf 的模块边界就守不住了。 | pdf 拉平成单文件 `src/ingest/pdf.js` 之后。 |
| `src/ingest/index.js` | `src/assets.js` | 同层 | 抽取出的图要落到资产目录并生成 `<materialId>/fig-00N.ext` 引用，路径与围栏由 assets 唯一定义；入口自己拼路径会让图「抽出来了但路由取不到」。 | 资产路径约定移入 `src/paths.js`，ingest 只调 paths。 |
| `src/ingest/epub.js` | `src/ingest/*.js` | 同层 | EPUB = ZIP + XHTML：解压与取字各只有一份实现（zip/markup），EPUB 只是按 spine 定序后复用它们；自己再写一遍解压，就多一个「只对某些 EPUB 生效」的分支。 | 出现第三种「ZIP+XHTML」格式（如 DOCX）时抽成 `src/ingest/container/`，届时登记新耦合。 |
| `src/ingest/pptx.js` | `src/ingest/*.js` | 同层 | 同 EPUB：PPTX 也走 ZIP + OOXML 取字，slide 顺序由 rels 决定，解压与取字复用共用实现。 | 同上（抽 `container/` 之后）。 |
| `src/ingest/*.js` | `src/ingest/placeholder-marks.js` | 同层 | `[图]`/`[公式]`/`[?]` 三个占位符必须全插件一致（阅读页按它换真图、按它统计公式缺口）；各自写字面量，一处改成全角就会让替换静默失效。 | 占位符改为生成期注入的常量，或占位符方案被 GenUI image 节点取代时。 |
| `src/ingest/registry.js` | `src/ingest/metadata.js` | 同层 | 登记资料时要顺手从路径白捡「学科/册次/学期/年级/版本」，白捡规则只在 metadata 一份；registry 自己解析会让「库里的元数据」与「界面显示的元数据」出现两套口径。 | 元数据改成入库时由调用方显式传入（不再从路径猜）。 |
| `src/ingest/pdf/index.js` | `src/ingest/pdf/*.js` | 同层 | PDF 入口把 lexer（词法/对象）、document（页树/资源）、content（内容流取字取图）串成一次解析。 | pdf 改单文件实现，或引入成熟 PDF 库时。 |
| `src/ingest/pdf/*.js` | `src/ingest/pdf/lexer.js` | 同层 | PDF 语法（间接对象、流、名字、数字）的读法只有 lexer 一份；内容流、对象表、字体、图都从它取 token。 | 引入第三方 PDF 解析库，或 lexer 并入 document 成为「解析器内核」。 |
| `src/ingest/pdf/*.js` | `src/ingest/pdf/document.js` | 同层 | 页对象与资源字典解析（ObjStm 展开、xref 修复）在 document 一份；content/fonts/images 都要按页取对象。 | 同 lexer 的删除条件（document 与 lexer 合并或换库）。 |
| `src/ingest/pdf/content.js` | `src/ingest/pdf/fonts.js` | 同层 | 内容流取出的字节要靠字体（ToUnicode/Differences/Identity-H）才能变成字；取字与解码是两件事，但必须一起工作。 | 字体解码结果随 token 一起返回（lexer 层直接给字符串）时。 |
| `src/ingest/pdf/content.js` | `src/ingest/pdf/images.js` | 同层 | 内容流执行到 `Do` 才知道这页画了哪张图；取图（XObject → jpg/png）在 images 一份，图序与占位符顺序必须由内容流决定。 | 图抽取改成独立两遍扫描（先收集全部 XObject 再按内容流排序）时。 |
| `src/ingest/pdf/*.js` | `src/ingest/placeholder-marks.js` | 同层 | PDF 里数学字体缺 ToUnicode 要落 `[公式]`、图落 `[图]`，与其它格式共用同一套占位符常量（见上）。 | 同「`src/ingest/*.js` → placeholder-marks」的删除条件。 |
| `src/ingest/pdf/fonts.js` | `src/ingest/encodings.js` | 同层 | 字形名 → Unicode 的编码表（WinAnsi/MacRoman/符号集）只维护一份，字体解码要用它做兜底。 | 编码表随字体对象内联（或换库）时。 |
| `src/ingest/pdf/images.js` | `src/ingest/jpeg/decoder.js` | 同层 | JPEG（DCTDecode）要落到可显示格式需要解码器；PNG 直出、JPEG 走解码器，两家都在摄取层内部。 | 浏览器/宿主能直接显示原始 JPEG 流（不需重新编码）时。 |
| `src/ingest/pdf/images.js` | `src/ingest/pdf/png.js` | 同层 | 无压缩/Flate 图要重新编码成 PNG，手写编码器在 png.js 一份。 | 换用第三方图像库时。 |
| `src/notes.js` | `src/db.js` | 同层 | note 的所有读写落在同一张表结构上，schema 与语句必须一起改；分开写会让「schema 改了、语句没改」变成运行期错误而不是构建期错误。 | `notes.js` 拆成「仓储接口 + SQLite 实现」，接口层不再 import db 时。 |
| `src/revisions.js` | `src/db.js` | 同层 | 版本历史与 note 同库同事务（改版要同时写 `notes.rev` 与 `note_revisions`），必须拿到同一个连接。 | 版本历史改存文件/独立库（脱离主库事务）时。 |
| `src/notes.js` | `src/revisions.js` | 同层 | 每次 update 都要留一版历史，`rev`/`model_rev` 的推进由 revisions 决定；notes 不调它就会「改了但回退不了」。 | 版本写入改由调用方（工具/路由）显式触发，notes 只做纯读写时。 |
| `src/order.js` | `src/db.js` | 同层 | 用同一个资料编号解析旧链接的阅读顺序筛选，避免合并登记后旧编号搜不到笔记。 | 阅读顺序筛选只接收已解析的资料编号时。 |
| `src/order.js` | `src/notes.js` | 同层 | 阅读顺序是 note 的属性（资料顺序位 → 页 → 段落），排序要读 note 的锚点字段；order 自己扫 SQL 会绕过 notes 的字段规范化（例如未定位的 NULL 语义）。 | 排序下沉为 SQL 视图（`notes_in_reading_order`），order.js 只保留标签解析时。 |
| `src/figures.js` | `src/figure-warning.js` | 同层 | `figures.js` 产出的 `collision.detail` 与工具告警必须逐字同一句话（t32 的教训：同一个告警三个版本）；两文件都在 L2——文案是摄取结果的组成部分，而 `src/tools/pipeline-run.js`（L4）与 `src/figures.js`（L2）都向下取它，所以 t36 把它从 `src/tools/` 移到 `src/`，那条 L2→L4 的向上依赖随之消失。 | 告警文案只有一个消费者时并入 `figures.js`；或全插件改用统一的 `src/messages.js`（届时两条都改成依赖它）。 |
| `src/gc.js` | `src/paths.js` | 同层 | 回收要知道「数据目录里的 assets/ 与 cache/ 在哪」，这两个路径只在 `paths.js` 的 `layout()` 里定义一次；两者都是 L1 数据层——`gc` 只删数据目录里的孤儿文件，不碰库、不碰外部路径。 | 如果将来清理范围扩到别的目录，应让那个目录也由 `layout()` 产出，而不是在这里拼路径。 |
| `src/export-md.js` | `src/questions.js` | 同层 | 导出的 note 文件要列出「相关题目」，而这份清单只允许从 `questions.js` 现算（不许手写、不许读统计表），所以渲染层直接调它的 `listQuestions()`；两者都在内容派生层（L2），一个写文件、一个只算 id 与链接。 | 如果哪天题目自己也有了独立存储（不再从 `quiz_sets.cards` 派生），这条依赖应改成读取该存储。 |
| `src/graph-edges.js` | `src/graph.js` | 同层 | 边的 **origin 词表**（tag / model / user）只有 `graph.js` 的 `EDGE_ORIGINS` 一处定义，而 v7 的 typed edge 写入口要按它校验；同一层是因为两者都在数据层——`graph.js` 是自动连边（同册/同标签），`graph-edges.js` 是手写连边（带类型与依据）。 | 连边的两个入口合并成一个模块（自动连边也走 `graph-edges.js` 的写入口）时，本条必须删除。 |
| `src/review-log.js` | `src/fsrs.js` | 同层 | 复习流水要按 FSRS 纯函数重放：算法在 fsrs.js，落库与事务在 review-log.js；合并会把「纯函数可重放」这条性质弄丢（变成带副作用的调度器）。 | 换调度算法（不再是 FSRS），或两者合并为一个模块并保留纯函数边界测试时。 |
| `src/selections.js` | `src/figure-ref.js` | 同层 | 选区的图引用和预览 URL 复用同一套纯字符串格式校验。 | 选区只接收摄取层预先校验的引用与 URL 时。 |
| `src/sidebar-command-route.js` | `src/http.js` | 同层 | 侧栏指令的读回与确认沿用统一 JSON 请求与响应。 | 宿主提供带回执的侧栏指令接口时。 |
| `src/note-context-route.js` | `src/http.js` | 同层 | 当前笔记的上报和版本查询使用统一 JSON 请求与响应。 | 宿主直接提供当前笔记引用及刷新通知时。 |
| `src/tools/review-record.js` | `src/tools/review-queue.js` | 同层 | 两个工具要用**同一套**「日期说人话」（今天/明天/3 天后/逾期 N 天 + 周几），t118 把这份格式化放在 review-queue.js 导出、record 直接 import。各写一份的话，同一个 due 在队列里说「3 天后」、在记分回执里说「11-11」，用户会以为是两个日期。 | 日期格式化下沉到独立模块（如 `src/dates.js`），两个工具都从那里取。 |

| `src/db.js` | `src/review-log.js` | 同层 | v13/v15 在原有升级事务中重建记忆状态及日内排期；只修改派生的 review_state，不改评分事实。 | 不再支持历史数据库升级时移除。 |
| `src/fsrs.js` | `src/vendor/fsrs/fsrs7.js` | 同层 | 复习以官方 FSRS-7 模型计算记忆与原生小数天间隔。 | 采用新版官方模型时替换。 |

| `src/reader.js` | `src/http.js` | 同层 | 阅读请求路由复用 JSON 解析、响应和方法拒绝，GET 读取队列、POST 按序确认。 | 请求通道由宿主统一提供时。 |

<!-- coupling:manual:end -->

## 运行时契约

| 调用方 | 接口与方向 | 原因与移除条件 | 验证 |
|---|---|---|---|
| `PptxPage` → `/study-notes/material/<id>?page=` | 用 `page.shapes[].box` 排版，仅在图片形状数与 `page.images` 长度一致时按原顺序取可用的 `url`。继承的尺寸不可用时按内容顺序排列。 | 沿用现有图片接口，避免把文件内路径当作 URL。形状能直接提供素材 ID 时可移除顺序匹配。 | `test/reader-navigation.test.js` 覆盖缺图、数量不一致、无尺寸和正常坐标。 |
| `web/reader.html` → 资料页的 `text`、`placeholders.image` 与 `images` | 按整页图标记数区分 EPUB 缺图占位和 Markdown 缺图说明，只为当前文本中的标记插图。 | 避免缺图挤占下一张图或截断页提前显示后面的图。若标记自带图片 ID，可移除计数判断。 | `test/reader-navigation.test.js` 缺首图、截断、块序号。 |
| `CodeEditor` → `web/render.js` 的 `renderMarkdownTables` | 同一编辑器传上次表格列表。文档修改后重新解析边界，仅复用同位置、同源码且无外部引用定义的表格 HTML。 | 避免输入时重复渲染未改动的公式。替换编辑器或表格解析器时移除。 | `test/note-live-preview.test.js` 覆盖引用定义、焦点和源码修改。 |
| `NotesTab` → `PUT /study-notes/note/<id>` | 提交 `rev` 与改动字段，用响应中的 `note` 更新版本和已保存字段，沿用详情里的来源信息。只回填本次提交后未再改过的字段。 | 避免多读一次详情及覆盖新输入。写入接口不再返回笔记时须调整同步逻辑。 | `test/note-live-preview.test.js` 覆盖保存中输入、版本冲突和返回列表。隔离浏览器验证再次保存。 |
| `MaterialSearch` → `/study-notes/material/<id>?search=` → `ReaderTab` | 搜索指定资料 ID；返回每处 `{page,occurrence,before,match,after}`，occurrence 为页内0起序号。组件按会话/资料挂载，旧响应淘汰；上下项循环仅修改本标签search目标。 | 复用解析缓存与本地页码导航，不走宿主打开队列。替换资料接口时同步替换。 | 双资料、同页/跨页、大小写、反序回包、清空/卸载、首尾循环和键盘。 |
| `PdfPage` / `PptxPage` / `web/reader.html` → `web/search-highlight.js` → `web/text-search.js` | DOM 呈现调用纯匹配函数，把当前页序号映射到原始文字范围，以覆盖层高亮；不修改原文、DOM文字或选区。 | 与接口共用字面量/大小写/NFKC规范，避免独立匹配规则漂移。统一阅读引擎替换时移除适配。 | 连字、跨span、PDF BR、重复词；排除重排附加图注和占位符。 |
| `ReaderTab` ↔ 本标签 `web/reader.html` | `search` 消息携带materialId/sessionId/当前命中/revision，iframe检查同源、parent和双ID；回执检查frame和revision。同页上下项不重建iframe，清空撤销旧高亮。 | 复用已有受控iframe协议；不广播搜索、不写共享当前资料。停用iframe时移除。 | 多资料及会话拒收错帧消息，启动恢复不覆盖搜索，翻页模式状态和目标页一致。 |
| `web/reader.html` → `/study-notes/material/<id>?page=` | 整书响应被截断且有显式目标页时，补取该页并按页号合并，资料 ID 不变。 | 避免搜索找到但重排正文没有目标页；如阅读器改为统一按页加载则移除补取分支。 | 超过整书响应上限的尾页、正常资料只发一次请求、目标页失败；目标页本身超上限时明确报错。 |
| `client.js` → `web/reader-tabs.js` → DSH `sidebarRightTabs` / `sidebarRight` / slots | L5 装配调用 L3 浏览器适配。公开资源地址仅含资料 ID；页码/摘录走 navigation.params，mounted 防止跨会话开页。原生 body/title 两槽位保持宿主生命周期。 | better-sidebar 原生桥接不传实例 ID。宿主或其消费接口提供等价稳定资料身份时替换适配，不依赖私有 surface。 | 同版宿主 A/B/A 两标签、页码独立；跨会话请求等待原会话。 |
| 会话级 `ReaderRequestListener` ↔ `/study-notes/open` | GET requests 按 seq 排序且不删除；POST seq 只确认本会话队首。单消费者打开成功后确认，失败重试；队列满时工具明确拒绝。 | 复用既有两秒轮询与内存门铃，不建数据库队列；宿主提供可靠导航投递时移除。 | 连开两书、重复 GET、乱序/跨会话 ACK 拒绝、打开/ACK 失败重试。 |
| `ReaderTab` / `web/reader.html` → `web/reader-tabs.js` | 同一位置键由会话和资料共同生成；PDF 仅上报现有页码，重排页沿用现有位置数据。iframe 的 open-material 通知只被其所属标签接收。 | 每标签独立状态，删除共享当前资料驱动；iframe 渲染逻辑不变。宿主提供视图位置持久化时替换。 | PDF 翻页、重排翻页、关闭重开、重复导航、会话隔离；从资料列表打开独立标签。 |
| `index.js` → DSH Settings | 读取 `settings.describe()` 的 `locale` 条目，写单字段 `preference` 并读回 | 与宿主语言设置共用一个偏好。宿主提供专用语言写接口后替换。 | 中英切换、重启后读取、宿主不支持时返回未确认。 |
| `scripts/sync-dev.mjs` → `client.js` / DSH Client HMR | 同步脚本先在现有静态路由下发布完整的带版本资源树，再更新浏览器入口中的 `WEB_ASSET_BASE`。 | 复用 DSH 对浏览器入口的变更检测，静态 import、worker 和字体用同一个版本路径。宿主能追踪懒加载资源时移除。 | 只改布局文件，已开页面收到新入口并加载新资源；相同内容重复同步保持入口不变。 |
| `scripts/sync-dev.mjs --host` → DSH profile HMR | 后台文件写完后通知 profile 配置监听器；更新 profile patch 顶部的版本注释，使宿主检测到文件内容变化。`web/text-search.js` 同时被 Host 导入，修改时需要此路径。 | 复用公开的 profile 重新加载机制；有宿主提供的开发同步命令时替换。 | 同一进程里验证旧代码换成新代码，除脚本自己的注释外，配置内容逐字相同。 |
| `client.js` → `web/study-copy.js` → `html[lang]` | 从现有静态资源路由加载词典，监听宿主更新的文档语言 | 界面文字由自己的词典渲染，语言值跟随宿主。插件不提供界面翻译时移除。 | 同一图谱切换语言并保留范围和搜索，标签页标题更新。 |
| `study_graph_focus` / `study_note_open` → Host 工具上下文 | 从 `exec.agent.session.header.id` 确定会话 | 侧栏打开请求由调用会话确定。宿主提供专用会话参数后替换。 | 无会话拒绝，其他会话读不到命令。 |
| `study_explanation_feedback` → Host 工具上下文 | 用 `exec.agent.session.deriveMessages()` 核对用户原话。模型结合上下文识别通用学习习惯，工具只在用户配置了触发词时匹配该词；Agent 主动提议时，简短确认绑定上一条展示的单项规则。 | 复用反馈的消息验证口，允许按条采纳、修改或撤回。 | 临时要求、条件词切换与持久化、否定、多个提案、三篇归属、原编号修改与撤回。 |
| `study_skill_text` → 已采纳的学习规则 | 工具装配传入反馈库的按篇查询。同一格式用于字数预算和技能正文，目录不会访问规则表。 | 学习规则随数据目录保留，无需依赖 Mnemon。 | 开关、跨会话读回、按篇隔离和单篇上限。 |
| 笔记侧栏 ↔ `/study-notes/note-context` | 可见笔记详情按会话和视图上报笔记 ID，读回版本以更新没有未保存内容的详情。 | 当前笔记是临时界面状态。宿主提供活动文档与内容更新通知时可移除此通道。 | 双会话隔离、关闭后清除、保存后刷新。 |
| 当前笔记 → Host `session/event` → `study_note_open` | 按 `user/message` 的消息 ID 固定发送时的当前笔记，读取时核对会话中的真实用户消息。 | 用户在等待回复时可以切换笔记。宿主提供随消息传递的活动文档引用时改用该引用。 | 发出后切标签、同会话多个可见笔记、不同会话和注入消息。 |
| 侧栏浏览器装配 ↔ `/study-notes/sidebar-command` | 读取当前会话待处理命令并打开图谱，范围可见后 POST 确认。笔记指令在对应笔记详情可见后提交笔记 ID；`id` 必须匹配，资料范围须已显示相同的 `materialId` | 工具只等待界面回执，图谱继续走原数据路由。宿主提供可回执的 UI 命令通道后替换。 | 用真实浏览器验证图谱筛选、目标笔记打开和会话隔离。 |
| `PdfPage` → vendored PDF.js `TextLayer` | 与页图沿用同一页与 viewport。`.sn-pdf-text` 在同一文档离线排版，完成后整层挂载，保留 PDF.js 写入的尺寸、缩放变量和旋转属性 | 图像与可选文字必须对齐，提取失败不影响页图。更换渲染器时一起替换文字层。 | 原版 PDF 缩放、翻页后划选，排版中切页不会发布旧文字。 |
| `PdfViewer` → `web/pdf-source.js` → 原件文件接口与 PDF.js 4.10 `PDFDataRangeTransport` | 桌面读取适配器复用原件接口的 Range、强 ETag 和 If-Range，8 MiB 及以下把校验过的完整字节交给 PDF.js，超过边界走 `PDFDataRangeTransport`。两条路径共用版本、范围、长度校验和文档的取消信号。HTTP(S)、不提供版本的旧宿主和重试沿用 PDF.js 原生读取。 | 读取策略和字节边界由适配器维护。PDF.js 原生支持桌面协议的流式及分段读取时可移除适配。 | 8 MiB 整读、超出一字节继续分段、整读后翻页无额外文件请求、文件替换或截断时拒绝该次读取、取消与重试。 |
| `PdfViewer` / `PdfPage` → PDF.js `getDocument` / `RenderTask` | 显示范围共享一个绘制队列。PDF.js 在离线画布以原分辨率绘制，每页在 Chromium 152 及以上以质量 1 编码为无损 WebP，其他运行环境使用 PNG，图片解码完成后才替换旧图。临时 URL 在替换、隐藏、淘汰或卸载时释放，迟到的结果不能覆盖当前页。位图仍按像素淘汰。`PdfViewer` 只在已验证的 DSH Chromium 152 及以上且有 `ImageDecoder` 时设置 PDF.js 的原生解码选项。 | 视口变化不应中断同一页的有效绘制，图片解码不应阻塞新页取页。PDF.js 对这些宿主默认启用原生解码后移除兼容覆盖。 | 预绘转为可见、取消后远跳、后台释放、缩放后同页重绘、较旧宿主沿用引擎默认、JPEG 工作期间切页及图文完整。 |
| `ReaderTab` / 阅读标签标题 → `GET /study-notes/material` | 并发时共享一次现有资料清单请求，PDF 原版读取清单里的 `id`、`format` 和 `title`；取字和搜索沿用各自原有接口。 | 识别 PDF 时避免触发全文解析缓存校验。宿主提供独立资料元数据时可以替代清单请求。 | PDF 打开只读清单和原文件；非 PDF 仍可读取解析数据。 |
| `ReaderTab` → 阅读器选段队列 → 对话草稿 | PDF 原版选区为原文、资料名与所在页。其他阅读视图可带跨页范围。SelectionDock 将标题、页码和引用原文追加到当前会话草稿。 | 复用宿主会话输入服务和原读回校验。 | 选两份资料的不同页面，保留已有草稿，核对各自来源与原文。 |
| 笔记 JSON → `ReaderTab` → `web/pdf-excerpt.js` | `note.pdfExcerpt` 为 `null` 或 `{ materialId, page, text }`。单页 PDF 选段由 `note-route.js` 核对初始来源列并取创建版本正文；浏览器只在目标页的 PDF.js 文字层画唯一匹配的范围。 | 复用原版阅读器和页码跳转。将来若存储原生字符锚点，替换投影和匹配模块。 | 改写正文后定位初版，放大后重新绘制，重复或无文字只跳页。 |
| `study_note_create` / `study_note_update` → `resolveNoteSources(sources, loadMaterial)` | 工具提供既有 `materialPayload` 读取回调，笔记层统一核对资料及页码；更新在同一事务内保存正文、来源和版本 | 新增和修改来源共用校验，避免工具互相依赖。资料读取契约替换时一起调整。 | 多来源、无效页码、版本冲突、来源插入失败回滚、清空后无旧来源回退。 |
| 笔记正文样式 → CodeMirror / KaTeX 输出 | `.cm-content` 可以收窄，`.katex-display` 和 Markdown 表格单独横滚 | 防止公式的最小宽度撑开编辑器。换渲染器时重验这三个元素的尺寸。 | 宽侧栏显示长中文段落、宽公式和宽表格，外层不横滚。 |
| `src/study-mode.js` → `skills/split.v2.md` | 技能表选择当前拆分正文，安装包携带 Markdown | 学习模式按需读正文。后续版本替换表项时更新。 | 技能守卫和打包实装。 |

机器段给出本次生成的依赖读数。

## 谁维护

- 改完 `src/` / `index.js` / `client.js` **必须重跑** `node scripts/coupling-report.mjs`；`node --test` 会检查机器段与真实图逐字节一致。
- 新增文件先在 `scripts/coupling-graph.mjs` 的 `EXPLICIT_LAYERS` 里归层，归不了层脚本直接报错（不许默认塞进某一层）。
- 新的同层依赖或向上依赖：先在人工段登记再让测试跑绿；**向上依赖默认视为设计错误**，登记只允许它暂时存在，移除条件必须写清楚。
