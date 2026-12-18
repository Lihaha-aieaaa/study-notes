/**
 * 册别的口语说法 → 必须**同时**出现的那几个词（t98）。
 *
 * 用户说「数学八下」，库里存的是「数学八年级下册」——两者没有一个共同子串。
 * 所以这里把口语拆成几个词，匹配时要求**每个词都出现**（AND），
 * 而不是把整句当一个子串（那样永远对不上）。
 *
 * 这张表是唯一真源：匹配器只读它，不在别处写特判。
 * 加新说法就往这里加一行，注明它等价于哪些词。
 *
 * @type {{ spoken: string[], parts: string[], note: string }[]}
 */
export const VOLUME_ALIASES = Object.freeze([
  { spoken: ['七上'], parts: ['七年级', '上册'], note: '七上 = 七年级上册' },
  { spoken: ['七下'], parts: ['七年级', '下册'], note: '七下 = 七年级下册' },
  { spoken: ['八上'], parts: ['八年级', '上册'], note: '八上 = 八年级上册' },
  { spoken: ['八下'], parts: ['八年级', '下册'], note: '八下 = 八年级下册' },
  { spoken: ['九上'], parts: ['九年级', '上册'], note: '九上 = 九年级上册' },
  { spoken: ['九下'], parts: ['九年级', '下册'], note: '九下 = 九年级下册' },
  // 全称 / 半全称也拆开，这样「数学 八年级下」「八年级下册数学」都能对上。
  { spoken: ['七年级上册'], parts: ['七年级', '上册'], note: '全称' },
  { spoken: ['七年级下册'], parts: ['七年级', '下册'], note: '全称' },
  { spoken: ['八年级上册'], parts: ['八年级', '上册'], note: '全称' },
  { spoken: ['八年级下册'], parts: ['八年级', '下册'], note: '全称' },
  { spoken: ['九年级上册'], parts: ['九年级', '上册'], note: '全称' },
  { spoken: ['九年级下册'], parts: ['九年级', '下册'], note: '全称' },
  { spoken: ['七年级上'], parts: ['七年级', '上册'], note: '半全称' },
  { spoken: ['七年级下'], parts: ['七年级', '下册'], note: '半全称' },
  { spoken: ['八年级上'], parts: ['八年级', '上册'], note: '半全称' },
  { spoken: ['八年级下'], parts: ['八年级', '下册'], note: '半全称' },
  { spoken: ['九年级上'], parts: ['九年级', '上册'], note: '半全称' },
  { spoken: ['九年级下'], parts: ['九年级', '下册'], note: '半全称' },
])

/**
 * 把一句人话拆成「必须全部命中」的词组（t98）。
 *
 * 例：
 * - `数学八下` → `[['数学'], ['八年级', '下册']]`
 * - `数学 八年级下册` → `[['数学'], ['八年级', '下册']]`
 * - `八年级下册` → `[['八年级', '下册']]`
 * - `数学` → `[['数学']]`
 *
 * 一个词组内部是 AND（八年级 **且** 下册），词组之间也是 AND。
 * 找不到任何词组时返回空数组 —— 调用方据此返回 0 命中，不扩散。
 *
 * @param {string} query
 * @returns {string[][]}
 */
export function queryGroups(query) {
  // 先用空格把用户写的多个词分开，再在**每个词内部**找册别说法——
  // 否则「数学 鲁教版 八下」会被压成一整串，永远对不上。
  const words = String(query ?? '')
    .toLowerCase()
    .split(/\s+/)
    .map((word) => word.trim())
    .filter((word) => word !== '')
  if (words.length === 0) return []
  /** @type {string[][]} */
  const groups = []
  // 长说法优先，避免「八年级下册」先被「八下」吃掉一半、剩一个「年级」。
  const aliases = [...VOLUME_ALIASES].sort((a, b) => b.spoken[0].length - a.spoken[0].length)
  for (const word of words) {
    let rest = word
    for (const alias of aliases) {
      for (const spoken of alias.spoken) {
        if (!rest.includes(spoken)) continue
        groups.push([...alias.parts])
        rest = rest.split(spoken).join(' ')
        break
      }
    }
    for (const piece of rest.split(' ').map((value) => value.trim()).filter((value) => value !== '')) {
      groups.push([piece])
    }
  }
  return groups
}

/**
 * @param {any[]} materials
 * @param {string} query
 * @returns {any[]}
 */
export function matchMaterials(materials, query) {
  const groups = queryGroups(query)
  if (groups.length === 0) return []
  return materials.filter((row) => {
    const haystack = [row.title, row.path, row.subject, row.grade, row.volume, row.semester, row.publisher]
      .filter((value) => typeof value === 'string')
      .join(' ')
      .toLowerCase()
    // 每个词组都要满足；词组内部要求所有词都出现（AND）。
    return groups.every((parts) => parts.every((part) => haystack.includes(part)))
  })
}
