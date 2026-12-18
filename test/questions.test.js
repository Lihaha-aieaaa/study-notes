/**
 * t57：题目是可寻址实体，note ↔ 题目双向可跳，清单自动生成，导出后能互点。
 *
 * 用户的界线（2026-11-08）：**只显示标题与角度**——「做过几次、答对几次、正确率」
 * 属于排期（FSRS / review_log），不是展示。这个测试文件对"不出现统计字段"做了
 * 负例断言，防止哪天顺手加进来。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { insertNote, openDatabase } from '../src/db.js'
import { exportNotes } from '../src/export-md.js'
import { createNoteHandler, noteDetail } from '../src/note-route.js'
import {
  ANGLE_LABELS,
  findQuestion,
  listQuestions,
  questionHref,
  questionId,
  relatedQuestionsFor,
  toQuestion,
} from '../src/questions.js'
import { saveQuizSet } from '../src/quizzes.js'

const NOW = '2026-11-08T09:00:00.000Z'
const LATER = '2026-11-08T10:00:00.000Z'

/** A word that must never reach the note↔question surface. */
const STATS_WORDS = ['attempts', 'correct', 'accuracy', 'streak', 'lapses', 'reviewCount', '做过', '答对', '正确率']

/**
 * @param {(ctx: { db: any, dir: string }) => void} body
 */
