import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { SKILL_SKELETONS, SKILL_SUBJECTS } from './study-mode.js'

const subjectLabel = id => SKILL_SUBJECTS.find(subject => subject.id === id)?.label
const scopeLabel = id => id ? subjectLabel(id) + '组' : '所有组'
const pieces = [
  ...SKILL_SKELETONS.map(({ file, label }) => ({ file, label: label + ' · 所有组' })),
  ...SKILL_SUBJECTS.map(({ file, id }) => ({ file, label: '学科口径 · ' + scopeLabel(id) })),
]

export function createSkillContext(text, form) {
  return {
    id: randomUUID(), role: 'user', source: { kind: 'plugin:study-notes', form },
    content: [{ type: 'text', text }],
  }
}

function withNotice(result, text, form = 'notice') {
  return { ...result, additionalContexts: [...result.additionalContexts ?? [], createSkillContext(text, form)] }
}

function ruleNotice(value) {
  if (!value?.ok) return
  if (value.action === 'set_capture' && value.changed)
    return '学习笔记采纳条件已更新 · ' + (value.captureTrigger ? '原话含「' + value.captureTrigger + '」时记录' : '通用习惯直接记，本次要求仅用于当次')
  const removed = value.action === 'remove_rule'
  if (!removed && !(value.action === 'save_rule' && value.changed)) return
  const { skill, scope } = removed ? value : value.entry
  const label = SKILL_SKELETONS.find(piece => piece.id === skill)?.label
  return (removed ? '已撤回' : '已更新') + '学习笔记规则 · ' + label + ' · ' + scopeLabel(scope) + ' · #' + (removed ? value.ruleId : value.entry.id)
}

function fileContent(file) {
  try { return readFileSync(file, 'utf8') }
  catch (error) { return error.code === 'ENOENT' ? null : undefined }
}

// Observe only the active package files. The host carries the receipt on the
// originating tool result, including across nested tool dispatch and replay.
export function createSkillChangeObserver(skillsDir) {
  const active = new Map()
  return async (exec, next) => {
    if (!exec.agent?.session) return next()
    if (exec.name === 'study_explanation_feedback' || exec.name === 'study_skill_text') {
      const result = await next()
      if (result.isError) return result
      const text = exec.name === 'study_skill_text' ? result.value?.readReceipt : ruleNotice(result.value)
      return text ? withNotice(result, text, exec.name === 'study_skill_text' ? 'snapshot' : 'notice') : result
    }
    let targets
    if (exec.name === 'bash') {
      const command = exec.arguments?.command
      if (typeof command !== 'string') return next()
      const directoryNamed = command.includes('study-notes') && command.includes('skills')
      const named = pieces.filter(piece => command.includes(piece.file))
      targets = named.length || !directoryNamed ? named : pieces
    } else if (exec.name === 'write' || exec.name === 'edit') {
      const file = exec.arguments?.file_path
      targets = pieces.filter(piece => typeof file === 'string' && path.basename(file) === piece.file)
    } else return next()
    if (!targets.length) return next()

    const watched = targets.map(piece => {
      const file = path.join(skillsDir, piece.file)
      const pending = active.get(file) ?? new Set()
      const probe = { file, piece, before: fileContent(file), ambiguous: pending.size > 0 }
      for (const other of pending) other.ambiguous = true
      pending.add(probe)
      active.set(file, pending)
      return probe
    })
    try {
      const result = await next()
      const lines = []
      for (const { file, piece, before, ambiguous } of watched) {
        if (ambiguous || before === undefined) continue
        const after = fileContent(file)
        if (after === before || after === undefined) continue
        const verb = after === null ? '已移除' : before === null ? '已新增' : '已更新'
        lines.push(verb + '学习笔记 skill · ' + piece.label + ' · ' + piece.file)
      }
      return lines.length ? withNotice(result, lines.join('\n')) : result
    } finally {
      for (const probe of watched) {
        const pending = active.get(probe.file)
        pending.delete(probe)
        if (!pending.size) active.delete(probe.file)
      }
    }
  }
}
