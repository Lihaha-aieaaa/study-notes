import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { findPdfExcerpt } from '../web/pdf-excerpt.js'
import { openDatabase } from '../src/db.js'
import { registerMaterial } from '../src/ingest/registry.js'
import { noteDetail } from '../src/note-route.js'
import { createNote, readNote, replaceNoteSources, updateNote } from '../src/notes.js'

test('finds one PDF excerpt across text fragments and maps only the selected characters', () => {
  assert.deepEqual(findPdfExcerpt(['Start 转', '换原理', ' 及边界  End'], '转换原理\n及边界'), [
    { index: 0, start: 6, end: 7 },
    { index: 1, start: 0, end: 3 },
    { index: 2, start: 1, end: 4 },
  ])
})

test('declines repeated, overlapping, missing or empty PDF excerpts', () => {
  assert.equal(findPdfExcerpt(['一段', '一 段'], '一段'), null)
  assert.equal(findPdfExcerpt(['banana'], 'ana'), null)
  assert.equal(findPdfExcerpt(['原文'], '正文'), null)
  assert.equal(findPdfExcerpt([], '原文'), null)
  assert.equal(findPdfExcerpt(['原文'], ' \n '), null)
})

test('the PDF source detail reads the original selection after edits and declines changed or unsuitable anchors', (t) => {
  const db = openDatabase(':memory:')
  t.after(() => db.close())
  const dir = mkdtempSync(join(tmpdir(), 'sn-excerpt-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  function register(name) {
    const file = join(dir, name)
    writeFileSync(file, 'material stub')
    return registerMaterial(db, file)
  }
  const material = register('original.pdf')
  const source = { materialId: material.id, page: 2, pageEnd: 2, selectionId: 's-original' }
  const first = createNote(db, { title: '摘录', body: '摘自原版的片段', source })
  updateNote(db, first.id, { body: '改写后的笔记，不用于定位。' })
  const detail = () => noteDetail({ db }, readNote(db, first.id)).note.pdfExcerpt
  assert.deepEqual(detail(), { materialId: material.id, page: 2, text: '摘自原版的片段' })
  const written = createNote(db, { body: '整理后的讲解', source: { ...source, quote: '摘自原版的片段' } })
  assert.deepEqual(noteDetail({ db }, written).note.pdfExcerpt, detail())
  replaceNoteSources(db, first.id, [{ ...source, page: 3, pageEnd: 3 }])
  assert.equal(detail(), null)

  for (const unsupported of [
    { ...source, pageEnd: 3 }, { ...source, paraStart: 1 }, { ...source, selectionId: null },
    { ...source, materialId: register('other.md').id },
  ]) {
    const note = createNote(db, { title: '页级笔记', body: '只做普通页级定位', source: unsupported })
    assert.equal(noteDetail({ db }, note).note.pdfExcerpt, null)
  }
})
