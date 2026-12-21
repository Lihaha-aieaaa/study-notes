/**
 * The coupling graph: which module imports which, and which layer each module
 * belongs to — the single analysis both the report script and the guard test use.
 *
 * ## Why this file exists (t33)
 *
 * The user's rule (2026-11-08): **every coupling must be registered; an
 * unregistered coupling must not exist.** The rule doc
 * (`docs/学习笔记插件-耦合登记规则-20261108.md`) defines five layers, allows
 * downward imports, and requires same-layer and upward imports to be written down
 * with a reason and a removal condition.
 *
 * Automating that needs one authoritative graph. Both
 * `scripts/coupling-report.mjs` (which writes `COUPLING.md`) and
 * `test/coupling.test.js` (which fails the build) call into this module, so the
 * document and the check can never disagree about what the graph is.
 *
 * ## Fail-closed on layers
 *
 * A module whose layer cannot be decided is an error, not a default: silently
 * filing a new file under "L1" is exactly how an unregistered upward import would
 * sneak in. `assignLayer()` throws with the full list of unassigned modules.
 *
 * @module study-notes/scripts/coupling-graph
 */
import fs from 'node:fs'
import path from 'node:path'

/** The five layers, high to low. */
export const LAYERS = Object.freeze({
  5: 'L5 装配',
  4: 'L4 工具',
  3: 'L3 接口与呈现',
  2: 'L2 摄取',
  1: 'L1 数据',
})

/**
 * Root files and path prefixes, in order. Each entry says which layer and *why*
 * the rule exists, so a rejected module message can explain itself.
 */
const PATH_RULES = Object.freeze([
  { match: (rel) => rel === 'index.js', layer: 5, why: '根 index.js 只做装配（半边注册、路由挂载、工具注册）' },
  { match: (rel) => rel === 'client.js', layer: 5, why: '浏览器半边只做装配（槽位/标签页注册），不含业务逻辑' },
  { match: (rel) => rel.startsWith('src/tools/'), layer: 4, why: 'src/tools/** 是给模型调的入口' },
  { match: (rel) => rel.startsWith('src/ingest/'), layer: 2, why: 'src/ingest/** 读文件、抽字抽图' },
  { match: (rel) => /^src\/[^/]*-route\.js$/.test(rel), layer: 3, why: '*-route.js 是 HTTP 接口' },
])

/**
 * The remaining root modules, assigned one by one.
 *
 * Every entry is a decision, not a guess: "this file reads files / parses text" →
 * L2, "this file shapes JSON/HTML for a caller" → L3, "this file stores or
 * computes" → L1.
 */
