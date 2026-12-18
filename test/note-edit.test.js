import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import test from 'node:test'

import { apply } from '../index.js'
import { createNote, readNote, updateNote } from '../src/notes.js'
import { readRevision, restoreRevision } from '../src/revisions.js'

function setup(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'study-note-edit-'))
  const routes = new Map()
  const tools = new Map()
  const effects = []
  const listeners = new Map()
  const { db } = apply({
    effect(mount) { effects.push(mount()) },
    on(event, listener) {
      listeners.set(event, listener)
      return () => listeners.delete(event)
    },
    webServer: { register(route) {
      routes.set(route.path, route.handler)
      return () => routes.delete(route.path)
    } },
    tools: { register(tool) {
      tools.set(tool.name, tool.execute)
      return () => tools.delete(tool.name)
    } },
  }, { dataDir })
  t.after(() => {
    for (const dispose of effects.reverse()) dispose()
    fs.rmSync(dataDir, { recursive: true, force: true })
  })
  const invoke = (name, args, session) => {
    const execute = tools.get(name)
    assert.ok(execute, `missing registered tool ${name}`)
    return execute(args, { agent: { session } })
  }
  async function request(route, url, body, method = 'POST') {
    const handler = routes.get(route)
    assert.ok(handler, `missing registered route ${route}`)
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { method, url })
    const result = {}
    await handler(req, {
      writeHead(status) { result.status = status },
      end(response) { result.value = JSON.parse(response) },
    })
    return result
  }
  const show = (sessionId, viewId, noteId) => request(
    '/study-notes/note-context', '/study-notes/note-context', { sessionId, viewId, noteId },
  )
  function conversation(id) {
    const messages = []
    const session = { id, header: { id }, deriveMessages: () => messages }
    return {
      session,
      say(messageId, kind = 'user') {
        const data = { id: messageId, role: 'user', source: { kind } }
        messages.push(data)
        listeners.get('session/event')?.(session, { type: 'user/message', data })
      },
    }
  }
  return { db, invoke, show, request, conversation }
}

test('opening the current note uses the visible note at send time in that conversation', async (t) => {
  const { db, invoke, show, conversation } = setup(t)
  const first = createNote(db, { body: '一张笔记\n\n原来的解释' })
  const second = createNote(db, { body: '另一张笔记' })
  const a = conversation('a')
  const b = conversation('b')
  assert.equal((await show('a', 'view-a', first.id)).value.rev, first.rev)
  await show('b', 'view-b', second.id)
  a.say('a1')
  b.say('b1')
  await show('a', 'view-a', second.id)
  a.say('injected', 'context')

  const opened = await invoke('study_note_open', {}, a.session)
  assert.equal(opened.noteId, first.id)
  assert.equal(opened.body, first.body)
  assert.equal(opened.rev, first.rev)
  assert.equal((await invoke('study_note_open', {}, b.session)).noteId, second.id)

  await show('a', 'view-other', first.id)
  a.say('a2')
  await assert.rejects(invoke('study_note_open', {}, a.session), /多张/)
  await show('a', 'view-other', null)
  await show('a', 'view-a', null)
  a.say('a3')
  await assert.rejects(invoke('study_note_open', {}, a.session), /笔记标题/)
  assert.equal((await invoke('study_note_open', { noteId: first.id }, a.session)).noteId, first.id)
})

