/**
 * 已删除词表（t75）——**纯数据**，不给生产代码引。
 *
 * 用户 2026-11-08 16:0x：「他怎么感觉没怎么检查，都是我查出来的」——两次都是**用户**
 * 发现「文档说删了、代码还在」（8 段上限、15 张上限）。所以把「删掉的东西」写成一张
 * 表，让 `test/dead-terms.test.js` 每次跑测试都 grep 一遍：**命中即红**。
 *
 * 规矩：
 * - 只登记**真的删掉了**的词（`grep` 在 `src/`、`client.js`、`web/`、`index.js` 里零命中）；
 * - 每条写清删除日期、对应提交号、为什么删、删掉后用什么替代；
 * - 历史记录（决策记录、设计稿的「入坟」段、evidence 脚本）可以在白名单里保留，
 *   但白名单是**逐条**的（file + term + 原因），不许整个目录一把过。
 *
 * @module study-notes/test/dead-terms
 */

/**
 * @typedef {{
 *   term: string,
 *   deletedAt: string,
 *   commit: string,
 *   why: string,
 *   replacedBy: string,
 * }} DeadTerm
 */

/** @type {DeadTerm[]} */
export const DEAD_TERMS = [
  ...['naturalDirection'].map(term => ({
    term, deletedAt: '2026-12-07', commit: '9db28f1',
    why: '反馈方向由关键词表猜，改成由模型结合上下文判断；该函数已删除。',
    replacedBy: '模型按上下文判断反馈属于哪一篇/是否长期反馈',
  })),
  ...['ReviewRating', 'data-review-grade', 'createReviewHandler', '/study-notes/review'].map(term => ({
    term, deletedAt: '2026-11-19', commit: 'd1d4fe3',
    why: '用户明确要求在复习对话里给评分选项，笔记详情无需单独的评分入口。',
    replacedBy: '对话查四档预览，用户明确评分后由原有工具记分',
  })),
  ...['collapseSameDay', 'doneToday', 'redoNoteIds', 'skippedToday', 'redoneToday'].map(term => ({
    term, deletedAt: '2026-11-15', commit: '0e265d3',
    why: '按日合并或过滤会吞掉日内真实复习，用户要求完整移除。',
    replacedBy: '按到期时间入队；明确更正仅替换对应的一次评分',
  })),
  ...['data-pdf-toggle', 'data-pdf-fallback', 'pdfSelectionHelp', 'reflowSelectionHelp'].map(term => ({
    term, deletedAt: '2026-11-14', commit: 'ad341ec',
    why: 'PDF直接原版选段，用户要求删除重排切换及常驻说明。',
    replacedBy: 'PDF原版阅读、加载失败重试；非PDF文字阅读保留',
  })),
  {
    term: 'data-note-addendum',
    deletedAt: '2026-11-10',
    commit: 'a670c2e',
    why: '笔记读写统一为一篇正文，旧文字随 v12 合并。',
    replacedBy: '原有正文编辑器',
  },
  {
    term: 'data-note-history',
    deletedAt: '2026-11-10',
    commit: 'a670c2e',
    why: '笔记页去掉常驻修订历史入口。',
    replacedBy: '保存结果提示',
  },
  {
    term: 'MAX_DELETE_NOTES',
    deletedAt: '2026-11-08',
    commit: 't121',
    why: '删 note 的批量上限被删：用户口径是「不设上限」——安全阀是「先把每一张标题都列出来，你点头」，不是数字。'
      + '数字拦下 51 张那次反而让人以为「只能删 50」。',
    replacedBy: '确认阶段列出全部标题 + 合计影响（`src/tools/note-delete.js`），不设张数上限',
  },
  {
    term: 'MAX_SEGMENTS',
    deletedAt: '2026-11-08',
    commit: 't53',
    why: '多段选区的段数上限被删：用户口径是「不设上限，超过只软提示」。常量留着就是在代码里承认还有个上限。',
    replacedBy: '不设上限；到量只换提示文案（`client.js` 的「当前 N 段」）',
  },
  {
    term: 'MAX_REGION_DEPTH',
    deletedAt: '2026-11-08',
    commit: 't47',
    why: '标签分区图的层级上限被删：深度由标签自身的层级决定，没有「太深了不收」这回事。',
    replacedBy: '按标签层级自然展开（`src/tag-regions.js`）',
  },
  {
    term: 'defaultView',
    deletedAt: '2026-11-08',
    commit: 't44',
    why: '图谱的「默认视图」字段被删：视图由当前 scope 决定，不存在一个要服务端指定的默认值。',
    replacedBy: '按 scope 取视图（`src/graph-route.js` 的 `views`）',
  },
  {
    term: '整节加入',
    deletedAt: '2026-11-08',
    commit: 't53',
    why: '阅读页「按节一键加区」按钮与它的后端链路（`range-add`）整体删除：一个动作能解决就不加第二个入口。',
    replacedBy: '划选；或用「说一句」让模型按 range 定位',
  },
  {
    term: '整页加入',
    deletedAt: '2026-11-08',
    commit: 't53',
    why: '同上的「按页加区」按钮：划选本来就能框住任何一段，多一个按钮只是同一件事的第二种说法。',
    replacedBy: '划选；或用「说一句」让模型按 range 定位',
  },
  {
    term: 'staleOlderSets',
    deletedAt: '2026-11-08',
    commit: 't72',
    why: '出题返回里的「另有 N 轮旧题」计数被删：旧题好不好由用户说，程序不替用户判断。',
    replacedBy: '不统计；旧题原样保留，要删/要重出由用户发起',
  },
  {
    term: 'DEFAULT_DAILY_CAP',
    deletedAt: '2026-11-08',
    commit: 't74',
    why: '每日上限 15 是编出来的数（AGENTS.md 第二条）：用户 2026-11-08 定「截流不需要管」。删掉后复习队列到期多少列多少。',
    replacedBy: '不设上限；只有调用方显式给 limit 才会少给，并报 truncated',
  },
  {
    term: 'THROTTLE_FACTOR',
    deletedAt: '2026-11-08',
    commit: 't74',
    why: '连错减半的系数 0.5 同样没有出处：程序不该因为用户答错几次就少给东西。',
    replacedBy: '连错次数仍上报（历史事实），但不再影响列多少',
  },
  {
    term: 'LAPSE_THRESHOLD',
    deletedAt: '2026-11-08',
    commit: 't74',
    why: '触发减半的连错阈值，与 THROTTLE_FACTOR 一起删。',
    replacedBy: '无（不再有自动降压）',
  },
  {
    term: 'MAX_PER_NOTE_PER_DAY',
    deletedAt: '2026-11-08',
    commit: 't74',
    why: '不允许为单张笔记规定每天最多一次；2026-11-15连按日过滤一并移除。',
    replacedBy: '只按当前到期时间入队，日内再次到期仍可复习',
  },
  {
    term: 'READING_CARDS_REFERENCE_PER_DAY',
    deletedAt: '2026-11-08',
    commit: 't74',
    why: '翻卡参考量（50/天）只是给每日上限找借口的参照，上限删了它就没人用了。',
    replacedBy: '无（没有上限就不需要参照量）',
  },
  {
    term: 'CARRY_OVER_MULTIPLIES',
    deletedAt: '2026-11-08',
    commit: 't74',
    why: '「顺延是否翻倍」的开关常量：没有上限就没有翻倍这回事，开关也随之删除。',
    replacedBy: 'carryOver 只把未完成清单原样递过去',
  },
  {
    term: '可能过期',
    deletedAt: '2026-11-08',
    commit: 't72',
    why: '「旧题自动标可能过期」整套删除（用户 2026-11-08：「用户觉得不行直接按用户的来就行」）。'
      + 'STALE_LABEL / countStaleSets / staleCount / staleQuizzes 随之全部删除——程序不再给旧题贴任何状态。',
    replacedBy: '旧题原样保留、不贴状态；用户要删（软删）或要重出时自己说',
  },
]