const EXPLICIT_LAYERS = Object.freeze({
  // L3 — interface & presentation
  'src/reader.js': [3, '阅读页与路由的总装：把各路由挂到一条路径前缀下'],
  'src/note-page.js': [3, '笔记页渲染（HTML）'],
  'src/material-api.js': [3, '把摄取结果投影成 HTTP/工具要的 JSON 形状'],
  'src/graph-views.js': [3, '图谱的三种视图渲染'],
  'src/graph-layout.js': [3, '图谱布局算法（只服务渲染）'],
  'src/graph-selection.js': [3, '图谱选区状态（界面状态，不是数据）'],
  'src/templates.js': [3, '三个教学模板的 GenUI spec（呈现）'],
  'src/figure-cards.js': [3, 'note 的图 → GenUI 图卡（呈现）'],
  'src/http.js': [3, 'HTTP 响应helpers——它直接碰 HTTP，所以不能算 L1'],
  'src/pipeline.js': [3, '用例编排：摄取 → 切 note → 连图谱，被工具层调用'],
  // L2 — ingest & content derivation
  'src/figures.js': [2, '图编号审计：读摄取产物'],
  'src/export-md.js': [2, '只读导出：把 note 渲染成 Obsidian 可读的 .md（内容派生，不写库）'],
  'src/questions.js': [2, '题目作为可寻址实体：稳定 id、双向链接、清单现算（读 quiz_sets 的卡片，不写库）'],
  'src/gc.js': [1, '资源回收：无引用文件清理 + 闲置定时（只读库、只删数据目录里的孤儿文件）'],
  'src/fire.js': [2, '依据点选的实际覆盖生成复习建议，只读排期，复用笔记事件'],
  'src/study-links.js': [2, '只读跨课候选与合考分项检查，不调度、不评分'],
  'src/study-mode.js': [2, '学习模式：按会话的开关状态 + 四篇 skill 骨架与学科口径的拼装（只读 skills/，不写库）'],
  'src/skill-change-notice.js': [3, 'DSH 工具执行后的技能修改回执，复用现用篇目与学科组'],
  'src/study-mode-route.js': [3, '学习模式的 HTTP 面：读/写本会话开关，返回字数与截断读数'],
  'src/figure-warning.js': [2, '图编号告警文案与过期措辞的检测规则：摄取层的审计文案由它产出，工具层与摄取层都向下取（t36 从 src/tools/ 移出，消掉 L2→L4 的向上依赖）'],
  'src/assets.js': [2, '资产目录与图引用（摄取把图落到这里）'],
  'src/gloss.js': [2, '从同页文字派生图注（内容派生，不碰 HTTP）'],
  'src/outline.js': [2, '从已抽取的页面解析书→章→节（内容派生）'],
  // L1 — data & algorithms
  'web/text-search.js': [1, '宿主与浏览器共享的纯文本匹配与偏移计算，不访问DOM或宿主'],
  'src/db.js': [1, '库与 schema'],
  'src/explanation-feedback.js': [1, '学习反馈和逐条技能规则的独立本地记录库'],
  'src/notes.js': [1, 'note 读写'],
  'src/quote-locate.js': [1, '纯引文定位与页内段落编号'],
  'src/order.js': [1, '阅读顺序算法'],
  'src/revisions.js': [1, 'note 版本历史'],
  'src/quizzes.js': [1, '题库数据'],
  'src/figure-ref.js': [1, '图引用格式与 URL 编码，纯字符串约定'],
  'src/selections.js': [1, '选区存储（内存数据）'],
  'src/review-log.js': [1, '复习流水与参数版本'],
  'src/fsrs.js': [1, 'FSRS 纯函数'],
  'src/vendor/fsrs/fsrs7.js': [1, '上游 FSRS-7 计算模型'],
  'src/schedule.js': [1, '每日队列与默认值'],
  'src/graph.js': [1, 'note 图谱的边（数据）'],
  'src/graph-edges.js': [1, '边的关系类型/依据/批次（数据层）：typed edge 的写入口与可撤销的 op 日志'],
  'src/usage.js': [1, '宿主 token 用量投影（数据）'],
  'src/paths.js': [1, '文件系统路径布局（基础设施）'],
})

/** Files the graph covers. */
const ROOTS = Object.freeze(['index.js', 'client.js', 'web/text-search.js'])
const SRC_DIR = 'src'

/**
 * Every module in the graph, as POSIX paths relative to the plugin root.
 *
 * @param {string} pluginRoot
 * @returns {string[]}
 */
export function collectModules(pluginRoot) {
  const modules = []
  for (const file of ROOTS) {
    if (fs.existsSync(path.join(pluginRoot, file))) modules.push(file)
  }
  const walk = (relative) => {
    const absolute = path.join(pluginRoot, relative)
    if (!fs.existsSync(absolute)) return
    if (fs.statSync(absolute).isDirectory()) {
      for (const entry of fs.readdirSync(absolute).sort()) {
        if (entry.startsWith('.') || entry === 'node_modules') continue
        walk(`${relative}/${entry}`)
      }
      return
    }
    if (relative.endsWith('.js')) modules.push(relative)
  }
  walk(SRC_DIR)
  return modules.sort()
}

/**
 * Which layer a module belongs to. Throws when the answer is unknown.
 *
 * @param {string} relative
 * @returns {{ layer: number, why: string }}
 */
