/**
 * t98：`study_source_open` 的关键词匹配要认口语。
 *
 * 用户说「数学八下」，库里存的是「数学八年级下册」——两者没有一个共同子串，
 * 旧的子串匹配直接 0 命中。这里盯四件事：
 * 1. 口语命中（八下 / 八上 / 九下，含「八下数学」这种倒装）；
 * 2. 全称仍然命中（不许把现在能用的写坏）；
 * 3. **真无命中仍是 0**（切词不许把不相关的书算命中）；
 * 4. 多本命中只反问、不猜。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { insertNote, openDatabase } from '../src/db.js'
import { createSourceOpenTool, queryGroups } from '../src/tools/source-open.js'

const NOW = '2026-11-08T09:00:00.000Z'

/** 三本真教材的标题（取自仓库里的 ChinaTextbook 清单，2026-11-08）。 */
const TEXTBOOKS = [
  { id: 'm-math-8b', title: '义务教育教科书·数学八年级下册', path: '/books/初中/数学/人教版/八年级/数学八年级下册.pdf', subject: '数学', grade: '八年级', volume: '下册', page_count: 148 },
  { id: 'm-math-8a', title: '义务教育教科书·数学八年级上册', path: '/books/初中/数学/人教版/八年级/数学八年级上册.pdf', subject: '数学', grade: '八年级', volume: '上册', page_count: 152 },
  { id: 'm-phys-9b', title: '义务教育教科书·物理九年级下册', path: '/books/初中/物理/人教版/九年级/物理九年级下册.pdf', subject: '物理', grade: '九年级', volume: '下册', page_count: 132 },
]

/**
 * @param {(ctx: { db: any, open: (args: any) => Promise<any> }) => void | Promise<void>} body
 * @param {object[]} [materials]
 */
async function withMaterials(body, materials = TEXTBOOKS) {
  const db = openDatabase(':memory:')
  try {
    for (const material of materials) {
      db.prepare(`INSERT INTO materials (id, path, sha256, size, format, title, status, page_count, created_at, updated_at,
          subject, grade, volume)
        VALUES (?, ?, 'sha', 1, 'pdf', ?, 'parsed', ?, ?, ?, ?, ?, ?)`).run(
        material.id, material.path, material.title, material.page_count ?? 100, NOW, NOW,
        material.subject ?? null, material.grade ?? null, material.volume ?? null,
      )
    }
    const tool = createSourceOpenTool({ db, now: () => NOW, openRequests: { record: () => true } })
    return await body({
      db,
      open: (args) => tool.execute(args, { callId: 'source-open-test', arguments: args, signal: new AbortController().signal }),
    })
  } finally {
    db.close()
  }
}

test('口语写法拆成「册别 + 学科」两组，组内 AND', () => {
  assert.deepEqual(queryGroups('数学八下'), [['八年级', '下册'], ['数学']])
  assert.deepEqual(queryGroups('八下数学'), [['八年级', '下册'], ['数学']])
  assert.deepEqual(queryGroups('数学 八年级下册'), [['数学'], ['八年级', '下册']])
  assert.deepEqual(queryGroups('八年级下册'), [['八年级', '下册']])
  assert.deepEqual(queryGroups('数学'), [['数学']])
  // 空格、大小写都不影响；空查询没有词组（→ 0 命中，不扩散）。
  assert.deepEqual(queryGroups('  数学 八下 '), [['数学'], ['八年级', '下册']])
  // 多个词各自独立成组：出版社能用来消歧。
  assert.deepEqual(queryGroups('数学八下 鲁教版'), [['八年级', '下册'], ['数学'], ['鲁教版']])
  assert.deepEqual(queryGroups(''), [])
  assert.deepEqual(queryGroups('   '), [])
})

test('口语写法能打开对应的书（数学八下 / 数学八上 / 物理九下 / 八下数学）', async () => {
  await withMaterials(async ({ open }) => {
    for (const [query, expected] of [
      ['数学八下', 'm-math-8b'],
      ['八下数学', 'm-math-8b'],
      ['数学八上', 'm-math-8a'],
      ['物理九下', 'm-phys-9b'],
      ['数学 八年级下册', 'm-math-8b'], // 带空格的全称也要能切
    ]) {
      const value = await open({ query })
      assert.equal(value.ok, true, `${query} 应该能定位到一本：${value.message}`)
      assert.equal(value.materialId, expected, `${query} 命中的书`)
      assert.equal(value.page, null)
    }
  })
})

test('全称与学科名仍然命中（不许把现在能用的写坏）', async () => {
  await withMaterials(async ({ open }) => {
    const full = await open({ query: '八年级下册' })
    // 库里只有一本八年级下册（数学）；物理是九年级 → 唯一命中。
    assert.equal(full.ok, true)
    assert.equal(full.materialId, 'm-math-8b')

    // 换成「下册」这种只给学期的写法，数学与物理各一本 → 只反问，不猜。
    const term = await open({ query: '下册' })
    assert.equal(term.ok, false)
    assert.equal(term.code, 'ambiguous')
    assert.equal(term.candidates.length, 2)

    const both = await open({ query: '数学八年级下册' })
    assert.equal(both.ok, true)
    assert.equal(both.materialId, 'm-math-8b')

    // 「数学」有两本 → 仍然是反问。
    const subject = await open({ query: '数学' })
    assert.equal(subject.ok, false)
    assert.equal(subject.code, 'ambiguous')
    assert.deepEqual(subject.candidates.map((item) => item.materialId).sort(), ['m-math-8a', 'm-math-8b'])
  })
})

test('真无命中仍是 0：切词不许把不相关的书算命中', async () => {
  await withMaterials(async ({ open }) => {
    for (const query of ['化学八下', '数学十下', '英语八年级下册', '完全不存在的东西']) {
      const value = await open({ query })
      assert.equal(value.ok, false, `${query} 不该命中`)
      assert.equal(value.code, 'no-match', `${query} 应该是 no-match，而不是靠切词猜一本`)
      assert.deepEqual(value.candidates, [])
      assert.match(value.message, /没有匹配/)
    }
  })
})

test('多本命中只反问：同一册不同出版社时不替用户挑', async () => {
  const twoPublishers = [
    TEXTBOOKS[0],
    { ...TEXTBOOKS[0], id: 'm-math-8b-lu', title: '义务教育教科书（五•四学制）·数学八年级下册', path: '/books/初中/数学/鲁教版/八年级/数学八年级下册.pdf' },
  ]
  await withMaterials(async ({ open }) => {
    const value = await open({ query: '数学八下' })
    assert.equal(value.ok, false)
    assert.equal(value.code, 'ambiguous')
    assert.match(value.message, /是哪一本/)
    assert.equal(value.candidates.length, 2)
    // 两个都在 path 里写着「鲁教版」/「人教版」→ 再加一个词就能唯一。
    const pinned = await open({ query: '数学八下 鲁教版' })
    assert.equal(pinned.ok, true, `加上出版社应该唯一：${pinned.message}`)
    assert.equal(pinned.materialId, 'm-math-8b-lu')
  }, twoPublishers)
})
