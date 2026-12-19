import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import * as cm from '../web/vendor/codemirror/codemirror.bundle.mjs'
import { renderMarkdownTables } from '../web/render.js'

// Use the shipped editor state and decorations. Only DOM focus is simulated.
const source = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8')
const start = source.indexOf('    function previewInlineExtensions(')
const end = source.indexOf('\n    }', start)
const preview = new Function('return (' + source.slice(start, end + 6) + ')')()

function editor(doc) {
  let handlers
  class EditorView extends cm.EditorView {
    static domEventHandlers(events) { handlers = events; return [] }
  }
  const extensions = preview({ ...cm, EditorView }, { renderTables: renderMarkdownTables })
  const view = {
    state: cm.EditorState.create({ doc, extensions }),
    dom: { isConnected: true }, root: {}, contentDOM: {},
    dispatch(spec) { this.state = this.state.update(spec).state },
  }
  return {
    async focus(line) {
      if (line) view.dispatch({ selection: { anchor: view.state.doc.line(line).from } })
      view.root.activeElement = line ? view.contentDOM : null
      handlers[line ? 'focusin' : 'focusout']({}, view)
      await Promise.resolve()
      assert.equal(view.state.doc.toString(), doc)
    },
    widgets() {
      const items = []
      const [decorations] = view.state.facet(cm.EditorView.decorations)
      decorations.between(0, doc.length, (_from, _to, value) => {
        if (value.spec.widget) items.push(value.spec.widget)
      })
      return items
    },
  }
}

test('opening and blurring a note preview every formula, including the first and last edited lines', async () => {
  const view = editor('$a$\n$b$')
  const formulas = () => view.widgets().map(item => item.latex)
  assert.deepEqual(formulas(), ['a', 'b'])
  await view.focus(2)
  assert.deepEqual(formulas(), ['a'])
  await view.focus(null)
  assert.deepEqual(formulas(), ['a', 'b'])
})

test('a cursor inside a display equation exposes just that equation and never joins adjacent delimiters', async () => {
  const view = editor('$$\na+b\n$$\n$$\nc+d\n$$')
  for (const line of [1, 2, 3]) {
    await view.focus(line)
    assert.deepEqual(view.widgets().map(item => item.latex), ['c+d'])
  }
  await view.focus(null)
  assert.deepEqual(view.widgets().map(item => item.latex), ['a+b','c+d'])
})

test('editing a table exposes its rows and blur restores the rendered cells and math', async () => {
  const view = editor('| A | B |\n|---|---|\n| $|x|$ | $-t$ |')
  assert.equal(view.widgets().length, 1)
  await view.focus(3)
  assert.equal(view.widgets().length, 0)
  await view.focus(null)
  const [table] = view.widgets()
  assert.equal(table.html.match(/<td>/g)?.length, 2)
  assert.match(table.html, /class="katex"/)
})

// Replay the real save handler with a held PUT response. No server or DOM.
function pendingSave() {
  const apply = source.indexOf('      const applyNoteDetail = React.useCallback')
  const save = source.indexOf('      async function save()', apply)
  const create = new Function('sendJson', `
    const React = {useCallback: fn => fn}, noteRequest = {current:1}, store = {bumpNotes(){}}
    const t = key => key, setBusy = () => {}, setFlash = () => {}
    let detail = {note:{id:'a',title:'标题',body:'旧正文',tags:[],rev:1,sources:[{materialTitle:'课本'}]}},
      draft = {title:'新标题',body:'提交的正文',tags:'甲,乙'}, current = {...draft}, busy = false, error = ''
    const setDraft = next => { current = typeof next === 'function' ? next(current) : next }
    const setDetail = next => { detail = next }, setError = e => { error = e }
    ${source.slice(apply, source.indexOf('      const openNote =', apply))}
    ${source.slice(save, source.indexOf('      function togglePicked', save))}
    return {save, edit: patch => Object.assign(current,patch),
      leave() { noteRequest.current++; detail = null },
      result: () => ({detail, draft:current, error})}
  `)
  let resolve, reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  const tab = create((url, method, patch) => {
    assert.equal(url, '/study-notes/note/a')
    assert.equal(method, 'PUT')
    assert.deepEqual(patch, {rev:1, title:'新标题', body:'提交的正文', tags:['甲','乙']})
    return promise
  })
  const done = tab.save()
  return { ...tab, async reply(problem) {
    if (problem) reject(problem)
    else resolve({note:{id:'a',title:'新标题',body:'提交的正文',tags:['甲','乙'],rev:2}})
    await done
    return tab.result()
  } }
}

test('late save applies the server revision and normalised tags without overwriting more typing', async () => {
  const tab = pendingSave()
  tab.edit({title:'又改了标题',body:'接着写的正文'})
  const {draft, detail, error} = await tab.reply()
  assert.equal(error, '')
  assert.deepEqual(draft, {title:'又改了标题',body:'接着写的正文',tags:'甲、乙'})
  assert.equal(detail.note.body, '提交的正文')
  assert.equal(detail.note.rev, 2)
  assert.equal(detail.note.sources[0].materialTitle, '课本')
})

test('leaving the note during a save stays on the list, even when the request fails', async () => {
  for (const error of [null, new Error('冲突')]) {
    const tab = pendingSave()
    tab.leave()
    const result = await tab.reply(error)
    assert.equal(result.detail, null)
    assert.equal(result.error, '')
  }
})

test('a save conflict keeps local edits and the old revision available', async () => {
  const tab = pendingSave()
  tab.edit({tags:'还在修改'})
  const {detail,draft,error} = await tab.reply(new Error('冲突'))
  assert.equal(detail.note.rev, 1)
  assert.equal(draft.tags, '还在修改')
  assert.equal(error, '冲突')
})

test('editing outside tables reuses their render and still reparses boundaries and changed cells', () => {
  const table = '| 符号 | 值 |\n|---|---|\n| $|x|$ | $-t$ |'
  const original = renderMarkdownTables('初稿\n\n' + table)
  const edits = renderMarkdownTables('补充前言\n\n' + table, original)
  assert.equal(edits[0], original[0])
  const shifted = renderMarkdownTables('前言\n\n补充\n\n' + table, edits)
  assert.equal(shifted[0].fromLine, 4)
  assert.equal(shifted[0].html, edits[0].html)
  const changed = renderMarkdownTables(table.replace('-t', '+t'), shifted)
  assert.notEqual(changed[0].html, edits[0].html)
  assert.equal(changed[0].html, renderMarkdownTables(table.replace('-t', '+t'))[0].html)
  assert.deepEqual(renderMarkdownTables('```\n' + table + '\n```', changed), [])
})

test('link definitions outside a table can change its contents without touching its cells', () => {
  const table = '| 标题 | 链接 |\n|---|---|\n| 阅读 | [入口][doc] |'
  const plain = renderMarkdownTables(table)
  const one = renderMarkdownTables(table + '\n\n[doc]: /one', plain)
  const two = renderMarkdownTables(table + '\n\n[doc]: /two', one)
  assert.match(one[0].html, /href="\/one"/)
  assert.match(two[0].html, /href="\/two"/)
  assert.equal(renderMarkdownTables(table, two)[0].html, plain[0].html)
})
