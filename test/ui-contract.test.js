import { studyText } from '../web/study-copy.js'
/**
 * Static contracts of the two browser files.
 *
 * These files cannot be unit-tested in Node (they run inside the Host page and
 * an iframe), so what is testable here is pinned: the strings the acceptance
 * names, the seats that were verified by inspection, and the "never do this"
 * list (no `data:` images, no local file paths, no second docking system).
 * The behavioural proof lives in the isolated-profile evidence (README §12).
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const reader = fs.readFileSync(path.join(ROOT, 'web', 'reader.html'), 'utf8')
const client = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8')
/** The same file with block comments removed: doc comments may name the seats
 *  we deliberately do NOT take, and that must not be mistaken for usage. */
const clientCode = client.replace(/\/\*[\s\S]*?\*\//g, '')

test('the reader page carries both selection gestures and their buttons', () => {
  assert.match(reader, /就问这段/)
  assert.match(reader, /只复制/)
  assert.match(reader, /event\.altKey/, 'Alt+drag marquee')
  assert.match(reader, /pointerdown/)
  assert.match(reader, /pointermove/)
  assert.match(reader, /getBoundingClientRect/, 'the rectangle is measured in real geometry')
  assert.match(reader, /marquee\.dataset\.pinned/, 'a drawn frame stays until it is dismissed')
  assert.match(reader, /Escape/)
  // The page no longer registers selections itself: it forwards the excerpt and
  // the tab registers at 「发这批」 time, so ids are always fresh.
  assert.match(reader, /post\('segment'/)
  assert.match(reader, /source: 'study-notes-reader'/)
  assert.match(reader, /study-notes-host/, 'the chip can clear the frame selection')
  assert.doesNotMatch(reader, /demo\.svg/)
})

test('the reader page is a reflowed reader with adjustable layout and paging', () => {
  assert.match(reader, /--sn-measure/)
  assert.match(reader, /--sn-tracking/)
  assert.match(reader, /--sn-leading/)
  // 60–75 characters per line is the design range; the slider's own bounds
  // encode it so the UI cannot drift from the spec.
  assert.match(reader, /id="knob-measure"[^>]*min="60"[^>]*max="75"/)
  assert.match(reader, /event\.key === ' '/)
  assert.match(reader, /event\.key === 'j'/)
  assert.match(reader, /event\.key === 'k'/)
  assert.match(reader, /id="progress"/)
  assert.match(reader, /P\.' \+ page \+ ' \/ ' \+ total/)
  // Real text, not the old placeholder page.
  assert.match(reader, /study-notes\/material/)
  assert.match(reader, /section\.className = 'page'/)
})

test('the client half registers the three tabs and the dock chip', () => {
  assert.match(client, /betterSidebar\.registerTab/)
  for (const id of ['study-notes:reader', 'study-notes:notes', 'study-notes:graph']) {
    assert.ok(client.includes(id), `missing tab id ${id}`)
  }
  assert.match(client, /conversation\.input\.dock/)
  // The seat that must NOT be used: a single-occupancy slot already taken.
  // (Checked against code, not the doc comment that explains why.)
  assert.doesNotMatch(clientCode, /conversation\.input\.attachments/)
  assert.match(client, /allow-same-origin allow-scripts/)
})

test('the two chips have different wording and separate clearing', () => {
  assert.match(client, /label: `选中：\$\{segmentLabel\(segment\)\}`/)
  assert.match(client, /function segmentWhere\(segment\)/)
  assert.match(client, /选中：\$\{graph\.count\} 张笔记/)
  assert.match(client, /'×'/)
  assert.match(client, /store\.removeReaderSegment\(segment\.key\)/)
  assert.match(client, /'\/study-notes\/graph-selection', 'DELETE'/)
  assert.match(client, /store\.clearReader\(\)/)
  assert.match(client, /store\.clearGraph\(\)/)
  // Switching panes collapses the other channel instead of clearing it.
  assert.match(client, /state\.active = channel/)
})

test('the client never asks for a local or data: image, and has no second renderer engine', () => {
  assert.doesNotMatch(client, /data:image/)
  assert.doesNotMatch(client, /require\(['"]@changfenhuang\/dsh-genui/)
  // 旧口径（2026-11-08）：「客户端不许自己拼资产路径」——当时以为图片 URL 由宿主给。
  // 该口径不成立：实测 `/study-notes/material/<id>/image/<name>` 是 404，
  // 唯一存在的图片路由是 assets.js 自己声明的 `/study-notes/assets/<id>/<file>`（200）。
  // 新口径更强：**必须**用插件自己的那一个前缀（证明只有一套编号方案），
  // 同时禁止 `file:` / `data:` / 绝对路径 —— 这三者在沙箱页面里都加载不出来。
  assert.match(client, /src\.startsWith\('\/'\)/)
  assert.match(client, /\/study-notes\/assets\//)
  assert.doesNotMatch(client, /data:image/)
  assert.doesNotMatch(client, /file:\/\//)
})

test('the note editor syncs a draft, uses the localised save action and keeps questions read-only', () => {
  // 700ms 用于同步本地草稿。点保存写入，由 note-live-preview.test.js 验证延迟响应。
  assert.doesNotMatch(client, /'保存'/)
  assert.match(client, /scheduleSave/)
  assert.match(client, /'data-note-save':[\s\S]{0,120}onClick: save/)
  assert.equal(studyText('zh', 'saveNote'), '保存')
  // t133：这条入口按用户口径整块删了（模型稿不是权威版）。
  assert.doesNotMatch(client, /回退到模型原稿/)
  assert.doesNotMatch(client, /模型原稿/)
  // t139：用户实测后要求删掉「历史版本」入口（数据层照写，属审计）。
  // 正向断言反转为「零命中」，不是放宽。
  assert.doesNotMatch(client, /'data-history'/)
  assert.doesNotMatch(client, /历史版本/)
  assert.doesNotMatch(client, /恢复这一版/)
  assert.doesNotMatch(client, /data-body-toggle/)
  assert.doesNotMatch(client, /源码模式/)
  assert.doesNotMatch(client, /回到渲染/)
  // 「改动记录」这个措辞随 t133 一起退休（旧断言反转为不存在）。
  assert.doesNotMatch(client, /改动记录/)
  // t70: questions are read here, not authored — the sidebar has no 重新出题.
  assert.equal(studyText('zh', 'showQuestions', 2), '展开相关题目（2 组）')
  assert.equal(studyText('en', 'hideQuestions', 2), 'Hide related questions (2)')
  assert.match(client, /'data-quiz-toggle': 'true', 'aria-expanded': quizOpen/)
  assert.match(client, /quizOpen \? 'hideQuestions' : 'showQuestions'/)
  assert.match(client, /h\(MarkdownBody, \{ markdown: card\.prompt/)
  assert.match(client, /h\(MarkdownBody, \{ markdown: card\.answer/)
  assert.doesNotMatch(client, /重新出题/)
  assert.doesNotMatch(client, /sendJson\('\/study-notes\/quiz', 'POST'/)
  // 2026-11-08 功能已删（不是放宽）：三块教学模板整块下线，三个词不许回来。
  for (const gone of ['概念导入', '推导演示', '检查理解']) {
    assert.ok(!client.includes(gone), `deleted template label came back: ${gone}`)
  }
  // Local grading: the panel never posts the answers anywhere.
  assert.match(client, /setGraded/)
  assert.match(client, /已判分（本地，不联网）/)
})

test('the graph tab offers two views, defaults to partition, and delegates the relation canvas', () => {
  // Two views exactly (t73): 分区图 covers 章节 as a dimension; 内容关系 remains.
  for (const label of ['分区图', '知识图谱']) {
    assert.ok(client.includes(label), `missing graph view ${label}`)
  }
  assert.ok(!client.includes("label: '章节图'"), '章节图 is still a view')
  assert.match(client, /\{ id: 'grouping', label: '分区图' \}/)
  // 2026-11-08 口径变更：入口改成「内容关系」（真图），仍是一个常量且不跟 Host 的
  // defaultView 走（章节图已删）。断言强度不变。
  assert.match(client, /const DEFAULT_GRAPH_VIEW = 'grouping'/)
  assert.match(client, /setViewKind\(\(current\) => current \?\? DEFAULT_GRAPH_VIEW\)/)
  assert.doesNotMatch(client, /current \?\? data\.defaultView/)
  // The chapter view stays switchable and still points at empty sections.
  assert.doesNotMatch(client, /\{ id: 'chapter', label: '章节图' \}/)
  // Connected components remain a Host data contract, but their internal
  // groups have no toolbar chips. Focus counts have their own status element.
  assert.doesNotMatch(client, /className: 'sn-chips'/)
  assert.match(client, /role: 'status', 'data-graph-focus-count': 'true'/)
  // A note node is an entrance, not just a dot: it opens the note.
  assert.match(client, /function openNote\(noteId\)/)
  assert.match(client, /store\.requestNote\(noteId\)/)
  // Empty sections remain identifiable in the live partition view.
  assert.match(client, /'data-empty'/)
  // The old measurement-only canvas is gone: the browser wraps titles in
  // HTML. Tighten the guard to allow local canvas calls only in the PDF viewer.
  assert.match(client, /function GraphTab\(props\)/)
  const pdfStart = clientCode.indexOf('function PdfPage')
  const pdfEnd = clientCode.indexOf('const miniBtn')
  assert.ok(pdfStart !== -1 && pdfEnd > pdfStart, 'the PDF viewer must stay one identifiable region')
  const outsidePdf = clientCode.slice(0, pdfStart) + clientCode.slice(pdfEnd)
  assert.doesNotMatch(outsidePdf, /createElement\('canvas'\)|getContext\(/)
  assert.match(clientCode.slice(pdfStart, pdfEnd), /getContext\('2d'\)/)
  // 2026-11-09 方向变更（用户拍板）：图谱画布改由 **Cytoscape** 渲染。
  // 旧口径（自己用 SVG + CSS transform 做平移缩放、viewBox 固定布局宽高）
  // 已作废——真机连栽四轮：拖起来像一张图片、缩小露出外层背景、区域框切到卡片、
  // 灵敏度反复调不对；而用户的老程序 course-map/graph.js 用 Cytoscape 是顺的。
  // 新口径更强：必须有引擎组件、必须动态 import 本地包、且不许再手搓 SVG 平移。
  assert.match(client, /function CytoscapeGraph\(props\)/)
  assert.match(client, /data-graph-engine': 'cytoscape'/)
  assert.match(client, /import\(WEB_ASSET_BASE \+ 'vendor\/cytoscape\/cytoscape\.bundle\.mjs'\)/)
  assert.doesNotMatch(client, /transform: `translate\(\$\{pan\.x\}px/)
  // Relation positions are preset, without a random or running simulation.
  assert.doesNotMatch(client, /Math\.random/)
  assert.doesNotMatch(client, /forceSimulation|requestAnimationFrame\(.*tick/)
})

test('the client frames exactly the path the Host registers (READER_PATH, static)', () => {
  // One fact, one source: the Host's `src/reader.js` exports READER_PATH and
  // registers the page under it; the client half writes its own constant. A
  // rename on one side must fail here instead of producing a blank sidebar.
  const hostSource = fs.readFileSync(path.join(ROOT, 'src', 'reader.js'), 'utf8')
  const hostPath = hostSource.match(/export const READER_PATH = '([^']+)'/)
  assert.ok(hostPath !== null, 'src/reader.js must export READER_PATH as a literal')
  const clientSource = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8')
  const clientPath = clientSource.match(/const READER_PATH = '([^']+)'/)
  assert.ok(clientPath !== null, 'client.js must declare READER_PATH as a literal')
  assert.equal(clientPath[1], hostPath[1], 'client READER_PATH must equal the Host route path')
})

test('each reader tab only handles its own iframe, and answers the one that asked', () => {
  // Two reader tabs can be open at once (evidence/30). Without the source check
  // every tab reacted to every other tab's selection: the same draft written
  // twice and the verdict delivered to the wrong frame.
  assert.match(clientCode, /event\.source !== frameRef\.current\?\.contentWindow/)
  assert.match(clientCode, /event\.source\?\.postMessage\(/)
  // The frame registry is a set keyed by tab id, not one global slot.
  assert.match(clientCode, /frames: new Map\(\)/)
  assert.match(clientCode, /registerFrame\(id, poster\)/)
})

test('the reader only claims「已写进输入框」after the tab verified the batch', () => {
  // The write path: session scope from the `sessions` service (what
  // dsh-better-sidebar uses), then the conversation input machine.
  assert.match(clientCode, /ctx\.sessions \?\? ctx\.get\('sessions'\)/)
  assert.match(clientCode, /conversation\.input\?\.for\?\.\(actx\)/)
  // The t5 bug: asking a client service that does not exist (`agents`) made the
  // write a silent no-op. It must not come back.
  assert.doesNotMatch(clientCode, /ctx\.get\('agents'\)/)
  // The write is verified by reading the draft back, not assumed.
  assert.match(clientCode, /function draftContains\(draft, text\)/)
  assert.match(clientCode, /write-not-landed/)
  // The verdict travels to the page, and the page prints success only inside
  // the ok branch — a failed write never reads as success.
  assert.match(clientCode, /type: 'batch-result'/)
  assert.match(clientCode, /type: 'draft-result'|type: 'segment-result'/)
  assert.match(reader, /if \(data\.type === 'batch-result'\)/)
  assert.match(reader, /if \(data\.ok === true\) \{/)
  assert.match(reader, /这批没写进输入框/)
})

test('a second selection adds a chip instead of replacing the first', () => {
  // Accumulation, not replacement: the store appends to the list.
  assert.match(client, /state\.reader\.segments = \[\.\.\.state\.reader\.segments, \{ \.\.\.entry, key \}\]/)
  assert.doesNotMatch(client, /state\.reader\.selection = entry/, 'the old replace-on-second-selection path must be gone')
  assert.match(client, /function SelectionDock\(props\)/)
  // Each chip clears exactly itself.
  assert.match(client, /onClear: \(\) => store\.removeReaderSegment\(segment\.key\)/)
  // Same look as the single chip did: one Chip per segment.
  assert.match(client, /segments\.map\(\(segment\) =>/)
})

test('there is no segment cap: any number accumulates, a long list is only announced', () => {
  // 2026-11-08: 「这个上限也是没事强加」 — the hard cap is gone from both halves.
  assert.doesNotMatch(client, /MAX_SEGMENTS/)
  assert.doesNotMatch(reader, /段上限/)
  assert.doesNotMatch(reader, /segmentCapacity/)
  // Still no refusal path: addReaderSegment cannot return ok:false.
  assert.doesNotMatch(client, /ok: false, count: state\.reader\.segments\.length/)
  // The only trace of the old number is a soft hint that says the count out loud.
  assert.match(client, /const SEGMENT_HINT_COUNT = 8/)
  assert.match(client, /`当前 \$\{segments\.length\} 段`/)
  assert.match(reader, /const SEGMENT_HINT = 8/)
})

test('the selection dock only writes quoted passages to the draft', () => {
  const dock = client.slice(client.indexOf('function SelectionDock('), client.indexOf('function Chip('))
  assert.match(dock, /写入输入框/)
  assert.match(dock, /writeDraft\(serviceCtx, sessionId, excerptDraft\(segments\)\)/)
  assert.doesNotMatch(dock, /每段各建一张|合成一张|setReaderMode|registerOne|study_note_create/)
  assert.doesNotMatch(reader, /每段各建一张|合成一张|发这批/)
})

test('the page/section/chapter buttons are gone, and nothing still points at them', () => {
  // User, 2026-11-08: 「用户能一个动作解决就不引入别的动作」 — one action
  // (select the text, or 说一句) solves it, so the extra entry points went away
  // with their whole plumbing.
  for (const phrase of ['整页加入', '整节加入', '整章加入', '先发前', 'range-add']) {
    assert.ok(!reader.includes(phrase), `reader.html still mentions ${phrase}`)
    assert.ok(!client.includes(phrase), `client.js still mentions ${phrase}`)
  }
  assert.doesNotMatch(reader, /requestRange|decorateOutline|range-overflow|range-result/)
  // The iframe message channel no longer has a `range` type (the plot slider's
  // `<input type="range">` is a different thing and stays).
  assert.doesNotMatch(client, /data\.type === 'range'/)
  assert.doesNotMatch(client, /range-result|range-overflow/)
  // 说一句 (the range source) is the remaining path for a whole section.
  assert.match(reader, /就问这段/)
})

test('the notes tab really has a delete/archive entry, with a second click', () => {
  const start = client.indexOf('function NotesTab(props) {')
  assert.ok(start !== -1)
  const next = client.indexOf('\n    function ', start + 10)
  const tab = client.slice(start, next === -1 ? client.length : next)

  // One action each, and they are wired to the routes that exist.
  assert.match(tab, /setArchived\(note, !isArchived\(note\)\)/)
  assert.match(tab, /isArchived\(note\) \? '恢复' : '归档'/)
  assert.match(tab, /'彻底删除'/)
  assert.match(tab, /sendJson\(`\/study-notes\/note\/\$\{encodeURIComponent\(note\.id\)\}`, 'DELETE'\)/)
  // Nothing destructive happens on the first click: a pending action is staged,
  // and the sentence says whether it can be undone.
  assert.match(tab, /setPendingAction\(\{ kind: 'delete'/)
  assert.match(tab, /setPendingAction\(\{ kind: 'purge'/)
  assert.match(tab, /会先移进归档（可从归档恢复）/)
  assert.match(tab, /不可恢复，确定吗/)
  // The list honours the filter, and the filter has all three states.
  assert.match(tab, /filterArchived\(/)
  for (const option of ["'不含归档（默认）'", "'全部（含归档）'", "'只有归档'"]) {
    assert.ok(tab.includes(option), `missing archive filter option ${option}`)
  }
})

test('both tabs really render the one SearchRow and call the one filterRecords', () => {
  // t41: the #search block's own unit test proves the *rules*; this proves the
  // *wiring*. Slice each component's body out of the shipped source and look for
  // the call sites — delete either line and this test goes red.
  const sliceComponent = (name) => {
    const start = client.indexOf(`function ${name}(props) {`)
    assert.ok(start !== -1, `missing component ${name}`)
    const next = client.indexOf('\n    function ', start + 10)
    return client.slice(start, next === -1 ? client.length : next)
  }
  const notesTab = sliceComponent('NotesTab')
  const graphTab = sliceComponent('GraphTab')

  // One definition only: a second SearchRow implementation would be the drift
  // the design forbids.
  assert.equal((client.match(/function SearchRow\(/g) ?? []).length, 1)
  // Both tabs render it…
  assert.match(notesTab, /h\(SearchRow, \{/)
  assert.match(graphTab, /h\(SearchRow, \{/)
  // Partition search uses the Host scope instead of the relation-node count.
  assert.match(graphTab, /showCount: !isPartition/)
  assert.match(graphTab, /query: currentScope\?\.query/)
  // Keep the shared local matcher while the request is pending. The resolved
  // graph scope uses the Host result, including neighbours without the keyword.
  assert.match(graphTab, /filterRecords\(noteRecords, graphSearch\)/)
  assert.match(graphTab, /useHostMatches = currentScope\?\.kind === 'query'/)
  assert.match(graphTab, /useHostMatches \? noteRecords : matched\.rows/)
  assert.doesNotMatch(client, /props\.offGraph/)
  assert.doesNotMatch(notesTab, /filterRecords\(records, state\.search\.text/)
  assert.match(notesTab, /searchNotesUrl\(\{ query: searchText, limit: 100 \}\)/)
  // The list hands the Host page to SearchRow, which prints it verbatim.
  assert.match(notesTab, /server: page,/)
  assert.match(client, /props\.server\?\.note/)
  // Exactly two render sites in the whole file (the two tabs, nothing else).
  assert.equal((client.match(/h\(SearchRow, \{/g) ?? []).length, 2)
  // Neither tab keeps a private copy of the notes or its own fetch limit: one
  // index (state.notesIndex) fed by store.ensureNotesIndex().
  assert.match(client, /async ensureNotesIndex\(version\)/)
  // The graph still reads the shared index (it needs the bodies); the list no
  // longer does — it asks the Host with `?query=` (t69), so a note past the
  // index's ceiling is still reachable from the panel.
  assert.match(graphTab, /store\.ensureNotesIndex\(state\.notesVersion\)/)
  assert.doesNotMatch(notesTab, /store\s*\.ensureNotesIndex\(/)
  assert.doesNotMatch(notesTab, /NOTE_INDEX_LIMIT/)
  assert.doesNotMatch(notesTab, /limit=\d+/)
  assert.doesNotMatch(graphTab, /limit=\d+/)
  // One ceiling, one place, and it is the Host's maximum for order=reading.
  assert.equal((client.match(/const NOTE_INDEX_LIMIT = (\d+)/g) ?? []).length, 1)
  assert.match(client, /const NOTE_INDEX_LIMIT = 500/)
  assert.equal((client.match(/order=reading&limit=\$\{NOTE_INDEX_LIMIT\}/g) ?? []).length, 1)
  // A hit ceiling is stated in the UI, never silent.
  assert.match(client, /props\.truncated === true/)
  // A ceiling is reported from the Host's `truncated`, never measured locally.
  assert.match(notesTab, /truncated: page\?\.truncated === true/)
  assert.doesNotMatch(graphTab, /truncated: \(state\.notesIndex \?\? \[\]\)\.length >= NOTE_INDEX_LIMIT/)
})

test('the panel renders the GenUI subset it emits, including a real curve', () => {
  for (const type of ['text', 'list', 'keyvalue', 'callout', 'image', 'code', 'plot', 'radio', 'submit']) {
    assert.ok(new RegExp(`case '${type}':`).test(client), `renderer has no case for ${type}`)
  }
  assert.match(client, /compileExpression/)
  assert.match(client, /type: 'range'/, 'plot parameters are draggable')
  assert.match(client, /h\('path'/, 'the curve is drawn locally as SVG')
  assert.match(client, /h\('line'/, 'axes are SVG lines')
  assert.match(client, /h\('rect'/)
})

test('the reader page shows token usage from the Host, or says it cannot', () => {
  // The status line lives in the header and reads one endpoint; it never counts
  // characters and calls the result tokens.
  assert.match(reader, /id="usage"/)
  assert.match(reader, /study-notes\/usage\?session=/)
  // t77: an unobtainable number is either hidden (no session at all) or a plain
  // sentence — never a warning-coloured 「拿不到」 parked next to the title.
  assert.match(reader, /token：宿主没给/, 'the blind state is a printed phrase, not a zero')
  assert.match(reader, /token：读取失败/)
  assert.doesNotMatch(reader, /token：拿不到/)
  assert.match(reader, /usageEl\.style\.display = 'none'/, 'no session = hidden, not a permanent warning')
  assert.match(reader, /spent\.source === 'projection'/)
  assert.match(reader, /spent\.splitReconciles === true/, 'the split is only printed when it partitions the total')
  assert.match(reader, /上下文压力，不是花费/, 'pressure is labelled so it cannot be read as spend')
  // No home-grown token estimator: a chars/4 style conversion is the exact
  // "estimate dressed as a measurement" this task forbids.
  assert.doesNotMatch(reader, /length\s*\/\s*[34]\b/)
  assert.doesNotMatch(reader, /估算\s*token/)
})

test('the reading tab tells the page which session it belongs to', () => {
  // Without this the page cannot ask for the right session's usage, and a
  // session switch would leave a stale number on screen.
  assert.match(clientCode, /params\.set\('session', sessionId\)/)
  assert.match(clientCode, /URLSearchParams/)
})

test('the reader page\'s inline script compiles', () => {
  // The page ships its own JavaScript; a syntax error there would break the
  // reader (and the usage line) silently, because nothing else parses it.
  const inline = [...reader.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => match[1])
  assert.ok(inline.length >= 1, 'the page carries an inline script')
  for (const source of inline) {
    assert.doesNotThrow(() => new Function(source), 'inline script must parse')
  }
})

test('the panel wears the old programme’s tokens (t112)', () => {
  // 取色源自 feedback_mvp/app_assets/web/styles.css，但 2026-11-08 按用户反馈
  // 「米色配白底的文字不是很好」把三档对比拉开了一档（见下方说明），不是自创配色。
  const wanted = {
    '--sn-bg': '#efece6',
    '--sn-card': '#ffffff',
    '--sn-ink': '#171b20',
    '--sn-ink2': '#59636d',
    '--sn-ink3': '#737c84',
    '--sn-line': '#cfd0cc',
    '--sn-brand': '#4b627a',
    '--sn-brand-soft': '#e7ebef',
    '--sn-radius': '10px',
    '--sn-font': '15px',
  }
  for (const [name, value] of Object.entries(wanted)) {
    assert.match(client, new RegExp(`${name}:\\s*${value.replace(/[#()]/g, '\\$&')}`), `${name} must be ${value}`)
  }
  assert.match(client, /--sn-shadow: 0 1px 2px rgba\(32, 37, 43, \.04\)/)
  assert.match(client, /--sn-gap: 24px/)
  assert.match(client, /@media \(max-width: 520px\) \{ \.sn-root \{ --sn-gap: 20px; \} \}/)

  // 一处定义：令牌块之外不许再出现 6 位十六进制色值。
  const tokenStart = client.indexOf('--sn-bg: #efece6')
  const tokenEnd = client.indexOf('@media (max-width: 520px) { .sn-root { --sn-gap: 20px; } }')
  assert.ok(tokenStart !== -1 && tokenEnd > tokenStart, 'the token block must stay one block')
  const outside = client.slice(0, tokenStart) + client.slice(tokenEnd)
  const stray = outside.match(/#[0-9a-fA-F]{6}\b/g) ?? []
  assert.deepEqual(stray, [], 'no hard-coded colours outside the token block')

  // 只改视觉：结构钩子还在（抽查几个）。
  for (const hook of ["'data-dimension'", "'data-note-open'", "'data-pdf-bitmap'", "'data-md'"]) {
    assert.ok(client.includes(hook), `${hook} must survive the restyle`)
  }
  // t112 时只做了亮色；t124 起深色是**要求**，旧断言换成新口径：
  // 必须有 prefers-color-scheme 兜底，但**不许有主题开关**（宿主已经有一个）。
  assert.match(clientCode, /@media \(prefers-color-scheme: dark\)/)
  assert.doesNotMatch(clientCode, /主题切换|toggleTheme|setTheme\(/, 'the host owns the theme switch')
})

test('the three sidebar tabs say what they are (t122)', () => {
  for (const key of ['reader', 'notes', 'graph']) {
    const at = client.indexOf(`title: tabText('${key}')`)
    assert.ok(at !== -1, `missing translated title for ${key}`)
    assert.ok(client.slice(at, at + 150).includes(`description: tabText('${key}Description')`))
    for (const language of ['zh', 'en']) {
      assert.ok(studyText(language, key + 'Description').trim().length > 0)
      assert.doesNotMatch(studyText(language, key + 'Description'), /\btab\b|registerTab|\bclient\b|\bcomponent\b/i)
    }
  }

  // 旧名字在 title 处零命中（笔记正文里出现过不算——只查 title 字段）。
  for (const old of ['学习笔记', '笔记与讲解', '知识图谱']) {
    assert.ok(!client.includes(`title: '${old}'`), `old tab title ${old} is still registered`)
  }

  // id / order / component 一个没动。
  assert.match(client, /id: TAB\.reader,[\s\S]{0,200}order: 30,[\s\S]{0,80}component: ReaderTab/)
  assert.match(client, /id: TAB\.notes,[\s\S]{0,200}order: 31,[\s\S]{0,80}component: NotesTab/)
  assert.match(client, /id: TAB\.graph,[\s\S]{0,200}order: 32,[\s\S]{0,80}component: GraphTab/)
})

test('the PDF viewer pinches and stays sharp on Retina (t123)', () => {
  const start = client.indexOf('function PdfPage')
  const end = client.indexOf('const miniBtn')
  assert.ok(start !== -1 && end > start, 'the PDF viewer must stay one region')
  const viewer = client.slice(start, end)

  // 双指：ctrl+wheel 接管并 preventDefault；非 ctrl 的分支必须提前 return（不拦截）。
  assert.match(viewer, /const onWheel = \(event\) => \{[\s\S]{0,200}if \(event\.ctrlKey !== true\) return/)
  assert.match(viewer, /event\.preventDefault\(\)/)
  // 步长按 delta 比例（指数），不是固定步进。
  assert.match(viewer, /Math\.exp\(-event\.deltaY \* 0\.01\)/)
  const wheelFn = viewer.slice(viewer.indexOf('const onWheel = (event) => {'), viewer.indexOf('const fitWidth = () =>'))
  assert.doesNotMatch(wheelFn, /\+ 0\.2|- 0\.2/, 'pinch must not reuse the fixed 0.2 button step')
  // 旧整本scrollTop乘比例会随页间距漂移；现在按指针所在页的相对坐标恢复。
  // Pinches accumulate deltas outside React and commit layout only when settled.
  assert.match(viewer, /gesture.scale \* Math\.exp/)
  assert.match(viewer, /window.requestAnimationFrame/)
  assert.match(viewer, /gesture.paper.style.transform = `scale/)
  assert.match(viewer, /setPdfRasterScale\(next\)/)
  assert.match(viewer, /viewportX: x - viewport.left, viewportY: y - viewport.top/)
  assert.match(viewer, /wrap.scrollLeft \+= rect.left \+ anchor.x \* rect.width/)
  assert.match(viewer, /addEventListener\('wheel', onWheel, \{ passive: false \}\)/)

  // Retina：位图带 dpr 因子，CSS 尺寸另算。
  assert.match(viewer, /const dpr = Math\.min\(Math\.max\(window\.devicePixelRatio \|\| 1, 1\), 3\)/)
  const sizing = client.slice(client.indexOf('function pdfBitmapSize('), client.indexOf('function pdfRasterWindow('))
  assert.match(sizing, /const rawWidth = width \* dpr/)
  assert.match(sizing, /width: Math\.max\(1, Math\.floor\(rawWidth \* ratio\)\)/)
  assert.match(viewer, /const \{ width, height, factor \} = pdfBitmapSize\(viewport.width, viewport.height, dpr\)/)
  assert.match(viewer, /buffer\.width = width/)
  assert.match(viewer, /buffer\.height = height/)
  assert.match(viewer, /const image = await pdfPageImage\(buffer,/)
  assert.match(viewer, /host\.replaceChildren\(image\)/)
  assert.match(viewer, /host\.style\.width = `\$\{viewport.width \/ props.scale\}px`/)
  assert.match(viewer, /className: 'sn-pdf-pages', style: \{ zoom: scale \}/)
  // transform 按 dpr 渲染（pdf.js 的 transform 参数），且只按当前 scale 算，不叠加。
  assert.match(sizing, /factor: dpr \* ratio/)
  assert.match(viewer, /transform: \[factor, 0, 0, factor, 0, 0\]/)
  // 上限 4096 且有注释说明为什么。
  assert.match(client, /const PDF_BITMAP_MAX_EDGE = 4096/)
  assert.match(client, /4096 is the cap/)
  // 换屏重渲染。
  assert.match(viewer, /matchMedia\(`\(resolution: \$\{window\.devicePixelRatio \|\| 1\}dppx\)`\)/)
})

test('two complete token sets, and no cross-set mixing (t124)', () => {
  const lum = (hex) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
      .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
    return 0.2126 * r + 0.7152 * g + 0.0722 * b
  }
  const contrast = (a, b) => {
    const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x)
    return (hi + 0.05) / (lo + 0.05)
  }
  const tokens = (source) => Object.fromEntries([...source.matchAll(/(--sn-[a-z0-9-]+):\s*(#[0-9a-fA-F]{6})/g)].map((m) => [m[1], m[2]]))

  // 浅色：.sn-root 的第一段；深色：data-theme=dark 那段。
  // 锚点跟着浅色 token 的新值走（2026-11-08 调对比：#f3f1ed → #efece6）。
  const lightBlock = client.slice(client.indexOf('--sn-bg: #efece6'), client.indexOf('[data-sn-theme="dark"]'))
  const darkStart = client.indexOf('.sn-root[data-sn-theme="dark"]')
  const darkBlock = client.slice(darkStart, client.indexOf('@media (prefers-color-scheme: dark)'))
  const light = tokens(lightBlock)
  const dark = tokens(darkBlock)

  // 键名完全一致，缺一个就算错。
  assert.deepEqual(Object.keys(dark).sort(), Object.keys(light).filter((k) => k in dark || !['--sn-radius', '--sn-gap', '--sn-font', '--sn-line-height'].includes(k)).concat(Object.keys(dark).filter((k) => !(k in light))).sort())
  for (const key of ['--sn-bg', '--sn-card', '--sn-ink', '--sn-ink2', '--sn-ink3', '--sn-line', '--sn-brand', '--sn-brand-soft', '--sn-warn', '--sn-danger', '--sn-ok']) {
    assert.ok(light[key], `light set is missing ${key}`)
    assert.ok(dark[key], `dark set is missing ${key}`)
  }

  // 深色不是纯黑纯白。
  assert.notEqual(dark['--sn-bg'].toLowerCase(), '#000000')
  assert.notEqual(dark['--sn-ink'].toLowerCase(), '#ffffff')

  // 两套各算一次对比度，并打印读数。
  for (const [name, set] of [['浅色', light], ['深色', dark]]) {
    const body = contrast(set['--sn-ink'], set['--sn-bg'])
    const second = contrast(set['--sn-ink2'], set['--sn-bg'])
    const third = contrast(set['--sn-ink3'], set['--sn-bg'])
    process.stdout.write(`[t124] ${name} 正文/底 ${body.toFixed(2)}:1 · 次要/底 ${second.toFixed(2)}:1 · 辅助/底 ${third.toFixed(2)}:1\n`)
    assert.ok(body >= 4.5, `${name}: body text must be >= 4.5:1, got ${body.toFixed(2)}`)
    assert.ok(second >= 3, `${name}: secondary text must be >= 3:1, got ${second.toFixed(2)}`)
  }

  // 禁止混搭：令牌块里不许拿宿主变量当颜色来源。
  assert.doesNotMatch(lightBlock, /--dsw-alias-/)
  assert.doesNotMatch(darkBlock, /--dsw-alias-/)

  // 主题：宿主标记优先，取不到退 prefers-color-scheme；没有自己的开关。
  assert.match(client, /html\[data-theme="dark"\] \.sn-root, body\[data-theme="dark"\] \.sn-root, \.dark \.sn-root/)
  assert.match(client, /@media \(prefers-color-scheme: dark\)/)

  // PDF 纸面不反色：画布区域只换底与边框，canvas 明确 filter:none。
  assert.match(client, /\.sn-pdf-scroll \{[^}]*background: var\(--sn-pdf-bg\)/)
  assert.match(client, /\.sn-pdf-scroll \{[^}]*border: 1px solid var\(--sn-line\)/)
  assert.match(client, /\.sn-pdf-scroll \[data-pdf-bitmap\] \{ filter: none; \}/)
  assert.doesNotMatch(client, /invert\(/)
})

test('the PDF reader scrolls by default and still pinches (t125)', () => {
  const viewer = client.slice(client.indexOf('function PdfViewer'), client.indexOf('function RenderRichText') > 0 ? client.indexOf('const miniBtn') : client.indexOf('const miniBtn'))

  // 默认滚动：所有页保留布局位置，画布由可见状态和页码决定。
  assert.match(viewer, /const \[mode, setMode\] = React\.useState\('scroll'\)/)
  // 模式切换保留页面和画布尺寸；翻页仅隐藏其他页，避免重建后回首页。
  assert.match(viewer, /for \(let n = 1; n <= pages; n \+= 1\) numbers\.push\(n\)/)
  assert.match(viewer, /key: number,\s*hidden: mode === 'paged' && number !== page/)
  assert.match(viewer, /onClick: togglePdfMode/)
  // 短 PDF 同样按实际视口和方向画位图，文字层独立保留邻页能力。
  assert.doesNotMatch(client, /PDF_EAGER_PAGES/)
  assert.match(client, /const PDF_NEAR_PAGE_RADIUS = 2/)
  assert.match(viewer, /Math\.abs\(number - page\) <= PDF_NEAR_PAGE_RADIUS/)
  assert.match(viewer, /rasterQueue\.setWindow\(foreground, aheadPages\)/)
  assert.match(viewer, /rasterSettled && \(visiblePages\.includes\(number\) \|\| aheadPages\.includes\(number\)\)/)
  // 顶部可切换（下滑 / 翻页），切换保持当前页（page state 不重置）。
  assert.match(viewer, /'data-pdf-mode': mode/)
  assert.match(viewer, /mode === 'scroll' \? 'readerContinuous' : 'readerSingle'/)
  assert.match(viewer, /mode === 'scroll' \? 'readerToSingle' : 'readerToContinuous'/)
  assert.equal(studyText('zh', 'readerToSingle'), '切换到单页阅读')
  assert.equal(studyText('zh', 'readerToContinuous'), '切换到连续阅读')
  // 滚动联动页码 + 输页码滚过去。
  assert.match(viewer, /onScroll: syncPageFromScroll/)
  assert.match(viewer, /scrollToPdfTarget\(element\)/)
  assert.match(viewer, /wrap\.scrollTop \+= target\.top - viewport\.top/)
  // 与缩放共存：普通滚轮不拦，ctrl 才缩放。
  assert.match(viewer, /if \(event\.ctrlKey !== true\) return/)
  assert.match(viewer, /Math\.exp\(-event\.deltaY \* 0\.01\)/)
})

test('the graph uses a vendored canvas with HTML titles and edge words (t128)', () => {
  assert.ok(fs.existsSync(path.resolve(ROOT, 'web', 'vendor', 'cytoscape', 'cytoscape.bundle.mjs')))
  assert.match(client, /import\(WEB_ASSET_BASE \+ 'vendor\/cytoscape\/cytoscape\.bundle\.mjs'\)/)
  assert.match(client, /\.sn-cy-title-text \{[^}]*-webkit-line-clamp: 3;/)
  assert.match(client, /addLabel\('sn-cy-title', String\(node\.label \?\? ''\), true\)/)
  assert.match(client, /addLabel\('sn-cy-region', region\.label, false, 'button'\)/)
  assert.match(client, /addLabel\('sn-cy-relation', latest\.current\.t\(type\)\)/)
  assert.match(client, /cy\.on\('tap', 'node\[noteId\]'/)
  const graph = clientCode.slice(clientCode.indexOf('function CytoscapeGraph'), clientCode.indexOf('function CodeEditor'))
  assert.doesNotMatch(graph, /label: ['"]data\(|\.style\(['"]label/)
  assert.equal([...graph.matchAll(/'target-arrow-shape'/g)].length, 1, 'only prerequisite edges have arrows')

  // 三色进 CSS 变量，深色各一档。
  for (const [name, light, dark] of [
    ['--sn-edge-prerequisite', '#2f6f5b', '#6fc4a6'],
    ['--sn-edge-derivation', '#8a5a00', '#e0a94a'],
    ['--sn-edge-related', '#5b6b8c', '#9db0d4'],
  ]) {
    assert.match(client, new RegExp(`${name}: ${light}`), `${name} light`)
    assert.match(client, new RegExp(`${name}: ${dark}`), `${name} dark`)
  }
})

test('only the active relation view shows the retained Cytoscape canvas (t129)', () => {
  assert.match(client, /lastRelationScene.current === null \? null : h\(\s*'div', \{ hidden: currentViewKind !== 'relations' \|\| nodes.length === 0 \},\s*h\(CytoscapeGraph,/)
  assert.match(client, /active: currentViewKind === 'relations' && nodes.length > 0/)
  assert.match(client, /shape: 'round-rectangle'/)
  // Region membership and geometry are tested with actual cards and regions
  // in relation-graph-layout.test.js, replacing the old compound syntax check.
  assert.match(client, /isRegion: true, width, height, \.\.\.regionShape\(region\)/)
  assert.match(client, /token\('--sn-edge-prerequisite'/)
  assert.match(client, /token\('--sn-edge-derivation'/)
  assert.match(client, /token\('--sn-edge-related'/)
})

test('the relation canvas preserves typed from/to edges until the engine adapter (t131)', () => {
  assert.match(client, /relationGraphEdges\(payload, nodes\)/)
  assert.match(client, /edges: shownEdges,/)
  assert.match(client, /for \(const \{ from, to, relation, kind \} of edges\)/)
  assert.match(client, /source: from, target: to, relation: type/)
  const start = client.indexOf('    function relationGraphEdges')
  const end = client.indexOf('    const GRAPH_LABELED_EDGES', start)
  const project = new Function(client.slice(start, end) + '; return relationGraphEdges')()
  const nodes = ['a', 'b', 'c'].map((noteId) => ({ kind: 'note', noteId, id: 'note:' + noteId }))
  const result = project({
    edges: [{ from: 'a', to: 'b', relation: 'prerequisite' }, { from: 'missing', to: 'c' }],
    hiddenEdges: [{ from: 'b', to: 'c', relation: 'related' }],
  }, nodes)
  assert.deepEqual(result, [
    { from: 'note:a', to: 'note:b', relation: 'prerequisite' },
    { from: 'note:b', to: 'note:c', relation: 'related' },
  ])
})

test('PPTX renders the extracted layout as-is (t132)', () => {
  // PDF已固定原版；PPTX仍默认版式，仅缺版式时可回退文字。
  // 旧共用开关契约随用户删除PDF重排入口而退出，保留默认与兜底断言。
  assert.match(client, /const \[pptxTextView, setPptxTextView\] = React.useState\(false\)/)
  assert.match(client, /setMaterial\(\{ id, format: kind, title:[^\n]+\n\s*setPptxTextView\(false\)/)
  assert.match(client, /: isPdf\s*\? h\(PdfViewer,/)
  assert.match(client, /const isPptx = format === 'pptx'/)
  // 原样分支：pptx → PptxPage；pptx 不再借 PDF 的 iframe/pdf.js。
  assert.match(client, /isPptx && !pptxTextView[\s\S]{0,240}h\(PptxPage, \{/)
  assert.match(client, /onReflow: \(\) => setPptxTextView\(true\)/)
  // 按 box 比例绝对定位 + 固定宽高比容器。
  assert.match(client, /left: `\$\{\(box\.x \?\? 0\) \* 100\}%`/)
  assert.match(client, /aspectRatio: flow \? undefined : String\(aspect\)/)
  assert.match(client, /const aspect = Number\(page\?\.size\?\.aspect\) > 0/)
  // 字号按 sizePt 换算且最小 10px；允许溢出。
  assert.match(client, /const PPTX_MIN_FONT_PX = 10/)
  assert.match(client, /Math\.max\(PPTX_MIN_FONT_PX, Math\.round\(pt \* 1\.333\)\)/)
  assert.match(client, /overflow: 'visible'/)
  // 层级：title 粗体、body 按 level 缩进、图片走图片路由。
  assert.match(client, /fontWeight: isTitle \|\| first\.bold === true \? 700 : 400/)
  assert.match(client, /paddingLeft: pptxLength\(\(isTitle \? 0 : 12\) \+ level \* 16\)/)
  assert.match(client, /fontSize: props\.flow \? undefined : pptxLength\(px\)/)
  assert.match(client, /\.sn-pptx-sheet \{[^}]*container-type: inline-size/)
  // 解析器的 picture.image 是压缩包部件名，不能请求并不存在的 /material/:id/image/。
  assert.match(client, /shape\.kind === 'picture'/)
  assert.match(client, /src: figure\.url, alt: figure\.caption/)
  assert.doesNotMatch(client, /\/image\/\$\{encodeURIComponent\(shape\.image\)\}/)
  // 空版式可见降级，不白屏。
  assert.match(client, /'data-pptx-empty': 'true'/)
  assert.match(client, /t\('slideNoLayout'\)/)
  assert.equal(studyText('zh', 'slideNoLayout'), '这一页没有版式数据')
})