test('Agent saves to the same note with a revision and rejects a conflicting edit', async (t) => {
  const { db, invoke, request, show } = setup(t)
  const original = createNote(db, {
    body: '原正文\n\n原解释', source: { materialId: 'example', page: 2 }, tags: ['物理'],
  })
  const edited = await invoke('study_note_update', {
    noteId: original.id, rev: original.rev, body: '按口述改写的正文',
  })
  assert.deepEqual(edited.changed, ['body'])
  assert.equal(edited.noteId, original.id)
  assert.equal(edited.rev, original.rev + 1)
  const stored = readNote(db, original.id)
  assert.equal(stored.body, '按口述改写的正文')
  assert.deepEqual(stored.sources, original.sources)
  assert.deepEqual(stored.review, original.review)
  assert.equal(readRevision(db, original.id, edited.rev).actor, 'model')
  assert.equal((await show('a', 'view-a', original.id)).value.rev, edited.rev)
  assert.equal(db.prepare('SELECT count(*) AS n FROM notes').get().n, 1)

  await assert.rejects(invoke('study_note_update', {
    noteId: original.id, rev: original.rev, body: '过期正文',
  }), /已更新/)
  const staleUi = await request('/study-notes/note', `/study-notes/note/${original.id}`, {
    rev: original.rev, body: '过期正文',
  }, 'PUT')
  assert.equal(staleUi.status, 409)
  assert.equal(readNote(db, original.id).body, stored.body)

  const bodyEdit = await invoke('study_note_update', {
    noteId: original.id, rev: edited.rev, body: '改写后的普通正文',
  })
  assert.equal(readNote(db, original.id).body, '改写后的普通正文')
  assert.equal(bodyEdit.rev, edited.rev + 1)
  restoreRevision(db, original.id, original.rev)
  assert.equal(readNote(db, original.id).body, original.body)
})

test('Agent edits the whole teaching body while preserving verified source quotes', async (t) => {
  const { db, invoke } = setup(t)
  const quote = '这段是已核对的资料原文。'
  const note = createNote(db, { body: '这是一篇整理后的讲解。', parts: [{ materialId: 'one', page: 1, quote }] }, {
    loadMaterial: () => ({ ok: true, pages: [{ index: 1, text: quote }] }),
  })
  const opened = await invoke('study_note_open', { noteId: note.id })
  assert.equal(opened.body, note.body)
  await invoke('study_note_update', { noteId: note.id, rev: note.rev, body: '按用户要求重写讲解并补上例子。' })
  assert.equal(readNote(db, note.id).body, '按用户要求重写讲解并补上例子。')
  assert.deepEqual(readNote(db, note.id).parts, note.parts)
  restoreRevision(db, note.id, note.rev)
  assert.equal(readNote(db, note.id).body, note.body)
})

test('explicitly showing a note waits for that note in the calling sidebar', async (t) => {
  const { db, invoke, request, conversation } = setup(t)
  const note = createNote(db, { title: '要看的笔记', body: '正文' })
  const { session } = conversation('note-session')
  const route = '/study-notes/sidebar-command'
  const read = (id) => request(route, `${route}?session=${id}`, {}, 'GET')
  await invoke('study_note_open', { noteId: note.id }, session)
  assert.equal((await read(session.id)).value.command, null)
  const opening = invoke('study_note_open', { noteId: note.id, showInSidebar: true }, session)
  const { command } = (await read(session.id)).value
  assert.equal(command.noteId, note.id)
  assert.equal(command.title, note.title)
  assert.equal((await read('other')).value.command, null)
  assert.equal((await request(route, route, { sessionId: 'other', id: command.id, noteId: note.id })).status, 409)
  assert.equal((await request(route, route, { sessionId: session.id, id: command.id, noteId: 'wrong' })).status, 409)
  assert.equal((await request(route, route, { sessionId: session.id, id: command.id, hits: 1, drawn: 1 })).status, 409)
  assert.equal((await request(route, route, { sessionId: session.id, id: command.id, noteId: note.id })).status, 200)
  const result = await opening
  assert.deepEqual(result.sidebar, { ok: true })
  assert.equal(result.body, note.body)
  assert.equal((await read(session.id)).value.command, null)
  const blocked = invoke('study_note_open', { noteId: note.id, showInSidebar: true }, session)
  const pending = (await read(session.id)).value.command
  assert.equal((await request(route, route, { sessionId: session.id, id: pending.id, noteId: note.id, blocked: true })).status, 200)
  assert.deepEqual((await blocked).sidebar, { ok: false, code: 'unsaved-note' })
})
