import { formatSkillPreferences, PREFERENCE_SKILLS, SKILL_MAX_CHARS, SKILL_SKELETONS, SKILL_SUBJECTS } from '../study-mode.js'
import { defineTool } from './define.js'

// Keep the same page length as study_note_find.
const PAGE_SIZE = 20

function textOf(message) {
  return message.content.filter((block) => block.type === 'text').map((block) => block.text).join('\n')
}

function currentTurn(exec) {
  const session = exec?.agent?.session
  const messages = session?.deriveMessages?.()
  if (!session?.header?.id || !Array.isArray(messages)) return null
  // Only a real user message can supply a quote or authorize a change.
  const index = messages.findLastIndex((message) => message.role === 'user' && message.source?.kind === 'user')
  if (index < 0 || !messages[index].id) return null
  const message = messages[index]
  const reply = messages.slice(0, index).findLast((candidate) => candidate.role === 'assistant' && textOf(candidate).trim())
  return {
    sessionId: session.header.id,
    messageId: message.id,
    text: textOf(message),
    replyId: reply?.id ?? null,
    replyText: reply ? textOf(reply) : '',
  }
}

const acceptedReply = /^(?:好[，,\s]*)?(?:确认(?:采纳|保存|撤回)?(?:这条(?:规则)?)?|同意(?:采纳|保存|撤回)?|采纳(?:这条(?:规则)?)?|好|行|可以|就这样|(?:就)?按这(?:个|条|版)(?:来|改|记|保存))\s*[吧。！!]*$/u
const recordWords = /写入|写进|记到|记进|记入|加到|加入|采纳|保存|改成|改为|更新/u
const removeWords = /撤回|删除|移除/u
const denied = /不要|不想|不用|不必|暂不|不采纳|不同意|先别|别记|别改|别保存|别删除|别撤回/u

const discussion = /[？?]|(?:如果|假设|比如|例如)(?:有人|别人|用户|我)?说|举个例子|别人用|会怎么样|是怎么|是否|能不能说/u
// Group identity comes from the registered skill groups. Course titles are never group IDs.
const groupIds = SKILL_SUBJECTS.map(group => group.id)
const scopeLabel = scope => scope ? SKILL_SUBJECTS.find(group => group.id === scope)?.label + '组' : '所有组'
function namedScope(text, active) {
  const found = SKILL_SUBJECTS.filter(({ label, id }) => {
    if (text.includes(label + '组') || text.includes(label + '技能组')) return true
    const topics = ['讲解', '出题', '拆分', '解释', '推导']
    return id !== 'general' && (topics.some(topic => text.includes(label + '的' + topic) || text.includes(label + topic))
      || ['讲', '讲解', '解释'].some(verb => text.includes(verb + label + '时'))
      || ['仅在', '只在', '仅限', '只限'].some(limit => text.endsWith(limit + label) || ['时', '：', '，', '。'].some(end => text.includes(limit + label + end))))
  })
  if (found.length > 1) return null
  if (found.length === 1) return found[0].id
  if (/所有组|各组通用|跨组通用/u.test(text)) return ''
  if (/当前组|本组|这个组|这组的/u.test(text)) return active || null
  // An unregistered named group cannot silently become a cross-group habit.
  if (/[\p{Script=Han}A-Za-z](?:技能组|组(?:的|里|中|时|讲解|出题|拆分))|(?:仅限|只限|只在|仅在)[^。！？；，,]{1,12}(?:组|课程|课)/u.test(text)) return null
  return undefined
}

function captureCommand(text, trigger) {
  if (discussion.test(text) || /别(?:改|设|恢复)|不要(?:改|设|恢复)|暂不/u.test(text) || !/记|保存|采纳|写入|收录|加[入进]|触发词/u.test(text)) return false
  if (!trigger) {
    if (/(?:才|才能)(?:记|保存|加|写|收录)/u.test(text)) return false
    return /(?:通用|一般|长期|可复用)(?:的)?(?:习惯|偏好|要求|规则)[^。！？；]{0,12}(?:直接|自动|就)(?:记|存|保存|收录|写入)|恢复默认|改回默认|切回默认/u.test(text)
  }
  const quoted = [...text.matchAll(/[「“"']([^」”"']+)[」”"']/gu)].map(match => match[1])
  return /只有|只在|仅在|才(?:记|保存|把|加|写|收录)|触发词.{0,6}(?:改|设)/u.test(text)
    && (quoted.length ? quoted.includes(trigger) : text.includes(trigger))
}