export function assignLayer(relative) {
  for (const rule of PATH_RULES) {
    if (rule.match(relative)) return { layer: rule.layer, why: rule.why }
  }
  const explicit = EXPLICIT_LAYERS[relative]
  if (explicit !== undefined) return { layer: explicit[0], why: explicit[1] }
  throw new Error(
    `耦合登记：不知道 ${relative} 属于哪一层。规则文件定义了五层，新文件必须先在 `
    + 'scripts/coupling-graph.mjs 的 EXPLICIT_LAYERS 里归层——不允许默认塞进某一层。',
  )
}

/**
 * Static import specifiers of one source text (relative only).
 *
 * Covers `import x from '…'`, `import '…'`, `import('…')`, `require('…')`,
 * `export … from '…'`. Package/builtin specifiers are ignored: this graph is
 * about the plugin's own modules.
 *
 * @param {string} source
 * @returns {string[]}
 */
export function extractSpecifiers(source) {
  const specs = []
  const pattern = /(?:\bfrom\s*|\bimport\s*|\bimport\s*\(\s*|\brequire\s*\(\s*)['"](\.[^'"]+)['"]/g
  for (const match of String(source ?? '').matchAll(pattern)) {
    specs.push(match[1])
  }
  return [...new Set(specs)]
}

/**
 * Resolve a relative specifier to a module path in the graph.
 *
 * @param {string} fromRelative
 * @param {string} specifier
 * @param {Set<string>} modules
 * @returns {string|null} null when the specifier is not one of our modules.
 */
export function resolveSpecifier(fromRelative, specifier, modules) {
  const base = path.posix.dirname(fromRelative)
  const joined = path.posix.normalize(path.posix.join(base, specifier))
  const candidates = [joined, `${joined}.js`, path.posix.join(joined, 'index.js')]
  for (const candidate of candidates) {
    if (modules.has(candidate)) return candidate
  }
  return null
}

/**
 * The whole graph: modules, layers, edges.
 *
 * @param {string} pluginRoot
 * @returns {{
 *   modules: { path: string, layer: number, layerName: string, why: string }[],
 *   edges: { from: string, to: string, fromLayer: number, toLayer: number, direction: 'down'|'same'|'up' }[],
 *   dangling: { from: string, specifier: string }[],
 * }}
 */
export function buildGraph(pluginRoot) {
  const paths = collectModules(pluginRoot)
  const moduleSet = new Set(paths)
  const modules = paths.map((relative) => {
    const { layer, why } = assignLayer(relative)
    return { path: relative, layer, layerName: LAYERS[layer], why }
  })
  const layerOf = new Map(modules.map((entry) => [entry.path, entry.layer]))

  const edges = []
  const dangling = []
  for (const relative of paths) {
    const source = fs.readFileSync(path.join(pluginRoot, relative), 'utf8')
    for (const specifier of extractSpecifiers(source)) {
      const target = resolveSpecifier(relative, specifier, moduleSet)
      if (target === null) {
        dangling.push({ from: relative, specifier })
        continue
      }
      const fromLayer = layerOf.get(relative)
      const toLayer = layerOf.get(target)
      edges.push({
        from: relative,
        to: target,
        fromLayer,
        toLayer,
        direction: directionOf(fromLayer, toLayer),
      })
    }
  }
  edges.sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to))
  return { modules, edges, dangling }
}

/**
 * @param {number} fromLayer
 * @param {number} toLayer
 * @returns {'down'|'same'|'up'}
 */
export function directionOf(fromLayer, toLayer) {
  if (fromLayer > toLayer) return 'down'
  if (fromLayer === toLayer) return 'same'
  return 'up'
}

/**
 * Strongly connected components with more than one module, plus self-loops.
 *
 * Tarjan, iterative — no recursion limit worries, and deterministic because the
 * node and edge order are sorted by `buildGraph`.
 *
 * @param {{ from: string, to: string }[]} edges
 * @param {string[]} modules
 * @returns {string[][]} One sorted cycle per component.
 */
