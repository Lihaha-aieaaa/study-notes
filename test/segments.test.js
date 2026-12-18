/**
 * Multi-segment selection: the pure rules, exercised in Node.
 *
 * `client.js` is a browser module (it registers through
 * `window.__ModuleLoader__`), so the rules the feature turns on are kept in one
 * marked block — `// #segments:begin` … `// #segments:end` — and this test
 * extracts **that exact text** from the shipped file and evaluates it. Nothing
 * is copied into the test: if the block moves or changes shape, this fails.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'

const ROOT = path.resolve(import.meta.dirname, '..')
const source = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8')

const begin = source.indexOf('// #segments:begin')
const end = source.indexOf('// #segments:end')
assert.ok(begin !== -1 && end > begin, 'client.js must keep the marked #segments block')

/** Evaluate the marked block and hand back its functions. */
const rules = (() => {
  const block = source.slice(source.indexOf('\n', begin) + 1, end)
  const factory = new Function(
    `${block}\nreturn { SEGMENT_HINT_COUNT, segmentWhere, excerptDraft, ARCHIVE_TAG, isArchived, filterArchived, segmentsAfterSelectionClear }`,
  )
  return factory()
})()

test('there is no segment cap any more — only a soft hint threshold', () => {
  // 2026-11-08: 「这个上限也是没事强加」 — the cap is gone.
  assert.doesNotMatch(source, /MAX_SEGMENTS/)
  assert.equal(rules.SEGMENT_HINT_COUNT, 8)
  // The hint never refuses or drops a segment.
  assert.doesNotMatch(source, /return \{ ok: false, count: state\.reader\.segments\.length/)
  assert.match(source, /当前 \$\{segments\.length\} 段/)
})

test('an empty selection adds nothing to the draft', () => {
  assert.equal(rules.excerptDraft([]), '')
})

test('selected passages add only their sources, pages and quoted text', () => {
  const draft = rules.excerptDraft([
    { text: '甲段原文\n下一行', title: '讲义甲', page: 42, pageEnd: 43, selectionId: 's-aaaa' },
    { text: '乙段原文', title: '讲义乙', page: 7, pageEnd: 7, selectionId: 's-bbbb' },
    { text: '无页码的段落', title: '读书记录', page: null },
  ])
  assert.equal(draft, [
    '讲义甲 · P.42–43\n> 甲段原文\n> 下一行',
    '讲义乙 · P.7\n> 乙段原文',
    '读书记录\n> 无页码的段落',
  ].join('\n\n'))
})

test('a selection on an unnamed page has no invented source or page number', () => {
  assert.equal(rules.excerptDraft([{ text: '原文' }]), '> 原文')
})

test('the chip label keeps the page and the paragraph count', () => {
  assert.equal(rules.segmentWhere({ page: 42, blocks: 1 }), 'P.42 · 1 段')
  assert.equal(rules.segmentWhere({ page: null, blocks: 3 }), '3 段')
})

test('archive is a tag, and the list filter is the only thing that hides it', () => {
  const archived = { id: 'a', tags: ['已归档', '数学'] }
  const live = { id: 'b', tags: ['数学'] }
  const untagged = { id: 'c' }
  assert.equal(rules.ARCHIVE_TAG, '已归档')
  assert.equal(rules.isArchived(archived), true)
  assert.equal(rules.isArchived(live), false)
  assert.equal(rules.isArchived(untagged), false)
  // Default hides archived notes; 'only' is where 恢复 / 彻底删除 live.
  assert.deepEqual(rules.filterArchived([archived, live, untagged], 'hide').map((n) => n.id), ['b', 'c'])
  assert.deepEqual(rules.filterArchived([archived, live, untagged], 'only').map((n) => n.id), ['a'])
  assert.deepEqual(rules.filterArchived([archived, live, untagged], 'all').map((n) => n.id), ['a', 'b', 'c'])
})

test('a reader "clear" clears the selection, never the accumulated batch (t77 bug)', () => {
  // Minimal reproduction that used to fail:
  //   1. select a paragraph in the reader → 点「就问这段」
  //   2. the chip appears in the dock
  //   3. click the reader header / press Escape (the page sends {type:'clear'})
  //   4. chip disappears and 「发这批」 has nothing left to send
  // Root cause: the reader's selection-level `clear` was wired to the dock's
  // batch-level clearReader(), so any stray click threw the batch away.
  const segments = [{ key: 's-1', text: '甲' }, { key: 's-2', text: '乙' }]
  const after = rules.segmentsAfterSelectionClear(segments)
  assert.deepEqual(after, segments, 'the batch must survive a selection clear')

  // And the handler must not reach for the batch-clearing store method on that
  // message — that is the actual regression this pins.
  const clearBranch = source.slice(source.indexOf("if (data.type === 'clear')"))
  const branchBody = clearBranch.slice(0, clearBranch.indexOf('return') + 6)
  assert.doesNotMatch(branchBody, /clearReader\(\)/, 'the clear message must not wipe the batch')
  assert.match(branchBody, /segmentsAfterSelectionClear/)
})

test('the dock appends excerpts to the active draft and clears only a successful write', () => {
  const draftCode = source.slice(source.indexOf('    function draftContains('), source.indexOf('    function graphPrompt('))
  const dockCode = source.slice(source.indexOf('    function SelectionDock('), source.indexOf('    function Chip('))
  const sessionId = 'reading-session'
  const selected = [
    { key: 'one', title: '讲义', page: 13, text: '选中的原文' },
    { key: 'two', title: '补充材料', page: 4, text: '第二份原文' },
  ]
  let draft = '这两段怎么联系？'
  const clear = []
  const replies = []
  let acceptWrite = false
  const scope = {}
  const serviceCtx = {
    sessions: { scope(id) { assert.equal(id, sessionId); return scope } },
    get(service) {
      assert.equal(service, 'conversation')
      return { input: { for(actx) {
        assert.equal(actx, scope)
        return {
          state: { getSnapshot: () => ({ draft }) },
          setDraft(text) { if (acceptWrite) draft = text },
        }
      } } }
    },
  }
  const store = {
    getSnapshot: () => ({ active: 'reader', reader: { segments: selected }, graph: { selection: null }, serviceCtx }),
    clearReader: () => clear.push('done'),
    postToFrame: (message) => replies.push(message),
  }
  const react = { useSyncExternalStore: (_, getSnapshot) => getSnapshot(), useState: (value) => [value, () => {}] }
  const h = (tag, props, ...children) => ({ tag, props, children })
  const SelectionDock = new Function(
    'React', 'store', 'h', 'Chip', 'SEGMENT_HINT_COUNT', 'segmentWhere', 'excerptDraft',
    draftCode + dockCode + '\nreturn SelectionDock',
  )(react, store, h, Symbol('Chip'), rules.SEGMENT_HINT_COUNT, rules.segmentWhere, rules.excerptDraft)
  const toolbar = SelectionDock({ sessionId }).children.find((child) => child.props?.className === 'sn-actions')
  const write = toolbar.children[0].props.onClick
  write()
  assert.equal(draft, '这两段怎么联系？')
  assert.deepEqual(clear, [])
  assert.equal(replies.at(-1).ok, false)
  acceptWrite = true
  write()
  assert.equal(draft, '这两段怎么联系？\n\n讲义 · P.13\n> 选中的原文\n\n补充材料 · P.4\n> 第二份原文')
  assert.deepEqual(clear, ['done'])
  assert.deepEqual(replies.at(-1), { type: 'batch-result', ok: true, count: 2, reason: null, detail: null })
})
