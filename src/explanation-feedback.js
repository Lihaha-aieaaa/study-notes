/** Local feedback and adopted skill rules, separate from the notes database. */
import { DatabaseSync } from 'node:sqlite'

export const EXPLANATION_FEEDBACK_FILE = 'explanation-feedback.sqlite'

const entryColumns = 'id, skill, kind, quote, change, session_id AS sessionId, message_id AS messageId, reply_id AS replyId, created_at AS createdAt'
const ruleColumns = 'id, skill, scope, rule, updated_at AS updatedAt'

function ensureSchema(db) {
  db.exec('BEGIN IMMEDIATE')
  try {
    const columns = db.prepare('PRAGMA table_info(explanation_feedback)').all()
    const legacy = columns.length > 0 && !columns.some(({ name }) => name === 'skill')
    if (legacy) db.exec('ALTER TABLE explanation_feedback RENAME TO explanation_feedback_legacy')
    const preferenceColumns = db.prepare('PRAGMA table_info(skill_preferences)').all()
    const unscoped = preferenceColumns.length > 0 && !preferenceColumns.some(({ name }) => name === 'scope')
    if (unscoped) db.exec('ALTER TABLE skill_preferences RENAME TO skill_preferences_unscoped')
    db.exec(`CREATE TABLE IF NOT EXISTS explanation_feedback (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      skill TEXT NOT NULL CHECK (skill IN ('explain', 'quiz', 'split')),
      kind TEXT NOT NULL CHECK (kind IN ('correction', 'preference')),
      quote TEXT NOT NULL,
      change TEXT,
      session_id TEXT NOT NULL,
      message_id TEXT NOT NULL,
      reply_id TEXT,
      created_at TEXT NOT NULL,
      UNIQUE(session_id, message_id, skill)
    );
    CREATE TABLE IF NOT EXISTS capture_policy (
      id INTEGER PRIMARY KEY CHECK (id = 1), trigger_text TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS skill_preferences (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      skill TEXT NOT NULL CHECK (skill IN ('explain', 'quiz', 'split')),
      scope TEXT NOT NULL DEFAULT '',
      rule TEXT NOT NULL,
      session_id TEXT NOT NULL,
      message_id TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(skill, scope, rule)
    );`)
    if (unscoped) db.exec(`
      INSERT INTO skill_preferences (id, skill, rule, session_id, message_id, updated_at)
      SELECT id, skill, rule, session_id, message_id, updated_at FROM skill_preferences_unscoped;
      INSERT INTO sqlite_sequence(name, seq)
      SELECT 'skill_preferences', seq FROM sqlite_sequence WHERE name = 'skill_preferences_unscoped'
        AND NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE name = 'skill_preferences');
      UPDATE sqlite_sequence SET seq = max(seq, coalesce(
        (SELECT seq FROM sqlite_sequence WHERE name = 'skill_preferences_unscoped'), 0
      )) WHERE name = 'skill_preferences';
      DROP TABLE skill_preferences_unscoped;
    `)
    if (legacy) db.exec(`
      INSERT INTO explanation_feedback (id, skill, kind, quote, change, session_id, message_id, reply_id, created_at)
      SELECT id, 'explain', kind, quote, change, session_id, message_id, reply_id, created_at
      FROM explanation_feedback_legacy;
      INSERT INTO sqlite_sequence(name, seq)
      SELECT 'explanation_feedback', seq FROM sqlite_sequence
      WHERE name = 'explanation_feedback_legacy'
        AND NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE name = 'explanation_feedback');
      UPDATE sqlite_sequence SET seq = max(seq, coalesce(
        (SELECT seq FROM sqlite_sequence WHERE name = 'explanation_feedback_legacy'), 0
      )) WHERE name = 'explanation_feedback';
      DROP TABLE explanation_feedback_legacy;
    `)
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

export function createExplanationFeedbackStore(file) {
  let db
  function connection() {
    if (db) return db
    const opened = new DatabaseSync(file)
    try {
      opened.exec('PRAGMA busy_timeout = 5000')
      ensureSchema(opened)
    } catch (error) {
      opened.close()
      throw error
    }
    db = opened
    return db
  }

  function rules(skill, group = '') {
    return connection().prepare(`SELECT ${ruleColumns} FROM skill_preferences
      WHERE skill = ? AND scope IN ('', ?) ORDER BY id`).all(skill, group)
  }

  return {
    record({ skill = 'explain', kind, quote, change, sessionId, messageId, replyId }) {
      return connection().prepare(`
        INSERT INTO explanation_feedback (skill, kind, quote, change, session_id, message_id, reply_id, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(session_id, message_id, skill) DO UPDATE SET message_id = excluded.message_id
        RETURNING ${entryColumns}
      `).get(skill, kind, quote, change, sessionId, messageId, replyId, new Date().toISOString())
    },
    list({ skill = 'explain', limit, before }) {
      const database = connection()
      return before === undefined
        ? database.prepare(`SELECT ${entryColumns} FROM explanation_feedback WHERE skill = ? ORDER BY id DESC LIMIT ?`).all(skill, limit)
        : database.prepare(`SELECT ${entryColumns} FROM explanation_feedback WHERE skill = ? AND id < ? ORDER BY id DESC LIMIT ?`).all(skill, before, limit)
    },
    withdraw(id, skill = 'explain') {
      return connection().prepare('DELETE FROM explanation_feedback WHERE id = ? AND skill = ?').run(id, skill).changes > 0
    },
    rules,
    captureTrigger() {
      return connection().prepare('SELECT trigger_text FROM capture_policy WHERE id = 1').get()?.trigger_text ?? ''
    },
    setCaptureTrigger(trigger) {
      connection().prepare('INSERT INTO capture_policy VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET trigger_text = excluded.trigger_text').run(trigger)
    },
    saveRule({ skill, scope = '', rule, ruleId, sessionId, messageId }, fits) {
      const database = connection()
      database.exec('BEGIN IMMEDIATE')
      try {
        const entries = database.prepare(`SELECT ${ruleColumns} FROM skill_preferences
          WHERE skill = ? AND scope = ?`).all(skill, scope)
        const same = entries.find((entry) => entry.rule === rule)
        let result
        if (ruleId !== undefined && !entries.some((entry) => entry.id === ruleId)) {
          result = { ok: false, code: 'rule-not-found' }
        } else if (same) {
          result = (ruleId === undefined || same.id === ruleId)
            ? { ok: true, entry: same, changed: false }
            : { ok: false, code: 'rule-already-exists' }
        } else {
          const now = new Date().toISOString()
          const entry = ruleId === undefined
            ? database.prepare(`INSERT INTO skill_preferences (skill, scope, rule, session_id, message_id, updated_at)
              VALUES (?, ?, ?, ?, ?, ?) RETURNING ${ruleColumns}`).get(skill, scope, rule, sessionId, messageId, now)
            : database.prepare(`UPDATE skill_preferences SET rule = ?, session_id = ?, message_id = ?, updated_at = ?
              WHERE skill = ? AND scope = ? AND id = ? RETURNING ${ruleColumns}`).get(rule, sessionId, messageId, now, skill, scope, ruleId)
          // The final, stable ID is part of the text charged to the skill budget.
          const affected = scope === ''
            ? database.prepare('SELECT DISTINCT scope FROM skill_preferences WHERE skill = ?').all(skill)
            : [{ scope }]
          if (!affected.every(group => fits(rules(skill, group.scope)))) {
            database.exec('ROLLBACK')
            return { ok: false, code: 'skill-budget-exceeded' }
          }
          result = { ok: true, entry, changed: true }
        }
        database.exec('COMMIT')
        return result
      } catch (error) {
        database.exec('ROLLBACK')
        throw error
      }
    },
    removeRule(skill, ruleId, scope = '') {
      return connection().prepare('DELETE FROM skill_preferences WHERE skill = ? AND id = ? AND scope = ?').run(skill, ruleId, scope).changes > 0
    },
    close() {
      db?.close()
      db = undefined
    },
  }
}