async function withDb(body) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'study-notes-questions-'))
  const db = openDatabase(':memory:')
  try {
    db.prepare(`INSERT INTO materials (id, path, sha256, size, format, title, status, page_count, created_at, updated_at)
      VALUES ('m1', '/tmp/m1.pdf', 'sha', 1, 'pdf', '数学八年级下册', 'parsed', 126, ?, ?)`).run(NOW, NOW)
    insertNote(db, { id: 'n1', title: '勾股定理', body: 'a²+b²=c²', sourceMaterialId: 'm1', sourcePage: 42, now: NOW })
    insertNote(db, { id: 'n2', title: '全等三角形', body: 'SSS/SAS', now: NOW })
    return await body({ db, dir })
  } finally {
    db.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

const ANGLES = Object.keys(ANGLE_LABELS)

/** Assert an object carries no statistics field at all. */
function assertNoStats(value, where) {
  const json = JSON.stringify(value)
  for (const word of STATS_WORDS) {
    assert.equal(json.includes(word), false, `${where} 出现了统计字段 ${word}：${json}`)
  }
}

test('a question has a stable content-addressed id, one record per card', async () => {
  const card = { noteId: 'n1', kind: 'recall', prompt: '讲清勾股定理', answer: 'a²+b²=c²' }
  const id = questionId(card)
  assert.match(id, /^q-[0-9a-f]{12}$/)
  assert.equal(questionId({ ...card }), id, '同样内容 → 同样 id')
  assert.notEqual(questionId({ ...card, answer: '换一个答案' }), id, '内容变了就是另一道题')
  assert.notEqual(questionId({ ...card, noteId: 'n2' }), id, '不同 note 不能撞 id')

  await withDb(({ db }) => {
    saveQuizSet(db, {
      noteId: 'n1', noteRev: 1, createdBy: 'model', now: NOW,
      cards: [
        { index: 1, noteId: 'n1', kind: 'recall', prompt: '讲清勾股定理', answer: 'a²+b²=c²' },
        { index: 2, noteId: 'n1', kind: 'compare', prompt: '对比勾股与余弦', answer: '...' },
      ],
    })
    const questions = listQuestions(db)
    assert.equal(questions.length, 2, '一题一条')
    for (const question of questions) {
      assert.equal(typeof question.id, 'string')
      assert.equal(question.noteId, 'n1')
      assert.equal(typeof question.prompt, 'string')
      assert.equal(typeof question.answer, 'string')
      assert.ok(ANGLES.includes(question.angle), question.angle)
      assert.equal(question.angleLabel, ANGLE_LABELS[question.angle])
      // 题目侧回 note 的链接。
      assert.deepEqual(question.sourceNote, { id: 'n1', title: '勾股定理', href: '/study-notes/note/n1' })
      assert.equal(question.href, questionHref(question.id))
    }
    // 再存一轮同样的题：同一道题只算一条，id 不变。
    saveQuizSet(db, {
      noteId: 'n1', noteRev: 1, createdBy: 'user', now: LATER,
      cards: [{ index: 1, noteId: 'n1', kind: 'recall', prompt: '讲清勾股定理', answer: 'a²+b²=c²' }],
    })
    assert.equal(listQuestions(db).length, 2, '多轮不重复计题')
    // 能按 id 单独取一道。
    const one = findQuestion(db, questions[0].id)
    assert.equal(one.id, questions[0].id)
    assert.equal(findQuestion(db, 'q-000000000000'), null)
  })
})

test('the note-side list is computed, carries no statistics, and is empty when there are no questions', async () => {
  await withDb(({ db }) => {
    // 空清单：正常返回 []，不报错。
    assert.deepEqual(relatedQuestionsFor(db, 'n1'), [])

    saveQuizSet(db, {
      noteId: 'n1', noteRev: 1, createdBy: 'model', now: NOW,
      cards: [{ index: 1, noteId: 'n1', kind: 'recall', prompt: '讲清勾股定理', answer: 'a²+b²=c²' }],
    })
    // 另一个 note 还有一道题：清单必须按 note 分开。
    saveQuizSet(db, {
      noteId: 'n2', noteRev: 1, createdBy: 'model', now: NOW,
      cards: [{ index: 1, noteId: 'n2', kind: 'apply', prompt: '用 SSS 判全等', answer: '...' }],
    })

    const related = relatedQuestionsFor(db, 'n1')
    assert.equal(related.length, 1)
    assert.deepEqual(Object.keys(related[0]).sort(), ['angle', 'angleLabel', 'href', 'id', 'title'])
    assertNoStats(related, 'relatedQuestions')

    // note 的详情 payload 里也带着这份清单（界面直接渲染）。
    const note = { id: 'n1', title: '勾股定理', body: '', tags: [], images: [], source: { materialId: 'm1', page: 42 } }
    const detail = noteDetail({ db }, note)
    assert.equal(detail.relatedQuestions.length, 1)
    assert.equal(detail.relatedQuestions[0].title, '勾股定理 · 回忆')
    assertNoStats(detail.relatedQuestions, 'noteDetail.relatedQuestions')
    // 同一张 note 的题在清单里是自动算的：没有第二处可写，正文说三题、库里五题不可能发生。
    assert.equal(detail.relatedQuestions.length, listQuestions(db, { noteId: 'n1' }).length)
  })
})

test('GET /study-notes/quiz?question=<id> returns the question with its source note', async () => {
  await withDb(async ({ db }) => {
    saveQuizSet(db, {
      noteId: 'n1', noteRev: 1, createdBy: 'model', now: NOW,
      cards: [{ index: 1, noteId: 'n1', kind: 'recall', prompt: '讲清勾股定理', answer: 'a²+b²=c²' }],
    })
    const id = listQuestions(db)[0].id
    const handler = createNoteHandler === undefined ? null : null
    void handler
    const { createQuizHandler } = await import('../src/quiz-route.js')
    const quiz = createQuizHandler({ db, now: () => NOW })
    const call = async (url) => {
      const chunks = []
      const req = { method: 'GET', url, headers: {} }
      const res = {
        statusCode: 0,
        setHeader() {},
        writeHead(code) { this.statusCode = code },
        end(chunk) { if (chunk) chunks.push(Buffer.from(chunk)) },
        write(chunk) { if (chunk) chunks.push(Buffer.from(chunk)) },
        on() {},
      }
      await quiz(req, res)
      return { status: res.statusCode, json: JSON.parse(Buffer.concat(chunks).toString('utf8')) }
    }
    const found = await call(`/study-notes/quiz?question=${id}`)
    assert.equal(found.status, 200)
    assert.equal(found.json.question.id, id)
    assert.deepEqual(found.json.question.sourceNote, { id: 'n1', title: '勾股定理', href: '/study-notes/note/n1' })
    assertNoStats(found.json.question, 'question payload')

    const missing = await call('/study-notes/quiz?question=q-000000000000')
    assert.equal(missing.status, 404)
    assert.equal(missing.json.code, 'unknown-question')
  })
})

test('export writes 题目/<id>.md and both directions are clickable in Obsidian', async () => {
  await withDb(({ db, dir }) => {
    saveQuizSet(db, {
      noteId: 'n1', noteRev: 1, createdBy: 'model', now: NOW,
      cards: [{ index: 1, noteId: 'n1', kind: 'recall', prompt: '讲清勾股定理', answer: 'a²+b²=c²' }],
    })
    const report = exportNotes(db, { outDir: dir, now: 'T1' })
    const outDir = report.outDir
    const id = listQuestions(db)[0].id
    // 题目文件存在，frontmatter 带 id / 来源 note / 角度。
    const questionFile = path.join(outDir, '题目', `${id}.md`)
    assert.ok(fs.existsSync(questionFile), '题目/ 下应有 <id>.md')
    const questionText = fs.readFileSync(questionFile, 'utf8')
    assert.match(questionText, new RegExp(`id: "${id}"`))
    assert.match(questionText, /source_note: "n1"/)
    assert.match(questionText, /angle: "recall"/)
    assert.match(questionText, /## 题目/)
    assert.match(questionText, /## 答案/)
    // 题目 → note 的可点链接（文件名就是 note 标题）。
    assert.match(questionText, /\[\[勾股定理\|勾股定理\]\]/)
    assertNoStats(questionText, '题目文件')

    // note → 题目的清单由导出时生成，链接指向真实文件名。
    const noteText = fs.readFileSync(path.join(outDir, '勾股定理.md'), 'utf8')
    assert.match(noteText, /## 相关题目/)
    assert.match(noteText, new RegExp(`\\[\\[${id}\\|勾股定理 · 回忆\\]\\]`))
    assertNoStats(noteText, 'note 文件')
    assert.equal(report.questionFiles, 1)
    assert.equal(report.noteFiles, 2)
  })
})

test('a note with no questions exports no empty section, and still has no fake links', async () => {
  await withDb(({ db, dir }) => {
    const report = exportNotes(db, { outDir: dir, now: 'T1' })
    assert.equal(report.questionFiles, 0)
    const noteText = fs.readFileSync(path.join(report.outDir, '全等三角形.md'), 'utf8')
    assert.equal(noteText.includes('## 相关题目'), false, '空清单不显示空块')
    assert.equal(fs.existsSync(path.join(report.outDir, '题目')), true, '题目/ 目录本身允许为空')
    assert.deepEqual(fs.readdirSync(path.join(report.outDir, '题目')), [])
  })
})

test('the export stays idempotent with questions included', async () => {
  await withDb(({ db, dir }) => {
    saveQuizSet(db, {
      noteId: 'n1', noteRev: 1, createdBy: 'model', now: NOW,
      cards: [{ index: 1, noteId: 'n1', kind: 'recall', prompt: '讲清勾股定理', answer: 'a²+b²=c²' }],
    })
    const first = exportNotes(db, { outDir: dir, now: 'T1' })
    const read = () => {
      const out = {}
      for (const name of fs.readdirSync(first.outDir, { recursive: true })) {
        const file = path.join(first.outDir, String(name))
        if (fs.statSync(file).isFile()) out[String(name)] = fs.readFileSync(file, 'utf8').replace(/^exported_at: .*$/m, 'exported_at: <t>')
      }
      return out
    }
    const before = read()
    const second = exportNotes(db, { outDir: dir, now: 'T2' })
    void second
    const after = read()
    assert.deepEqual(after, before)
  })
})
