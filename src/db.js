/**
 * SQLite persistence over Node's built-in `node:sqlite`.
 *
 * Why `node:sqlite` and not better-sqlite3 / sqlite3: both of those are
 * native addons that must be compiled per platform (node-gyp on Windows is
 * exactly the failure mode we refuse to ship). `node:sqlite` is part of the
 * Node runtime itself, so "Windows + macOS, same bytes, nothing to compile".
 *
 * Verified on the real Host runtime: Electron 44.7.0 / Node 24.21.0 with
 * `ELECTRON_RUN_AS_NODE=1` (the way dsh desktop boots the Host) exposes
 * `require('node:sqlite').DatabaseSync` with no CLI flag. Also verified on a
 * plain Node v26.7.0.
 *
 * @module study-notes/db
 */
import { constants, copyFileSync, existsSync, unlinkSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'

import { upgradeDefaultParams, upgradeIntradaySchedules, upgradeLearningParams } from './review-log.js'

/**
 * Bumped whenever `SCHEMA_SQL` changes shape; stored in `PRAGMA user_version`.
 *
 * - v1: the five design-doc tables.
 * - v2: adds `materials` (the ingest registry).
 * - v3: adds the source anchor + figure/selection columns on `notes` and the
 *   `actor` column on `events` (design doc §4.12.2 "who changed it").
 * - v4: adds `note_revisions` (every version of every note, so "who changed
 *   what" is a readable history and the model's own draft can be restored) and
 *   `quiz_sets` (a quiz round is stored with the note revision it was built
 *   from, so the history is traceable; no status is derived from it — t72).
 * - v5: adds the ordering slot on `materials` (`order_key` / `order_label` /
 *   `order_kind` / `order_source`), the user's 2026-11-08 decision that
 *   "顺序靠标签，不靠解析文档结构": the position is an explicit, nullable
 *   number picked up from the file name when the name states one, and left
 *   NULL (排末尾 + 未定位) otherwise. Note order is then
 *   (material order → page → paragraph start), all of which the note already
 *   carries from the selection anchor — no chapter parsing anywhere.
 * - v6: adds the FSRS parameter-changing skeleton (user, 2026-11-08: 「换参数」必须做,
 *   参数反推不做): `review_log` (append-only grading history: time, grade, which
 *   parameter version was used, the state before and after), `fsrs_params` (one
 *   row per parameter version) and `fsrs_active` (which version is in force), plus
 *   `review_state.params_version` (which version produced this row). Replay is a
 *   pure function over `review_log`; switching parameters recomputes everything
 *   and writes it in one transaction, and rolling back means switching the
 *   active version back and replaying — no state snapshots are kept.
 *
 * - v7: gives every graph edge a **relation type** (user, 2026-11-08: 设计稿的四种边
 *   从属 / 前置 / 推导 / 对比 在数据里必须有地方放，否则界面只能把「对比」和「推导」
 *   画成同一条线), plus the evidence behind it and the batch it was written in:
 *   `graph_edges.relation` (CHECK, default `subordinate` — see below),
 *   `.evidence` (nullable: old edges never had one), `.batch_id`, and the
 *   append-only `edge_ops` log that makes "撤销这一批" possible.
 *   Old edges default to `subordinate`: every pre-v7 edge was produced by the
 *   tag/sequence linkers (`basis` = `同册顺序` / `tag:<标签>`), which describe
 *   *structural membership* in a book or a tag group, not a knowledge claim —
 *   从属 is the only type that is true of them without inventing evidence.
 *   `basis` stays as the *mechanism*, `evidence` is the *reason*.
 *
 * - v9: adds `restored_from` on `note_revisions` (t134): "restore version N" is
 *   itself a version, and the row says which one it came from. Additive and
 *   nullable — existing history rows keep `NULL`.
 * - v8: 边只留三类知识关系（前置 / 推导 / 关联），证据分两种来源（user, 2026-11-08:
 *   「从属＝tag 父子、对比＝同父兄弟，不该再画成边」）:
 *   `graph_edges.evidence_kind` ('anchor' | 'user-statement') 加上锚点四列
 *   (`evidence_material_id` / `evidence_page` / `evidence_para_start` /
 *   `evidence_para_end`)，让图上的线能点回原文；用户自己加的边只写一句话。
 *   从属 / 对比 的历史行**不迁移**：类型保留可读，只是不再由工具或连边器新建
 *   （连边器写的顺序/同组边在 payload 里一律报成结构边，不是知识关系）。
 *
 * - v11: separate addenda and ordered verified quotes on existing note sources.
 * - v12: merge legacy addenda into the body and keep source quotes as evidence.
 * - v13: store FSRS-7 short-term stability and upgrade the built-in scheduler.
 * - v14: remove note types and unify existing review rows.
 * - v15: rebuild intraday scheduling from complete review histories (no new columns).
 * - v16: Anki learning_step/good_count; existing rows stay graduated.
 * - v17: material aliases preserve old links after relinking a duplicate.
 * - v18: grading history follows the lifetime of the note.
 *
 * v1/v2/v3 databases upgrade **in place**: tables are `CREATE ... IF NOT
 * EXISTS` and the added columns come from `migrateSchema()`, so an existing
 * data directory keeps its live notes and their history.
 */
export const SCHEMA_VERSION = 18

/** Table name -> purpose, mirroring design doc §5 (+ `graph_edges`). */
export const SCHEMA_TABLES = Object.freeze({
  notes: '一张 note：标题、正文、来源（文件+页码）、标签、用的哪版 skill',
  review_state: 'FSRS 排期：stability / difficulty / due / 上次评级 / 复习次数 / 忘了几次',
  events: '流水：看了 / 答了 / 评了，以及结果',
  skills: '四类 skill 的版本与来源（讲解 / 出题 / 拆分 / 图谱）',
  graph_edges: 'note 之间的连线：两端、依据、谁建的（自动 / 我改的）',
  materials: '登记的资料来源：绝对路径、哈希、白捡的元数据、解析状态（不存文件副本）',
  material_aliases: '合并登记后旧资料编号指向现用编号，保留历史阅读链接',
  note_revisions: '一张 note 的每一版：谁改的、改了什么字段、改前/改后的正文（模型原稿也在这里）',
  quiz_sets: '一轮题：基于哪一版 note 出的、卡片内容；旧题原样保留，不贴任何状态（t72）',
  review_log: '笔记在用期间只追加评分，彻底删除笔记时一起清除',
  fsrs_params: 'FSRS 参数版本表：一套参数一个版本号（JSON + 创建时间）',
  fsrs_active: '当前生效的参数版本（只有一行）',
  edge_ops: '边的每一次增/删/改（只追加；reverted_at 标记被撤销的批次，支撑「一键撤销这一批」）',
  note_sources: '一张 note 的多个来源锚点（v10；同一知识点在两本书/两页里讲得不同时都记下）',
})

/**
 * DDL. All timestamps are ISO-8601 TEXT (UTC), never SQLite `datetime()` —
 * one time representation across platforms and both JS and SQL readers.
 *
 * Source anchor (§5 + §4.12): `source_path` + `source_page`..`source_page_end`
 * locate the page range, `source_para_start`..`source_para_end` the paragraph
 * range inside the extracted text, and `source_material_id` points at the
 * `materials` row the anchor was taken from (so "which file" survives the file
 * being moved). `images` is a JSON array of figure references
 * (`<materialId>/fig-001.jpg`, see `src/assets.js`), never filesystem paths.
 */
/** The one canonical `graph_edges` definition (schema + v8 rebuild share it). */
const GRAPH_EDGES_DDL = `CREATE TABLE IF NOT EXISTS graph_edges (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  from_note TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  to_note   TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  basis     TEXT NOT NULL,
  origin    TEXT NOT NULL CHECK (origin IN ('tag', 'model', 'user')),
  created_at TEXT NOT NULL,
  relation  TEXT NOT NULL DEFAULT 'subordinate'
            CHECK (relation IN ('subordinate', 'prerequisite', 'derivation', 'contrast', 'related')),
  evidence  TEXT,
  batch_id  TEXT,
  evidence_kind        TEXT CHECK (evidence_kind IN ('anchor', 'user-statement')),
  evidence_material_id TEXT,
  evidence_page        INTEGER,
  evidence_para_start  INTEGER,
  evidence_para_end    INTEGER,
  UNIQUE (from_note, to_note, basis)
);`

export const SCHEMA_SQL = `
-- v7: every edge mutation, so a whole batch can be undone as one unit.
-- Append-only: reverted_at marks a batch that was undone, rows are never removed.
CREATE TABLE IF NOT EXISTS edge_ops (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  batch_id        TEXT NOT NULL,
  op              TEXT NOT NULL CHECK (op IN ('add', 'remove', 'retype')),
  from_note       TEXT NOT NULL,
  to_note         TEXT NOT NULL,
  relation_before TEXT,
  relation_after  TEXT,
  snapshot        TEXT,
  origin          TEXT NOT NULL CHECK (origin IN ('tag', 'model', 'user')),
  at              TEXT NOT NULL,
  reverted_at     TEXT
);

/* 一张笔记可以有多个来源锚点（用户 2026-11-08 批准）：同一知识点在两本书/
 * 两页里讲法不同时，两个锚点都值得记。老的单值列 notes.source_* 继续写第一来源，
 * 但读取以本表为准。 */
CREATE TABLE IF NOT EXISTS note_sources (
  note_id       TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  ord           INTEGER NOT NULL,
  material_id   TEXT,
  path          TEXT,
  page          INTEGER,
  page_end      INTEGER,
  para_start    INTEGER,
  para_end      INTEGER,
  selection_id  TEXT,
  quote_text    TEXT,
  quote_verified INTEGER NOT NULL DEFAULT 0 CHECK (quote_verified IN (0, 1)),
  PRIMARY KEY (note_id, ord)
);

CREATE TABLE IF NOT EXISTS notes (
  id            TEXT PRIMARY KEY,
  title         TEXT NOT NULL,
  body          TEXT NOT NULL DEFAULT '',
  source_path   TEXT,
  source_page   INTEGER,
  source_page_end INTEGER,
  source_material_id TEXT,
  source_para_start INTEGER,
  source_para_end   INTEGER,
  tags          TEXT NOT NULL DEFAULT '[]',
  images        TEXT NOT NULL DEFAULT '[]',
  selection_id  TEXT,
  origin        TEXT NOT NULL DEFAULT 'model' CHECK (origin IN ('user', 'model', 'pipeline')),
  skill_name    TEXT,
  skill_version TEXT,
  rev           INTEGER NOT NULL DEFAULT 1,
  model_rev     INTEGER,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS review_state (
  note_id      TEXT PRIMARY KEY REFERENCES notes(id) ON DELETE CASCADE,
  stability    REAL NOT NULL DEFAULT 0,
  stability_fast REAL NOT NULL DEFAULT 0,
  difficulty   REAL NOT NULL DEFAULT 0,
  due          TEXT,
  last_grade   INTEGER,
  reviews      INTEGER NOT NULL DEFAULT 0,
  lapses       INTEGER NOT NULL DEFAULT 0,
  learning_step INTEGER NOT NULL DEFAULT 0,
  good_count INTEGER NOT NULL DEFAULT 0,
  preset       TEXT NOT NULL DEFAULT 'quiz' CHECK (preset IN ('read', 'quiz'))
);

CREATE TABLE IF NOT EXISTS events (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  at      TEXT NOT NULL,
  action  TEXT NOT NULL CHECK (action IN ('view', 'answer', 'grade', 'edit')),
  actor   TEXT,
  result  TEXT
);

CREATE TABLE IF NOT EXISTS skills (
  name         TEXT NOT NULL,
  version      TEXT NOT NULL,
  origin       TEXT NOT NULL CHECK (origin IN ('user', 'model', 'imported')),
  content_path TEXT,
  enabled      INTEGER NOT NULL DEFAULT 1,
  created_at   TEXT NOT NULL,
  PRIMARY KEY (name, version)
);

${GRAPH_EDGES_DDL}

CREATE TABLE IF NOT EXISTS materials (
  id                TEXT PRIMARY KEY,
  path              TEXT NOT NULL,
  sha256            TEXT NOT NULL,
  size              INTEGER NOT NULL,
  format            TEXT NOT NULL,
  title             TEXT,
  subject           TEXT,
  volume            TEXT,
  semester          TEXT,
  grade             TEXT,
  stage             TEXT,
  publisher         TEXT,
  edition           TEXT,
  status            TEXT NOT NULL DEFAULT 'registered'
                    CHECK (status IN ('registered', 'parsed', 'scanned', 'failed')),
  page_count        INTEGER,
  avg_chars_per_page REAL,
  parsed_sha256     TEXT,
  parsed_at         TEXT,
  -- v5 ordering slot: one explicit position per material, NULL = 未定位.
  -- order_kind says how the number was obtained (index / date / manual), so
  -- two families are never silently compared as if they were the same scale.
  order_key         REAL,
  order_label       TEXT,
  order_kind        TEXT CHECK (order_kind IN ('index', 'date', 'manual')),
  order_source      TEXT CHECK (order_source IN ('path', 'user')),
  order_set_at      TEXT,
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS material_aliases (
  id          TEXT PRIMARY KEY,
  material_id TEXT NOT NULL REFERENCES materials(id) ON DELETE CASCADE
);

-- Append-only grading history. The parameter version and both state snapshots
-- are stored per row so the ledger can be replayed under any parameter version:
-- history is fact, parameters are interpretation.
--
-- Deletion with the parent note is enforced by the triggers installed after migration.
CREATE TABLE IF NOT EXISTS review_log (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  note_id         TEXT NOT NULL,
  at              TEXT NOT NULL,
  grade           INTEGER NOT NULL CHECK (grade BETWEEN 1 AND 4),
  params_version  TEXT,
  state_before    TEXT NOT NULL,
  state_after     TEXT NOT NULL,
  elapsed_days    REAL,
  scheduled_days  REAL,
  source          TEXT NOT NULL DEFAULT 'review' CHECK (source IN ('review', 'rebuild'))
);

-- One row per FSRS parameter set. The version string is the identity (a user
-- label like v1 or 2026-11-08-default), the JSON is the interpretation.
CREATE TABLE IF NOT EXISTS fsrs_params (
  version    TEXT PRIMARY KEY,
  params     TEXT NOT NULL,
  label      TEXT,
  created_at TEXT NOT NULL
);

-- Which parameter version is in force. One row, id = 1.
CREATE TABLE IF NOT EXISTS fsrs_active (
  id           INTEGER PRIMARY KEY CHECK (id = 1),
  version      TEXT NOT NULL,
  activated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS note_revisions (
  note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  rev     INTEGER NOT NULL,
  actor   TEXT NOT NULL,
  action  TEXT NOT NULL,
  changed TEXT NOT NULL DEFAULT '[]',
  title   TEXT NOT NULL,
  body    TEXT NOT NULL,
  tags    TEXT NOT NULL DEFAULT '[]',
  restored_from INTEGER,
  at      TEXT NOT NULL,
  PRIMARY KEY (note_id, rev)
);

CREATE TABLE IF NOT EXISTS quiz_sets (
  id         TEXT PRIMARY KEY,
  note_id    TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  note_rev   INTEGER NOT NULL,
  created_by TEXT NOT NULL,
  cards      TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL
);

-- Existing grades cannot be edited. Corrections append another event.
-- Enforced in SQLite itself, not only by the module that writes it.
CREATE TRIGGER IF NOT EXISTS review_log_append_only_update
BEFORE UPDATE ON review_log
BEGIN
  SELECT RAISE(ABORT, 'review_log is append-only: history is fact, parameters are interpretation');
END;

CREATE UNIQUE INDEX IF NOT EXISTS idx_materials_path ON materials (path);
CREATE INDEX IF NOT EXISTS idx_notes_updated ON notes (updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_review_due ON review_state (due);
CREATE INDEX IF NOT EXISTS idx_events_note ON events (note_id, at DESC);
`

/**
 * Columns added by v3, in `ALTER TABLE ... ADD COLUMN` form.
 *
 * Kept as data (not prose) so `migrateSchema()` and the schema test read the
 * same list: a fresh database gets them from `SCHEMA_SQL`, an old one gets
 * exactly these statements.
 */
export const V3_NOTE_COLUMNS = Object.freeze([
  ['source_page_end', 'INTEGER'],
  ['source_material_id', 'TEXT'],
  ['source_para_start', 'INTEGER'],
  ['source_para_end', 'INTEGER'],
  ['images', "TEXT NOT NULL DEFAULT '[]'"],
  ['selection_id', 'TEXT'],
  ['origin', "TEXT NOT NULL DEFAULT 'model'"],
])

/** Columns added by v3 on `events`. */
export const V3_EVENT_COLUMNS = Object.freeze([['actor', 'TEXT']])

/**
 * Columns added by v4 on `notes`.
 *
 * `rev` counts the note's versions (1 = as created) and `model_rev` names the
 * version the model wrote last, so "回退到模型原稿" is a pointer move, not a
 * copy kept in a second place.
 */
export const V4_NOTE_COLUMNS = Object.freeze([
  ['rev', 'INTEGER NOT NULL DEFAULT 1'],
  ['model_rev', 'INTEGER'],
])

/**
 * Columns added by v5 on `materials` (the ordering slot).
 *
 * A column, not a tag: the sort key has to be numeric and nullable, and
 * "未定位" has to be distinguishable from "the user set it to 0". Tags are a
 * shared vocabulary for subject/theme; a position is a per-material scalar.
 */
export const V5_MATERIAL_COLUMNS = Object.freeze([
  ['order_key', 'REAL'],
  ['order_label', 'TEXT'],
  ['order_kind', "TEXT CHECK (order_kind IN ('index', 'date', 'manual'))"],
  ['order_source', "TEXT CHECK (order_source IN ('path', 'user'))"],
  ['order_set_at', 'TEXT'],
])

/**
 * Columns added by v6.
 *
 * `review_state.params_version` answers "which parameter set produced this
 * schedule" per note; `activateParams()` rewrites it together with the numbers
 * so the two can never disagree.
 */
export const V6_REVIEW_STATE_COLUMNS = Object.freeze([
  ['params_version', 'TEXT'],
])

/**
 * Columns added to `graph_edges` by v7.
 *
 * `relation` gets a constant default so every existing row is immediately valid
 * (`subordinate` — see the header); `evidence` and `batch_id` stay NULL for old
 * rows because inventing either would be a lie about how those edges were made.
 */
/**
 * Columns added to `graph_edges` by v8: where the evidence came from, and the
 * anchor that makes a model-written edge clickable back to the source text.
 *
 * `relation` gains a fifth allowed value (`related`) in v8 for fresh databases;
 * an upgraded database keeps its v7 CHECK, which is why nothing in the code
 * depends on the CHECK accepting `related` — the tool rejects values the schema
 * may not know instead of relying on the constraint.
 */
export const V8_GRAPH_EDGE_COLUMNS = Object.freeze([
  ['evidence_kind', "TEXT CHECK (evidence_kind IN ('anchor', 'user-statement'))"],
  ['evidence_material_id', 'TEXT'],
  ['evidence_page', 'INTEGER'],
  ['evidence_para_start', 'INTEGER'],
  ['evidence_para_end', 'INTEGER'],
])

export const V7_GRAPH_EDGE_COLUMNS = Object.freeze([
  ['relation', "TEXT NOT NULL DEFAULT 'subordinate' CHECK (relation IN ('subordinate', 'prerequisite', 'derivation', 'contrast'))"],
  ['evidence', 'TEXT'],
  ['batch_id', 'TEXT'],
])

/**
 * Indexes that reference v3 columns, so they run AFTER the migration.
 *
 * A `CREATE INDEX` on a column a v2 database does not have yet would throw,
 * which is exactly the kind of "upgrade crashed halfway" bug this split
 * avoids.
 */
export const POST_MIGRATION_SQL = `
-- SQLite AFTER DELETE runs after the parent row has gone, in the same statement.
CREATE TRIGGER IF NOT EXISTS review_log_append_only_delete
BEFORE DELETE ON review_log WHEN EXISTS (SELECT 1 FROM notes WHERE id = OLD.note_id)
BEGIN
  SELECT RAISE(ABORT, 'review_log is append-only while the note exists');
END;

CREATE TRIGGER IF NOT EXISTS notes_delete_review_log
AFTER DELETE ON notes
BEGIN
  DELETE FROM review_log WHERE note_id = OLD.id;
END;

CREATE INDEX IF NOT EXISTS idx_notes_source ON notes (source_material_id, source_page);
CREATE INDEX IF NOT EXISTS idx_notes_selection ON notes (selection_id);
CREATE INDEX IF NOT EXISTS idx_notes_origin ON notes (origin, updated_at DESC);
-- v5: reading order is (material order → page → paragraph start); this index
-- serves the first key and lets the NULL-last rule stay a plain ORDER BY.
CREATE INDEX IF NOT EXISTS idx_materials_order ON materials (order_key);
-- v6: replay reads one note's history in time order, and the whole ledger when
-- a parameter version changes.
CREATE INDEX IF NOT EXISTS idx_review_log_note ON review_log (note_id, at, id);
CREATE INDEX IF NOT EXISTS idx_review_log_at ON review_log (at);
-- v7: batch undo reads one batch's ops newest-first.
CREATE INDEX IF NOT EXISTS idx_edge_ops_batch ON edge_ops (batch_id, id);
CREATE INDEX IF NOT EXISTS idx_graph_edges_relation ON graph_edges (relation);
`

/**
 * Add one column when the table does not have it yet.
 *
 * @param {DatabaseSync} db
 * @param {string} table
 * @param {string} column
 * @param {string} declaration SQL type + default.
 * @returns {boolean} Whether an `ALTER TABLE` ran.
 */
function ensureColumn(db, table, column, declaration) {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all().map((row) => row.name)
  if (columns.includes(column)) return false
  db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${declaration}`)
  return true
}

/**
 * Bring an existing database up to `SCHEMA_VERSION` without losing rows.
 *
 * Every step is guarded by `PRAGMA user_version`, and each column addition is
 * idempotent on its own, so an interrupted upgrade re-runs cleanly.
 *
 * @param {DatabaseSync} db Open connection after `SCHEMA_SQL` was applied.
 * @param {number} fromVersion Version read before `SCHEMA_SQL`.
 * @returns {string[]} Human-readable list of what was applied (for the log/tests).
 */
/** Does the live `graph_edges` CHECK accept `related`? */
function relationCheckAllowsRelated(db) {
  const row = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'graph_edges'").get()
  return typeof row?.sql === 'string' && row.sql.includes("'related'")
}

/** Rebuild `graph_edges` with the current DDL, copying every row as-is. */
function rebuildGraphEdges(db) {
  const columns = [
    'id', 'from_note', 'to_note', 'basis', 'origin', 'created_at', 'relation', 'evidence', 'batch_id',
    'evidence_kind', 'evidence_material_id', 'evidence_page', 'evidence_para_start', 'evidence_para_end',
  ].join(', ')
  db.exec('SAVEPOINT rebuild_graph_edges')
  try {
    db.exec(GRAPH_EDGES_DDL.replace('CREATE TABLE IF NOT EXISTS graph_edges', 'CREATE TABLE graph_edges_v8'))
    db.exec(`INSERT INTO graph_edges_v8 (${columns}) SELECT ${columns} FROM graph_edges`)
    db.exec('DROP TABLE graph_edges')
    db.exec('ALTER TABLE graph_edges_v8 RENAME TO graph_edges')
    db.exec('RELEASE rebuild_graph_edges')
  } catch (error) {
    db.exec('ROLLBACK TO rebuild_graph_edges; RELEASE rebuild_graph_edges')
    throw error
  }
}

/** Repoint live anchors within the caller's material relocation transaction. */
export function rebindMaterialReferences(db, source, target) {
  db.prepare(`UPDATE note_sources SET material_id = ?, path = ?
    WHERE material_id = ? OR (material_id IS NULL AND path = ?)`)
    .run(target.id, target.path, source.id, source.path)
  db.prepare(`UPDATE notes SET source_material_id = ?, source_path = ?
    WHERE source_material_id = ? OR (source_material_id IS NULL AND source_path = ?)`)
    .run(target.id, target.path, source.id, source.path)
  if (source.id !== target.id) {
    db.prepare('UPDATE graph_edges SET evidence_material_id = ? WHERE evidence_material_id = ?').run(target.id, source.id)
  }
}

export function canonicalMaterialId(db, id) {
  return db.prepare('SELECT material_id FROM material_aliases WHERE id = ?').get(id)?.material_id ?? id
}

export function migrateSchema(db, fromVersion) {
  const applied = []
  if (fromVersion >= SCHEMA_VERSION) return applied
  if (fromVersion < 16) {
    // Add before older replay migrations use the shared state writer.
    ensureColumn(db, 'review_state', 'learning_step', 'INTEGER NOT NULL DEFAULT 0')
    ensureColumn(db, 'review_state', 'good_count', 'INTEGER NOT NULL DEFAULT 0')
    db.exec('UPDATE review_state SET learning_step = -1, good_count = 0')
    upgradeLearningParams(db)
  }

  if (fromVersion < 3) {
    for (const [column, declaration] of V3_NOTE_COLUMNS) {
      if (ensureColumn(db, 'notes', column, declaration)) applied.push(`notes.${column}`)
    }
    for (const [column, declaration] of V3_EVENT_COLUMNS) {
      if (ensureColumn(db, 'events', column, declaration)) applied.push(`events.${column}`)
    }
  }
  if (fromVersion < 4) {
    for (const [column, declaration] of V4_NOTE_COLUMNS) {
      if (ensureColumn(db, 'notes', column, declaration)) applied.push(`notes.${column}`)
    }
  }
  if (fromVersion < 5) {
    for (const [column, declaration] of V5_MATERIAL_COLUMNS) {
      if (ensureColumn(db, 'materials', column, declaration)) applied.push(`materials.${column}`)
    }
  }
  if (fromVersion < 6) {
    for (const [column, declaration] of V6_REVIEW_STATE_COLUMNS) {
      if (ensureColumn(db, 'review_state', column, declaration)) applied.push(`review_state.${column}`)
    }
  }
  if (fromVersion < 7) {
    for (const [column, declaration] of V7_GRAPH_EDGE_COLUMNS) {
      if (ensureColumn(db, 'graph_edges', column, declaration)) applied.push(`graph_edges.${column}`)
    }
  }
  if (fromVersion < 9) {
    if (ensureColumn(db, 'note_revisions', 'restored_from', 'INTEGER')) applied.push('note_revisions.restored_from')
  }
  if (fromVersion < 8) {
    for (const [column, declaration] of V8_GRAPH_EDGE_COLUMNS) {
      if (ensureColumn(db, 'graph_edges', column, declaration)) applied.push(`graph_edges.${column}`)
    }
    // The v7 CHECK only allowed four relation values, and SQLite cannot alter a
    // CHECK. Rebuild the table: every row is copied verbatim (old subordinate /
    // contrast rows untouched), only the constraint widens. No-op when the
    // constraint already accepts `related` (a fresh v8 database).
    if (!relationCheckAllowsRelated(db)) {
      rebuildGraphEdges(db)
      applied.push('graph_edges:rebuilt-for-related')
    }
  }
  // v10 放在最后：老库的 source_* 列要等前面补列步骤跑完才存在（v2 升级实测踩过）。
  if (fromVersion < 10) {
    db.exec(`
      INSERT OR IGNORE INTO note_sources
        (note_id, ord, material_id, path, page, page_end, para_start, para_end, selection_id)
      SELECT id, 0, source_material_id, source_path, source_page, source_page_end,
             source_para_start, source_para_end, selection_id
      FROM notes
      WHERE source_material_id IS NOT NULL OR source_path IS NOT NULL OR source_page IS NOT NULL
    `)
    applied.push('v10: note_sources 表 + 从老列迁入第一来源')
  }
  if (fromVersion < 11) {
    ensureColumn(db, 'note_sources', 'quote_text', 'TEXT')
    ensureColumn(db, 'note_sources', 'quote_verified', 'INTEGER NOT NULL DEFAULT 0 CHECK (quote_verified IN (0, 1))')
    // Preserve existing anchors, including notes with more than one source.
    // An old body may have been edited, so this backfill records no verification.
    db.exec(`
      INSERT INTO note_sources (note_id, ord, material_id, path, page, page_end, para_start, para_end, selection_id)
      SELECT id, 0, source_material_id, source_path, source_page, source_page_end, source_para_start, source_para_end, selection_id
      FROM notes WHERE NOT EXISTS (SELECT 1 FROM note_sources WHERE note_id = notes.id);
      UPDATE note_sources SET quote_text = (SELECT body FROM notes WHERE id = note_sources.note_id)
      WHERE quote_text IS NULL
        AND ord = (SELECT MIN(first.ord) FROM note_sources AS first WHERE first.note_id = note_sources.note_id);
    `)
    applied.push('v11: addendum + quote text and verification')
  }
  if (fromVersion < 12) {
    // A PDF selection's original text stays available even if its first
    // revision is about to gain the legacy explanation.
    db.exec(`UPDATE note_sources SET quote_text = COALESCE(
      (SELECT body FROM note_revisions WHERE note_id = note_sources.note_id AND rev = 1 AND action = 'create'),
      quote_text) WHERE ord = 0 AND selection_id IS NOT NULL AND quote_verified = 0`)
    for (const table of ['notes', 'note_revisions']) {
      const columns = db.prepare(`PRAGMA table_info(${table})`).all()
      if (!columns.some((column) => column.name === 'addendum')) continue
      // Preserve every character and revision number. The transaction and
      // pre-upgrade backup cover the body update and column removal together.
      db.exec(`UPDATE ${table} SET body = CASE
        WHEN body = '' THEN addendum
        ELSE body || char(10) || char(10) || addendum END
        WHERE addendum <> ''`)
      db.exec(`ALTER TABLE ${table} DROP COLUMN addendum`)
    }
    applied.push('v12: unified editable note body')
  }
  if (fromVersion < 13) {
    ensureColumn(db, 'review_state', 'stability_fast', 'REAL NOT NULL DEFAULT 0')
    upgradeDefaultParams(db)
    applied.push('v13: FSRS-7 memory state')
  }
  if (fromVersion < 14) {
    for (const table of ['notes', 'note_revisions']) {
      const columns = db.prepare(`PRAGMA table_info(${table})`).all()
      if (columns.some(({ name }) => name === 'form')) db.exec(`ALTER TABLE ${table} DROP COLUMN form`)
    }
    db.exec(`
      UPDATE review_state SET preset = 'quiz' WHERE preset = 'read';
      UPDATE note_revisions
         SET changed = (SELECT json_group_array(value ORDER BY key)
                          FROM json_each(note_revisions.changed) WHERE value <> 'form')
       WHERE EXISTS (SELECT 1 FROM json_each(note_revisions.changed) WHERE value = 'form');
    `)
    applied.push('v14: unified note review')
  }
  if (fromVersion < 15) {
    upgradeIntradaySchedules(db)
    applied.push('v15: intraday review schedules')
  }
  if (fromVersion < 16) {
    const columns = new Set(db.prepare('PRAGMA table_info(review_state)').all().map(row => row.name))
    if (!columns.has('learning_step') || !columns.has('good_count') ||
        db.prepare('SELECT 1 FROM review_state WHERE learning_step != -1 OR good_count != 0 LIMIT 1').get()) {
      throw new Error('v16 learning migration read-back failed')
    }
    applied.push('v16: learning state, legacy rows graduated')
  }
  if (fromVersion < 18) {
    // v17 prohibited even deleting an orphan. Install the scoped guard after cleanup.
    db.exec(`
      DROP TRIGGER IF EXISTS review_log_append_only_delete;
      DELETE FROM review_log WHERE NOT EXISTS (SELECT 1 FROM notes WHERE id = review_log.note_id);
    `)
    applied.push('v18: remove grades of deleted notes')
  }
  return applied
}

/**
 * Open (or create) a study-notes database and apply the schema.
 *
 * Cross-platform notes:
 * - WAL is a per-database file pair (`-wal`, `-shm`) next to the DB. It is
 *   faster and safer against a half-written page, but it is NOT supported on
 *   network shares / some synced folders — if the data dir lives on one, the
 *   pragma silently stays on `delete` journal, which is fine (we read the
 *   result back instead of assuming).
 * - `PRAGMA foreign_keys` is per-connection and OFF by default; we turn it on
 *   so deleting a note cannot leave orphan review rows.
 * - The path is passed as a plain OS path. Windows paths must not be
 *   prefixed with `file://`.
 *
 * @param {string} file Absolute database path, or `':memory:'`.
 * @returns {DatabaseSync} Open connection (caller owns `close()`).
 */
export function openDatabase(file) {
  const db = new DatabaseSync(file)
  try {
    db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL')
    const version = () => Number(db.prepare('PRAGMA user_version').get().user_version)
    const current = version()
    if (current > SCHEMA_VERSION) {
      throw new Error(
        `study-notes database schema v${current} is newer than this plugin supports (v${SCHEMA_VERSION}); upgrade the plugin instead of downgrading the data`,
      )
    }
    if (current === SCHEMA_VERSION) return db

    const existing = file !== ':memory:' && (current > 0 || db.prepare(
      "SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'notes'",
    ).get() !== undefined)
    if (existing) db.exec('PRAGMA locking_mode = EXCLUSIVE')
    db.exec('BEGIN EXCLUSIVE')
    try {
      // Recheck under lock in case another opener finished the upgrade.
      const from = version()
      if (from > SCHEMA_VERSION) throw new Error(`unsupported study-notes schema v${from}`)
      if (from < SCHEMA_VERSION) {
        if (existing) backupBeforeMigration(file, db)
        db.exec(SCHEMA_SQL)
        migrateSchema(db, from)
        db.exec(POST_MIGRATION_SQL)
        db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`)
      }
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
    if (!existing) return db
  } catch (error) {
    db.close()
    throw error
  }
  // Closing releases the exclusive WAL locks before returning a normal connection.
  db.close()
  return openDatabase(file)
}

function backupBeforeMigration(file, db) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const backup = `${file}.bak-${stamp}`
  const copied = []
  try {
    // The exclusive connection holds WAL and checkpoint locks while copying.
    // With a rollback journal there are no WAL sidecars to preserve.
    for (const suffix of ['', '-wal', '-shm']) {
      if (suffix !== '' && !existsSync(file + suffix)) continue
      copyFileSync(file + suffix, backup + suffix, constants.COPYFILE_EXCL)
      copied.push(backup + suffix)
    }
    const check = new DatabaseSync(backup, { readOnly: true })
    try {
      if (check.prepare('PRAGMA quick_check').get().quick_check !== 'ok' ||
          check.prepare('PRAGMA user_version').get().user_version !== db.prepare('PRAGMA user_version').get().user_version) {
        throw new Error('pre-migration backup verification failed')
      }
      for (const { name } of db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%'").all()) {
        const quoted = '"' + name.replaceAll('"', '""') + '"'
        if (check.prepare(`SELECT count(*) AS n FROM ${quoted}`).get().n !== db.prepare(`SELECT count(*) AS n FROM ${quoted}`).get().n) {
          throw new Error(`pre-migration backup row count mismatch: ${name}`)
        }
      }
    } finally { check.close() }
  } catch (error) {
    for (const target of copied) unlinkSync(target)
    throw error
  }
}

/**
 * The journal mode SQLite actually settled on (a read-back, not an
 * assumption — see the WAL caveat above).
 *
 * @param {DatabaseSync} db
 * @returns {string}
 */
export function journalMode(db) {
  return String(db.prepare('PRAGMA journal_mode').get()?.journal_mode ?? 'unknown')
}

/**
 * Insert one note plus its initial review row in a single transaction.
 *
 * The whole write is one transaction: a note without its review row would be
 * invisible to review scheduling, and a review row without its note would be
 * an orphan — the rollback covers both.
 *
 * @param {DatabaseSync} db
 * @param {{
 *   id: string,
 *   title: string,
 *   body?: string,
 *   sourcePath?: string|null,
 *   sourcePage?: number|null,
 *   sourcePageEnd?: number|null,
 *   sourceMaterialId?: string|null,
 *   sourceParaStart?: number|null,
 *   sourceParaEnd?: number|null,
 *   tags?: string[],
 *   images?: string[],
 *   selectionId?: string|null,
 *   origin?: 'user'|'model'|'pipeline',
 *   skillName?: string|null,
 *   skillVersion?: string|null,
 *   due?: string|null,
 *   now?: string,
 * }} input
 * @param {() => void} [afterInsert] Write dependent rows within this transaction.
 * @returns {{ id: string, created_at: string }}
 */
export function insertNote(db, input, afterInsert) {
  const now = input.now ?? new Date().toISOString()
  const tags = JSON.stringify(uniqueStrings(input.tags))
  const images = JSON.stringify(uniqueStrings(input.images))
  const origin = input.origin ?? 'model'
  db.exec('BEGIN IMMEDIATE')
  try {
    db.prepare(
      `INSERT INTO notes (id, title, body, source_path, source_page, source_page_end, source_material_id,
                          source_para_start, source_para_end, tags, images, selection_id, origin,
                          skill_name, skill_version, rev, model_rev, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      input.id,
      input.title,
      input.body ?? '',
      input.sourcePath ?? null,
      input.sourcePage ?? null,
      input.sourcePageEnd ?? null,
      input.sourceMaterialId ?? null,
      input.sourceParaStart ?? null,
      input.sourceParaEnd ?? null,
      tags,
      images,
      input.selectionId ?? null,
      origin,
      input.skillName ?? null,
      input.skillVersion ?? null,
      1,
      origin === 'user' ? null : 1,
      now,
      now,
    )
    db.prepare('INSERT INTO review_state (note_id, due) VALUES (?, ?)').run(
      input.id,
      input.due ?? null,
    )
    afterInsert?.()
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
  return { id: input.id, created_at: now }
}

/**
 * Trimmed, de-duplicated, non-empty strings — the one shape `tags` and
 * `images` accept.
 *
 * @param {unknown} values
 * @returns {string[]}
 */
export function uniqueStrings(values) {
  if (!Array.isArray(values)) return []
  const seen = new Set()
  for (const value of values) {
    if (typeof value !== 'string') continue
    const trimmed = value.trim()
    if (trimmed !== '') seen.add(trimmed)
  }
  return [...seen]
}

/**
 * Read one note together with its review row.
 *
 * @param {DatabaseSync} db
 * @param {string} id
 * @returns {object | undefined}
 */
export function getNote(db, id) {
  return db
    .prepare(
      `SELECT n.*, r.stability, r.difficulty, r.due, r.preset, r.last_grade, r.reviews, r.lapses, r.params_version
         FROM notes n LEFT JOIN review_state r ON r.note_id = n.id
        WHERE n.id = ?`,
    )
    .get(id)
}