export function findCycles(edges, modules) {
  const adjacency = new Map(modules.map((module) => [module, []]))
  const selfLoops = []
  for (const edge of edges) {
    if (edge.from === edge.to) {
      selfLoops.push([edge.from])
      continue
    }
    adjacency.get(edge.from)?.push(edge.to)
  }
  for (const list of adjacency.values()) list.sort()

  let index = 0
  const indices = new Map()
  const lowlink = new Map()
  const onStack = new Set()
  const stack = []
  const components = []

  for (const start of modules) {
    if (indices.has(start)) continue
    const work = [{ node: start, next: 0 }]
    while (work.length > 0) {
      const frame = work[work.length - 1]
      const { node } = frame
      if (frame.next === 0) {
        indices.set(node, index)
        lowlink.set(node, index)
        index += 1
        stack.push(node)
        onStack.add(node)
      }
      const neighbours = adjacency.get(node) ?? []
      if (frame.next < neighbours.length) {
        const next = neighbours[frame.next]
        frame.next += 1
        if (!indices.has(next)) {
          work.push({ node: next, next: 0 })
        } else if (onStack.has(next)) {
          lowlink.set(node, Math.min(lowlink.get(node), indices.get(next)))
        }
        continue
      }
      work.pop()
      if (work.length > 0) {
        const parent = work[work.length - 1].node
        lowlink.set(parent, Math.min(lowlink.get(parent), lowlink.get(node)))
      }
      if (lowlink.get(node) === indices.get(node)) {
        const component = []
        for (;;) {
          const member = stack.pop()
          onStack.delete(member)
          component.push(member)
          if (member === node) break
        }
        if (component.length > 1) components.push(component.sort())
      }
    }
  }
  return [...components, ...selfLoops].sort((a, b) => a.join('>').localeCompare(b.join('>')))
}

/** Machine section markers. */
export const MACHINE_BEGIN = '<!-- coupling:machine:begin（由 scripts/coupling-report.mjs 生成，请勿手改）-->'
export const MACHINE_END = '<!-- coupling:machine:end -->'
export const MANUAL_BEGIN = '<!-- coupling:manual:begin -->'
export const MANUAL_END = '<!-- coupling:manual:end -->'

/**
 * The machine section, byte-stable for the same graph.
 *
 * @param {ReturnType<typeof buildGraph>} graph
 * @param {{ sameLayer: number, upward: number, cycles: number }} counts
 * @returns {string}
 */
export function machineBlock(graph, counts) {
  const lines = [MACHINE_BEGIN, '']
  lines.push(`模块 ${graph.modules.length} · 依赖边 ${graph.edges.length} · 同层 ${counts.sameLayer} · 向上 ${counts.upward} · 环 ${counts.cycles}`)
  lines.push('')
  lines.push('| from | to | 层级 | 方向 |')
  lines.push('|---|---|---|---|')
  for (const edge of graph.edges) {
    lines.push(`| ${edge.from} | ${edge.to} | ${LAYERS[edge.fromLayer]} → ${LAYERS[edge.toLayer]} | ${edge.direction} |`)
  }
  lines.push('')
  lines.push(MACHINE_END)
  return lines.join('\n')
}

/**
 * Edges claimed by an existing machine section.
 *
 * @param {string} markdown
 * @returns {{ from: string, to: string, direction: string }[]}
 */
export function parseMachineBlock(markdown) {
  const text = String(markdown ?? '')
  const start = text.indexOf(MACHINE_BEGIN)
  const end = text.indexOf(MACHINE_END)
  if (start < 0 || end < 0 || end < start) return []
  const body = text.slice(start + MACHINE_BEGIN.length, end)
  const edges = []
  for (const line of body.split('\n')) {
    const match = /^\|\s*([^|]+?)\s*\|\s*([^|]+?)\s*\|\s*([^|]+?)\s*\|\s*(down|same|up)\s*\|\s*$/.exec(line)
    if (!match) continue
    edges.push({ from: match[1], to: match[2], layers: match[3], direction: match[4] })
  }
  return edges
}

