/**
 * Metadata gleaned for free from the file name and the folder it sits in.
 *
 * The ChinaTextbook tree is already organised the way a student thinks
 * (`初中（五•四学制）/数学/人教版-人民教育出版社/八年级/…数学八年级下册.pdf`),
 * so the subject, the volume and the semester can be read off the path instead
 * of asking a model. Nothing here guesses: a field either matches a known
 * vocabulary (subject / stage / publisher) or a tight pattern (上册 / 必修 第一册 /
 * 七年级), and otherwise stays `null` so the caller can fill it in later.
 *
 * @module study-notes/ingest/metadata
 */

/** Subjects, longest first so `生物学` wins over `生物` and `地理图册` over `地理`. */
const SUBJECTS = [
  '道德与法治', '体育与健康', '通用技术', '信息技术', '综合实践', '心理健康',
  '地理图册', '生物学', '思想政治', '书法', '劳动', '科学', '日语', '俄语',
  '语文', '数学', '英语', '物理', '化学', '生物', '历史', '地理', '政治',
  '音乐', '美术', '体育', '艺术',
]

/** Aliases that should fold into one canonical subject. */
const SUBJECT_ALIASES = new Map([
  ['生物', '生物学'],
  ['政治', '思想政治'],
  ['体育', '体育与健康'],
])

/** Chinese numerals -> integer, for 第X册 / 高X. */
const NUMERALS = new Map([
  ['一', 1], ['二', 2], ['三', 3], ['四', 4], ['五', 5],
  ['六', 6], ['七', 7], ['八', 8], ['九', 9], ['十', 10],
])

const STAGES = ['小学', '初中', '高中']

/**
 * @typedef {object} MaterialMetadata
 * @property {string} title
 * @property {string|null} subject
 * @property {string|null} volume `上册` / `下册` / `全一册` / `必修 第一册`
 * @property {string|null} semester `第一学期` / `第二学期`（全一册时为空）
 * @property {string|null} grade `八年级` / `高一`
 * @property {string|null} stage `初中` / `高中` / `小学`
 * @property {string|null} publisher `人民教育出版社`
 * @property {string|null} edition `人教版`
 * @property {string|null} schooling `五•四学制` when the path says so
 * @property {Record<string, string>} evidence Which path piece each value came from
 */

/**
 * Infer metadata from a file path.
 *
 * @param {string} filePath Absolute or relative path (OS separators ok).
 * @returns {MaterialMetadata}
 */
export function inferMetadata(filePath) {
  const normalized = String(filePath).replace(/\\/g, '/')
  const segments = normalized.split('/').filter((segment) => segment !== '')
  const fileName = segments.at(-1) ?? normalized
  const baseName = fileName.replace(/\.[^.]+$/, '')
  /** @type {Record<string, string>} */
  const evidence = {}

  const fromSegments = (value, field, segment) => {
    if (value !== null) evidence[field] = segment
    return value
  }

  let subject = null
  let stage = null
  let grade = null
  let volume = null
  let schooling = null
  let publisher = null
  let edition = null

  for (const segment of segments) {
    if (schooling === null && /五\s*[•·・.\-]?\s*四学制|五四学制/.test(segment)) {
      schooling = fromSegments('五•四学制', 'schooling', segment)
    }
    if (stage === null && STAGES.some((entry) => segment.includes(entry))) {
      stage = fromSegments(STAGES.find((entry) => segment.includes(entry)), 'stage', segment)
    }
    if (subject === null) {
      const found = matchSubject(segment)
      if (found !== null) subject = fromSegments(found, 'subject', segment)
    }
    if (publisher === null && segment.includes('出版社')) {
      const parts = segment.split(/[-—]/).map((part) => part.trim()).filter(Boolean)
      publisher = fromSegments(parts.at(-1) ?? segment, 'publisher', segment)
      const candidate = parts[0]
      if (candidate !== undefined && /版$/.test(candidate) && candidate.length <= 6) {
        edition = fromSegments(candidate, 'edition', segment)
      }
    }
  }

  if (subject === null) {
    const found = matchSubject(baseName)
    if (found !== null) subject = fromSegments(found, 'subject', fileName)
  }
  if (stage === null) {
    const found = STAGES.find((entry) => baseName.includes(entry))
    if (found !== undefined) stage = fromSegments(found, 'stage', fileName)
  }

  const gradeMatch = /([一二三四五六七八九])年级/.exec(baseName) ?? /([一二三四五六七八九])年级/.exec(normalized)
  if (gradeMatch !== null) grade = fromSegments(`${gradeMatch[1]}年级`, 'grade', fileName)
  else {
    const senior = /高([一二三])/.exec(baseName)
    if (senior !== null) grade = fromSegments(`高${senior[1]}`, 'grade', fileName)
  }

  if (/全一册/.test(baseName)) volume = fromSegments('全一册', 'volume', fileName)
  else if (/上册/.test(baseName)) volume = fromSegments('上册', 'volume', fileName)
  else if (/下册/.test(baseName)) volume = fromSegments('下册', 'volume', fileName)
  else {
    // Publishers write both `必修3` and `必修 第三册`; the 第 is optional.
    const selective = /选择性必修\s*(?:第)?\s*([一二三四五六]|\d)/.exec(baseName)
    const compulsory = /(?:^|[^性])必修\s*(?:第)?\s*([一二三四五]|\d)/.exec(baseName)
    const elective = /选修\s*(?:第)?\s*([一二三四五六]|\d)/.exec(baseName)
    if (selective !== null) volume = fromSegments(`选择性必修${normalizeNumeral(selective[1])}`, 'volume', fileName)
    else if (compulsory !== null) volume = fromSegments(`必修${normalizeNumeral(compulsory[1])}`, 'volume', fileName)
    else if (elective !== null) volume = fromSegments(`选修${normalizeNumeral(elective[1])}`, 'volume', fileName)
  }

  const semester = volume === '上册' ? '第一学期' : volume === '下册' ? '第二学期' : null
  if (semester !== null) evidence.semester = evidence.volume
  if (stage !== null && evidence.stage === undefined) evidence.stage = fileName

  return {
    title: cleanTitle(baseName),
    subject,
    volume,
    semester,
    grade,
    stage,
    publisher,
    edition,
    schooling,
    evidence,
  }
}

/**
 * Longest-matched subject name inside a path segment.
 *
 * @param {string} segment
 * @returns {string|null}
 */
export function matchSubject(segment) {
  if (typeof segment !== 'string' || segment === '') return null
  // An exact segment wins outright (`.../数学/...`).
  if (SUBJECTS.includes(segment)) return SUBJECT_ALIASES.get(segment) ?? segment
  for (const name of SUBJECTS) {
    if (segment.includes(name)) return SUBJECT_ALIASES.get(name) ?? name
  }
  return null
}

/**
 * Strip the boilerplate prefixes textbooks carry into a readable title.
 *
 * @param {string} baseName File name without extension.
 * @returns {string}
 */
export function cleanTitle(baseName) {
  let title = baseName
  title = title.replace(/^(义务教育教科书|普通高中教科书|义务教育课程标准实验教科书)/, '')
  title = title.replace(/^（[^）]*学制）/, '')
  title = title.replace(/^[·・.\-—\s]+/, '')
  return title === '' ? baseName : title
}

/**
 * `一` -> `1`, `3` -> `3`.
 *
 * @param {string} value
 * @returns {string}
 */
function normalizeNumeral(value) {
  return NUMERALS.has(value) ? String(NUMERALS.get(value)) : value
}