/**
 * 任务书点名、但**核过之后发现并没有删干净**的词。
 *
 * 这些不进口守卫（否则守卫第一天就是红的、第二天大家就开始加豁免），但必须留在这里，
 * 因为「以为删了、其实还在」本身就是用户抱怨的那类问题。每条都带现场证据。
 *
 * @type {{ term: string, where: string, note: string }[]}
 */
export const VERIFIED_STILL_LIVE = [
  {
    term: 'NOTE_INDEX_LIMIT',
    where: 'client.js:53（=500）与 `test/ui-contract.test.js` 的正向断言',
    note: '客户端仍是 500（t67 只把服务端的上限按「显示多少报多少」修好，界面侧改成走 `?query=` 是另一张票）。现在把它当死词会让守卫误报。',
  },
  {
    term: '章节图',
    where: 'src/graph-views.js、src/graph-route.js、src/graph-layout.js、client.js 的注释',
    note: '作为**独立视图**确实已删（章节并入分区图的维度），但这个词仍在注释里用来说「现在那个分区视图」；没有代码标识符叫它。只能作为文档口径问题处理，不能当代码死词。',
  },
]

/**
 * 白名单：历史记录里允许出现旧词。**逐条**，每条一个原因；不许按目录一把过。
 *
 * @type {{ file: string, term: string, why: string }[]}
 */