function confirmsRule(turn, { skill, rule, ruleId, removing }) {
  const label = SKILL_SKELETONS.find((piece) => piece.id === skill).label
  const text = turn.text.trim()
  const command = rule ? text.replace(rule, '') : text
  if (denied.test(command) || discussion.test(command)) return false
  const refersToSkill = command.includes(label) || new RegExp(`\\b${skill}\\b`, 'i').test(command)
  const refersToId = ruleId === undefined || new RegExp(`(?:[#＃]|第|规则|编号)\\s*${ruleId}(?![0-9])`, 'u').test(command)
  const namesRule = /规则|技能|skill/i.test(command) || (ruleId !== undefined && !/反馈/u.test(command))
  if (refersToId && namesRule && (removing
    ? removeWords.test(command) && refersToSkill
    : text.includes(rule) && recordWords.test(command) && refersToSkill)) return true

  // A short reply can answer only the one explicitly displayed proposal.
  if (!acceptedReply.test(text)) return false
  const proposals = turn.replyText.split('\n').map(line => line.trim()).filter(line => line.startsWith('拟采纳（') || line.startsWith('拟修改（') || line.startsWith('拟撤回（'))
  if (proposals.length !== 1) return false
  const expected = removing ? `拟撤回（${label} #${ruleId}）`
    : ruleId === undefined ? `拟采纳（${label}）：${rule}` : `拟修改（${label} #${ruleId}）：${rule}`
  return proposals[0] === expected
}

const errors = {
  unavailable: '当前无法使用学习反馈和规则。',
  'invalid-rule-scope': '请指明所有组或一个已注册的技能组；同编号规则保留原适用范围。',
  'no-user-message': '当前会话没有可核对的用户消息。',
  'quote-not-in-current-message': '请提供本轮用户消息中的逐字原话。',
  'no-previous-explanation': '当前会话还没有可关联的回复。',
  'invalid-arguments': '学习反馈或规则操作缺少必要参数。',
  'not-found': '这条反馈不存在，可能已经撤回。',
  'rule-not-found': '该技能没有这个规则编号，请先查看规则。',
  'rule-not-confirmed': '未写入。当前消息未确认所请求的操作；请核对操作、篇目、编号和提案。',
  'rule-already-exists': '这篇技能已有一条相同规则，可以合并重复条目。',
  'skill-budget-exceeded': '加入后会超出该篇技能的现有字数上限。请先给出合并或缩短现有规则的方案。',
}