/**
 * Manual rows: `| 从 | 到 | 类型 | 为什么 | 什么条件下可以删掉 |`.
 *
 * Cell values may be glob patterns (`*` = one path segment, `**` = any).
 *
 * @param {string} markdown
 * @returns {{ from: string, to: string, type: string, why: string, removal: string, line: number }[]}
 */
export function parseManualTable(markdown) {
  const text = String(markdown ?? '')
  const start = text.indexOf(MANUAL_BEGIN)
  const end = text.indexOf(MANUAL_END)
  if (start < 0 || end < 0 || end < start) return []
  const body = text.slice(start + MANUAL_BEGIN.length, end)
  const rows = []
  let lineNumber = text.slice(0, start).split('\n').length
  for (const line of body.split('\n')) {
    lineNumber += 1
    if (!line.trim().startsWith('|')) continue
    // Cells may be wrapped in backticks for readability; the path is what matters.
    const cells = line.split('|').slice(1, -1)
      .map((cell) => cell.trim().replace(/^`+|`+$/g, '').replace(/^\*+|\*+$/g, '').trim())
    if (cells.length < 5) continue
    if (cells.every((cell) => /^:?-{2,}:?$/.test(cell))) continue
    if (cells[0] === '从' && cells[2] === '类型') continue
    rows.push({ from: cells[0], to: cells[1], type: cells[2], why: cells[3], removal: cells[4], line: lineNumber })
  }
  return rows
}

/**
 * Glob match over module paths: `*` is one segment, `**` is any number.
 *
 * @param {string} pattern
 * @param {string} value
 * @returns {boolean}
 */
export function matchesPattern(pattern, value) {
  if (pattern === value) return true
  const escaped = pattern
    .split('**')
    .map((part) => part
      .split('*')
      .map((chunk) => chunk.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
      .join('[^/]*'))
    .join('.*')
  return new RegExp(`^${escaped}$`).test(value)
}

/**
 * The four judgments, as data — the test turns these into assertions.
 *
 * @param {ReturnType<typeof buildGraph>} graph
 * @param {ReturnType<typeof parseManualTable>} manual
 * @returns {{
 *   sameLayer: { from: string, to: string }[],
 *   upward: { from: string, to: string }[],
 *   cycles: string[][],
 *   unregisteredSameLayer: { from: string, to: string }[],
 *   unregisteredUpward: { from: string, to: string }[],
 *   staleRows: { from: string, to: string, type: string }[],
 *   vagueRows: { from: string, to: string, why: string }[],
 * }}
 */
export function audit(graph, manual) {
  const sameLayer = graph.edges.filter((edge) => edge.direction === 'same')
  const upward = graph.edges.filter((edge) => edge.direction === 'up')
  const cycles = findCycles(graph.edges, graph.modules.map((module) => module.path))

  const rowCovers = (row, edge) => matchesPattern(row.from, edge.from) && matchesPattern(row.to, edge.to)
  const covering = (edge, type) => manual.some((row) => row.type === type && rowCovers(row, edge))

  const unregisteredSameLayer = sameLayer.filter((edge) => !covering(edge, '同层'))
  const unregisteredUpward = upward.filter((edge) => !covering(edge, '向上例外'))

  // A row that no longer covers a real edge of its type is documentation debt.
  const staleRows = manual.filter((row) => {
    const pool = row.type === '向上例外' ? upward : sameLayer
    return !pool.some((edge) => rowCovers(row, edge))
  })

  // "为了复用" is not a reason — a row must say what breaks and when it can go.
  const vagueRows = manual.filter((row) => {
    const why = row.why.replace(/[，。,.!！\s]/g, '')
    return why.length < 12 || /^(为了复用|复用|因为需要|方便复用)$/.test(why)
  })

  return { sameLayer, upward, cycles, unregisteredSameLayer, unregisteredUpward, staleRows, vagueRows }
}