export const ALLOWED = [
  ...['doneToday', 'redoNoteIds', 'skippedToday', 'redoneToday'].map(term => ({
    file: 'scripts/tool-call-record.json', term,
    why: '既有历史工具调用证据，且为他人在途修改；不改写旧调用结果。',
  })),
  {
    file: 'test/segments.test.js',
    term: 'MAX_SEGMENTS',
    why: '反向断言：这条测试正是「旧上限不许再出现」的守卫，它必须写出这个词才能断言零命中。',
  },
  {
    file: 'test/ui-contract.test.js',
    term: 'MAX_SEGMENTS',
    why: '同上：`assert.doesNotMatch(client, /MAX_SEGMENTS/)`。',
  },
  {
    file: 'test/ui-contract.test.js',
    term: '整节加入',
    why: '反向断言：列出「阅读页里不该再出现的短语」，作为删除后的回归守卫。',
  },
  {
    file: 'test/ui-contract.test.js',
    term: '整页加入',
    why: '反向断言：把「阅读页不该再出现的短语」列成数组逐个断言零命中，属删除后的回归守卫。',
  },
  {
    file: 'test/tag-regions.test.js',
    term: 'MAX_REGION_DEPTH',
    why: '历史注释：说明旧常量与 `too-deep` 分支已删，读代码的人不会再去找它。',
  },
  {
    file: 'test/tag-grouping-multitag.test.js',
    term: 'MAX_REGION_DEPTH',
    why: '同上（文件头注释里的「层数不设上限」说明）。',
  },
  {
    file: 'test/ui-contract.test.js',
    term: 'defaultView',
    why: '反向断言：`assert.doesNotMatch(client, /current ?? data.defaultView/)`。',
  },
  {
    file: 'test/fold.test.js',
    term: 'defaultView',
    why: '同上（折叠视图那条回归）。',
  },
  {
    file: 'test/graph-scope.test.js',
    term: 'defaultView',
    why: '同名的**局部变量**（`const defaultView = await call(...)`）：它调的是「默认 scope」，不是被删的服务端字段。',
  },
  {
    file: 'scripts/evidence-multi-segment.mjs',
    term: '整页加入',
    why: '证据脚本：它录的正是 t25 当时那两个按钮，属历史证据，不是现役代码路径。',
  },
  {
    file: 'scripts/evidence-multi-segment.mjs',
    term: '整节加入',
    why: '同上（同一份 t25 证据脚本里录的另一个按钮）。',
  },
  {
    file: 'scripts/evidence-archive.mjs',
    term: '整页加入',
    why: '证据脚本的注释：说明 t53 之后阅读页**没有**这两个按钮。',
  },
  {
    file: 'docs/学习笔记插件-决策记录-20261108.md',
    term: '整节加入',
    why: '决策记录是历史账本：它必须留着当时「四种入口」的原话，删掉就说不清为什么后来砍了。',
  },
  {
    file: 'docs/学习笔记插件-决策记录-20261108.md',
    term: '整页加入',
    why: '决策记录第 9 行原文保留「整节 / 整页加入」这条历史决定，属账本，不改写。',
  },
  {
    file: 'docs/学习笔记插件-功能总表-20261108.md',
    term: '整节加入',
    why: '功能总表的「入坟」段：记「删了什么 / 为什么 / 替代」，是用户的入坟要求本身。',
  },
  {
    file: 'docs/学习笔记插件-功能总表-20261108.md',
    term: '整页加入',
    why: '功能总表的「入坟」段要求写清「删了什么 / 为什么 / 替代」，所以旧名字必须出现。',
  },
  {
    file: 'docs/学习笔记插件-文档巡查-20261108.md',
    term: '整节加入',
    why: '巡查记录：写的是「当时查过、确认已删」，属历史。',
  },
  {
    file: 'docs/学习笔记插件-文档巡查-20261108.md',
    term: '整页加入',
    why: '巡查记录里的历史取证段落（当时 grep 过阅读页的两个按钮），属历史。',
  },
  {
    file: 'docs/学习笔记插件-对抗检查清单-20261108.md',
    term: '整节加入',
    why: '反例清单：「整节加入」曾被当成「文档说有、代码没有」的典型例子，必须留名。',
  },
  {
    file: 'docs/学习笔记插件-设计稿-20261108.md',
    term: '整页加入',
    why: '设计稿的历史段落：原文里的入口描述保留，正文别处已注明 t53 删除。',
  },
  {
    file: 'docs/学习笔记插件-统一口径-20261108.md',
    term: '整页加入',
    why: '口径文档的历史条目：记录统一口径当时怎么写，后记里标了删除。',
  },
  {
    file: 'docs/学习笔记插件-决策记录-20261108.md',
    term: 'MAX_SEGMENTS',
    why: '决策记录第 8 行与第 107 行是「撤掉上限」这条决定的原文与更正，删掉就说不清为什么要删。',
  },
  {
    file: 'docs/学习笔记插件-文档巡查-20261108.md',
    term: 'MAX_SEGMENTS',
    why: '巡查记录里留下的是当时的取证命令（`grep … MAX_SEGMENTS …` 结果为 0），属历史证据。',
  },
  {
    file: 'README.md',
    term: '整页加入',
    why: 'README 引用的那句用户原话（「整节/整页加入感觉怪怪的」）是删除的依据，属历史引用。',
  },
  {
    file: 'docs/学习笔记插件-功能总表-20261108.md',
    term: '可能过期',
    why: '功能总表的历史行：记的是「当时没给这个判定写用例」这个缺口，属历史事实；t72 已把这套判定整体删掉。',
  },
  {
    file: 'docs/学习笔记插件-设计稿-20261108.md',
    term: '可能过期',
    why: '设计稿原文（§6）：「改了 note，之前基于它的题标…不删旧题」。这是被 t72 推翻的历史设计，删了原文就说不清为什么改。',
  },
  {
    file: 'docs/学习笔记插件-文档巡查-20261108.md',
    term: 'DEFAULT_DAILY_CAP',
    why: '巡查记录里留下的是当时的取证命令与读数（"schedule.js 定义了每日上限"），属历史证据；t74 已把这三个常量删掉。',
  },
  {
    file: 'docs/学习笔记插件-文档巡查-20261108.md',
    term: 'THROTTLE_FACTOR',
    why: '同上：巡查记录里的历史取证（当时 `schedule.js` 里有这个系数），t74 已删。',
  },
  {
    file: 'docs/学习笔记插件-文档巡查-20261108.md',
    term: 'LAPSE_THRESHOLD',
    why: '同上：巡查记录里保留的是当时那条 grep 取证，属历史证据；t74 已把这个连错阈值删掉。',
  },
  {
    file: 'README.md',
    term: 'defaultView',
    why: '**这是 t75 扫描发现的一处文档过期**：README 仍写着 `graphPayload(db)` 会多返回 `defaultView`，实际已不返回。'
      + '本任务写域是 test/，不能改 README——先在这里留档，等文档单修掉再删这条白名单。',
  },
]

/** 扫描哪些文件：生产代码、文档、测试。**不看** evidence 二进制与大目录。 */
export const SCAN_ROOTS = [
  { dir: 'src', extensions: ['.js', '.mjs', '.json'] },
  { dir: 'web', extensions: ['.html', '.js', '.css'] },
  { dir: 'skills', extensions: ['.md'] },
  { dir: 'scripts', extensions: ['.mjs', '.js', '.json'] },
  { dir: 'test', extensions: ['.js', '.mjs', '.json'] },
  { dir: '.', files: ['index.js', 'client.js', 'README.md', 'COUPLING.md', 'package.json', 'cordis.patch.yml'] },
  { dir: '../../docs', extensions: ['.md'], prefix: 'docs/' },
]

/** 这份守卫自己的数据文件必须豁免（它逐字列着每个死词）。 */
export const SELF_FILES = ['test/dead-terms.mjs', 'test/dead-terms.test.js']