export function createExplanationFeedbackTool(store, baseSkillChars = () => 0, getSubject = () => '') {
  return defineTool({
    name: 'study_explanation_feedback',
    description: '管理讲解、出题、拆分的个人规则。用户表达可复用习惯（如「讲解时注意把图放回段落」），直接 list 对应篇；同主题明确就用原 ruleId 合并、保留其他约定，新主题用一句话提炼，保留用户的限定，不自行加例子或要求。结合上下文判断：用户指出反复出现的问题也可以是长期反馈。仅限当次的请求、引用、假设和询问不写。一句回报篇名、编号和改动，无须再问。'
      + '默认可复用的偏好适用于所有组。点名物理等技能组或说本组时，只写该组。按规则编号修改或撤回时保留原范围。未注册的组请说明，课程名称不用于切换组。'
      + '询问规则用 list 列出真实编号。条件不清或多个目标才问。用户可用 set_capture 改本机三篇通用的采纳条件，仅当用户主动指定触发词才传该词；「通用习惯直接记，这次的要求只用这次」传空串。回执说出具体条件。'
      + '仅当建议由你主动发起时，写一行「拟采纳（讲解）：规则全文」「拟修改（出题 #编号）：新规则全文」或「拟撤回（拆分 #编号）」等用户确认。用户自己表达的通用习惯直接执行。'
      + 'record 留反馈；withdraw 撤回反馈；remove_rule 撤回指定规则。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        action: { type: 'string', enum: ['record', 'list', 'withdraw', 'save_rule', 'remove_rule', 'set_capture'] },
        skill: { type: 'string', enum: [...PREFERENCE_SKILLS], description: 'explain 讲解 / quiz 出题 / split 拆分。旧讲解反馈接口可省略；规则操作必须指定。' },
        scope: { type: 'string', enum: ['all', ...groupIds], description: '规则范围。all 表示所有组；已注册的组名仅用于用户明确限定范围时。未限定时省略 scope（包括当前为通用组时）。list 省略时返回公共和当前组的规则。' },
        trigger: { type: 'string', description: '仅 set_capture：用户指定的原文触发词，空串表示通用习惯直接记，本次要求仅用于当次。' },
        kind: { type: 'string', enum: ['correction', 'preference'], description: 'record 必填。' },
        quote: { type: 'string', description: 'record/withdraw 必填，逐字引用当前用户原话。规则操作可省略；提供时须是本轮原话，仅用于核对来源。' },
        change: { type: 'string', description: 'correction 必填，一句话说明本轮实际改了什么。' },
        id: { type: 'integer', description: 'withdraw 必填，反馈编号。' },
        rule: { type: 'string', description: '从用户反馈提炼一条规则，保留限定条件，排除当次题目的内容。修改传保留原有有效内容的完整新规则。' },
        ruleId: { type: 'integer', description: '同主题修改用 list 的原编号，撤回用用户指定的编号，新增时省略。' },
        confirmed: { type: 'boolean', description: '仅确认助手提案或用户明确点名增改、撤回时传 true。用户自己指出问题时省略。' },
        before: { type: 'integer', description: 'list 的反馈翻页用，传上一页最后一个反馈编号。' },
      },
      required: ['action'],
    },
    text(result) {
      if (result.code === 'capture-trigger-missing') return `未写入。当前用户设定的触发词是「${result.captureTrigger}」，本轮原话未包含它。`
      if (!result.ok) return errors[result.code]
      const capture = result.captureTrigger ? `采纳条件：只在用户原话含「${result.captureTrigger}」时记录通用习惯；只说「这次」的要求只用于当次。` : '采纳条件：通用学习习惯直接记录；只说「这次」的要求只用于当次。'
      if (result.action === 'set_capture') return capture
      if (result.action === 'record') return `已记录反馈（${result.entry.id}）。`
      if (result.action === 'withdraw') return `已撤回反馈（${result.id}）。`
      if (result.action === 'save_rule') return `规则 #${result.entry.id}（${scopeLabel(result.entry.scope)}）已生效：${result.entry.rule}`
      if (result.action === 'remove_rule') return `已撤回规则 #${result.ruleId}。`
      const lines = result.rules.length
        ? ['已生效的规则：', ...result.rules.map((entry) => `- #${entry.id} ${entry.rule}（${scopeLabel(entry.scope)}）`)]
        : ['这篇技能暂无已采纳的规则。']
      lines.push(capture, '用法：用户表达适用的通用习惯就直接写，新主题新增，同主题修改原编号；用户只需看到一句回执。只有 Agent 自己提议或目标不明时才要确认。')
      lines.push('用户原话（反馈记录）：', ...result.entries.map((entry) => {
        const label = entry.kind === 'preference' ? '偏好' : '纠正'
        return `- ${entry.id} · ${entry.createdAt.slice(0, 10)} · ${label} · ${JSON.stringify(entry.quote)}${entry.change ? ` · 处理：${JSON.stringify(entry.change)}` : ''}`
      }))
      if (!result.entries.length) lines.push('暂无反馈。')
      if (result.nextBefore) lines.push(`查更早的反馈可用 before=${result.nextBefore}。`)
      return lines.join('\n')
    },
    execute(args, exec) {
      if (!store) return { ok: false, code: 'unavailable' }
      const { action, skill = 'explain', kind, quote, change, id, before, ruleId, confirmed } = args ?? {}
      const invalid = { ok: false, code: 'invalid-arguments' }
      if (!PREFERENCE_SKILLS.includes(skill)) return invalid
      const scopeArg = args?.scope === 'all' ? '' : args?.scope
      if (scopeArg !== undefined && scopeArg !== '' && !groupIds.includes(scopeArg)) return { ok: false, code: 'invalid-rule-scope' }
      const active = getSubject(exec?.agent?.session?.header?.id)
      if (action === 'list') {
        if (before !== undefined && (!Number.isSafeInteger(before) || before < 1)) return invalid
        const entries = store.list({ skill, limit: PAGE_SIZE + 1, before })
        const hasMore = entries.length > PAGE_SIZE
        if (hasMore) entries.pop()
        return { ok: true, action, skill, entries, rules: store.rules(skill, scopeArg ?? active), captureTrigger: store.captureTrigger(), nextBefore: hasMore ? entries.at(-1).id : null }
      }
      if (!['record', 'withdraw', 'save_rule', 'remove_rule', 'set_capture'].includes(action)) return invalid
      const turn = currentTurn(exec)
      if (!turn) return { ok: false, code: 'no-user-message' }
      const feedback = action === 'record' || action === 'withdraw'
      const evidence = (text) => feedback ? text : text.replace(/[“”]/gu, '"').replace(/[‘’]/gu, "'")
      if ((feedback || quote !== undefined) && (typeof quote !== 'string' || !quote.trim() || !evidence(turn.text).includes(evidence(quote)))) {
        return { ok: false, code: 'quote-not-in-current-message' }
      }
      if (action === 'set_capture') {
        const trigger = args.trigger
        if (typeof trigger !== 'string' || /[\r\n]/u.test(trigger) || trigger !== trigger.trim()) return invalid
        if (!captureCommand(turn.text, trigger)) return { ok: false, code: 'rule-not-confirmed' }
        const changed = store.captureTrigger() !== trigger
        if (changed) store.setCaptureTrigger(trigger)
        return { ok: true, action, captureTrigger: trigger, changed }
      }
      if (action === 'save_rule' || action === 'remove_rule') {
        const removing = action === 'remove_rule'
        const input = typeof args.rule === 'string' ? args.rule.trim() : ''
        if (args.skill === undefined || (ruleId !== undefined && (!Number.isSafeInteger(ruleId) || ruleId < 1))) return invalid
        if (removing ? ruleId === undefined : input === '' || /[\r\n\u2028\u2029]/u.test(input)) return invalid
        const explicit = confirmsRule(turn, { skill, rule: removing ? '' : input, ruleId, removing })
        const source = explicit && acceptedReply.test(turn.text.trim()) ? turn.replyText : turn.text
        const named = namedScope(source, active)
        if (named === null || (scopeArg !== undefined && named !== undefined && scopeArg !== named)) return { ok: false, code: 'invalid-rule-scope' }
        const existing = ruleId === undefined ? undefined : store.rules(skill, active).find(rule => rule.id === ruleId)
        if (ruleId !== undefined && !existing) return { ok: false, code: 'rule-not-found' }
        const scope = existing?.scope ?? named ?? ''
        if ((named !== undefined && named !== scope) || (scopeArg !== undefined && scopeArg !== scope)) return { ok: false, code: 'invalid-rule-scope' }
        const statedId = turn.text.match(/规则\s*[第#＃]?\s*(\d+)/u)
        if (statedId && Number(statedId[1]) !== ruleId) return { ok: false, code: 'rule-not-confirmed' }
        // The model interprets feedback in context. Only an explicitly configured
        // literal trigger is a text-matching condition for routine capture.
        if (removing || confirmed === true || acceptedReply.test(turn.text.trim())) {
          if (!explicit || confirmed !== true) return { ok: false, code: 'rule-not-confirmed' }
        } else {
          const trigger = store.captureTrigger()
          if (trigger && !turn.text.includes(trigger)) return { ok: false, code: 'capture-trigger-missing', captureTrigger: trigger }
        }
        if (removing) return store.removeRule(skill, ruleId, scope)
          ? { ok: true, action, skill, ruleId, scope }
          : { ok: false, code: 'rule-not-found' }
        // A verbatim new rule uses the original punctuation. A synthesis or merge
        // uses the model's concise rule, never the entire surrounding exercise.
        let rule = input
        const offset = evidence(turn.text).indexOf(evidence(input))
        if (offset >= 0) rule = turn.text.slice(offset, offset + input.length)
        if (/[\r\n\u2028\u2029]/u.test(rule)) return invalid
        const result = store.saveRule(
          { skill, rule, ruleId, scope, sessionId: turn.sessionId, messageId: turn.messageId },
          (entries) => baseSkillChars(skill) + formatSkillPreferences(entries).length <= SKILL_MAX_CHARS,
        )
        return { ...result, action }
      }
      if (action === 'withdraw') {
        if (!Number.isSafeInteger(id) || id < 1) return invalid
        return store.withdraw(id, skill) ? { ok: true, action, id } : { ok: false, code: 'not-found' }
      }
      const summary = typeof change === 'string' ? change.trim() : ''
      if ((kind !== 'correction' && kind !== 'preference') || (kind === 'correction' && !summary)) return invalid
      if (kind === 'correction' && !turn.replyId) return { ok: false, code: 'no-previous-explanation' }
      const { sessionId, messageId, replyId } = turn
      const entry = store.record({ skill, kind, quote, change: summary || null, sessionId, messageId, replyId: kind === 'correction' ? replyId : null })
      return { ok: true, action, entry }
    },
  })
}
