/**
 * t126：把 t118（日期说人话）与 t120（本地时区 + 夏令时）欠下的口径钉住。
 *
 * 用户 2026-11-08：「我没看到日期啊」——日期本来有，但全是 `2026-11-11T19:02:15.583Z`，
 * 人看不出「3 天后」。所以这里守两件事：
 *
 * 1. **文案说人话**：今天 / 明天 / 后天；3–7 天带周几；>7 天不带周几；过去分
 *    分钟 / 小时 / 天 / 「逾期 N 天」；没排期说「未排期（新）」；**原始 ISO 一个不删**。
 * 2. **日历日按本地时区切**（`humanDueIn(iso, now, tz)`）：伦敦夏令时 23:30Z 已经是
 *    本地次日 00:30，按 UTC 硬切会说成「今天」——这是真错过一次的 bug。
 *    相对时长（几小时前 / 几天前）只按绝对毫秒差，不随时区漂。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { humanDue, humanDueIn, humanDay, localDay } from '../src/tools/review-queue.js'

const NOW = '2026-11-08T19:00:00.000Z'

// 2026-11-08 是周日（WEEKDAY_LABELS: 周日/周一/…/周六）
// 日内复习要求提供精确等待时间，原有日历日/星期断言保留并加强。
test('today / tomorrow / the day after are words, not +1d arithmetic', () => {
  assert.match(humanDue('2026-11-08T21:00:00.000Z', NOW).text, /^今天（11-08）21:00:00 · 2 小时后$/)
  assert.match(humanDue('2026-11-09T09:00:00.000Z', NOW).text, /^明天（11-09 周一）09:00:00 · 14 小时后$/)
  assert.match(humanDue('2026-11-10T09:00:00.000Z', NOW).text, /^后天（11-10 周二）$/)
  // 不出现内部写法
  for (const iso of ['2026-11-08T21:00:00.000Z', '2026-11-09T09:00:00.000Z']) {
    assert.doesNotMatch(humanDue(iso, NOW).text, /\+1d|\+2d/i)
  }
})

test('3–7 days out carries the weekday, further out does not', () => {
  assert.equal(humanDue('2026-11-11T19:00:00.000Z', NOW).text, '3 天后（11-11 周三）')
  assert.equal(humanDue('2026-11-14T19:00:00.000Z', NOW).text, '6 天后（11-14 周六）')
  // 7 天是含周几的最后一档
  assert.equal(humanDue('2026-11-15T19:00:00.000Z', NOW).text, '7 天后（11-15 周日）')
  // 超过 7 天：只给日期，不给周几（再远的周几没有意义）
  assert.equal(humanDue('2026-11-18T19:00:00.000Z', NOW).text, '10 天后（11-18）')
  assert.doesNotMatch(humanDue('2026-11-18T19:00:00.000Z', NOW).text, /周[一二三四五六日]/)
})

test('the past splits into minutes / hours / days, and “逾期” past a week', () => {
  assert.equal(humanDue('2026-11-08T18:40:00.000Z', NOW).text, '已到期 20 分钟前（11-08）')
  assert.equal(humanDue('2026-11-08T17:00:00.000Z', NOW).text, '已到期 2 小时前（11-08）')
  assert.equal(humanDue('2026-11-05T19:00:00.000Z', NOW).text, '已到期 3 天前（11-05）')
  // 7 天仍是「N 天前」，第 8 天开始叫「逾期」
  assert.equal(humanDue('2026-11-01T19:00:00.000Z', NOW).text, '已到期 7 天前（11-01）')
  assert.equal(humanDue('2026-10-29T19:00:00.000Z', NOW).text, '逾期 10 天（10-29）')
})

test('no due date is its own word, and a broken timestamp never crashes', () => {
  assert.equal(humanDue('', NOW).text, '未排期（新）')
  assert.equal(humanDue(null, NOW).text, '未排期（新）')
  // 解析不了就原样回显，不编一个日期出来
  assert.equal(humanDue('不是时间', NOW).text, '不是时间')
})

test('the raw ISO timestamp is never dropped — 排查要用', () => {
  const future = humanDue('2026-11-11T19:02:15.583Z', NOW)
  assert.equal(future.due, '2026-11-11T19:02:15.583Z')
  const past = humanDue('2026-11-05T19:02:15.583Z', NOW)
  assert.equal(past.due, '2026-11-05T19:02:15.583Z')
})

test('forecast labels are words too (今天 / 明天 / 3 天后), the ISO day stays beside them', () => {
  assert.equal(humanDay('2026-11-08', NOW), '今天')
  assert.equal(humanDay('2026-11-09', NOW), '明天')
  assert.equal(humanDay('2026-11-10', NOW), '后天')
  assert.equal(humanDay('2026-11-11', NOW), '3 天后')
})

/* ── 本地时区 + 夏令时（t120）──────────────────────────────────────── */

test('calendar days follow the given time zone: DST 23:30Z is already the next local day in London', () => {
  // 2026-07 伦敦是夏令时（UTC+1）：23:30Z = 本地 07-15 00:30
  assert.equal(localDay('2026-07-14T23:30:00.000Z', 'Europe/London'), '2026-07-15')
  assert.equal(
    humanDueIn('2026-07-14T23:30:00.000Z', '2026-07-14T22:00:00.000Z', 'Europe/London').text,
    '明天（07-15 周三）00:30:00 · 1.5 小时后',
  )
  // 同一时刻按 UTC 切会被判成「今天」——这就是原先的 bug，别再改回去
  assert.match(
    humanDueIn('2026-07-14T23:30:00.000Z', '2026-07-14T22:00:00.000Z', 'UTC').text,
    /^今天（07-14）/,
  )
})

test('winter (no DST) keeps the same instant on the same local day', () => {
  assert.equal(localDay('2026-01-14T23:30:00.000Z', 'Europe/London'), '2026-01-14')
  assert.match(
    humanDueIn('2026-01-14T23:30:00.000Z', '2026-01-14T22:00:00.000Z', 'Europe/London').text,
    /^今天（01-14）/,
  )
})

test('durations do not move with the time zone — only the local date does', () => {
  const cases = [
    ['2026-11-08T17:00:00.000Z', '已到期 2 小时前'],
    ['2026-11-05T19:00:00.000Z', '已到期 3 天前'],
    ['2026-10-29T19:00:00.000Z', '逾期 10 天'],
    ['2026-11-11T19:00:00.000Z', '3 天后'],
  ]
  for (const [iso, expected] of cases) {
    for (const zone of ['Europe/London', 'Asia/Tokyo', 'UTC']) {
      const text = humanDueIn(iso, NOW, zone).text
      assert.ok(text.startsWith(expected), `${zone} 的时长部分应是「${expected}」，实际「${text}」`)
    }
  }
  // 时区该影响的只有括号里的本地日期：东京比伦敦早 9 小时，同一天 19:00Z 已经是次日。
  assert.equal(humanDueIn('2026-11-08T17:00:00.000Z', NOW, 'Asia/Tokyo').text, '已到期 2 小时前（11-09）')
})

test('the product path uses the machine time zone, and there is only one place that reads it', () => {
  // humanDue 就是「按机器时区」的那层薄包装；测试机时区由进程决定，这里只验一致性。
  const iso = '2026-07-14T23:30:00.000Z'
  const now = '2026-07-14T22:00:00.000Z'
  const machineZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  assert.equal(humanDue(iso, now).text, humanDueIn(iso, now, machineZone).text)
})
