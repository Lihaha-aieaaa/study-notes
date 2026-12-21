import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { studyText } from '../web/study-copy.js'

// Like material-search-ui, run the shipped client function with local hook slots.
// DSH's turn projection and composer are verified separately in the Web profile.
const client = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
const source = client.slice(client.indexOf('    function QuizCard('), client.indexOf('    /** Client-side truncation'))
function renderCard(card, writeDraft) {
  const state = []
  let cursor
  const React = { useState(initial) {
    const index = cursor++
    state[index] ??= initial
    return [state[index], value => {
      state[index] = typeof value === 'function' ? value(state[index]) : value
    }]
  } }
  const h = (type, props, ...children) => ({ type, props, children: children.flat().filter(Boolean) })
  const useStudyText = () => ({ t: (key, ...args) => studyText('en', key, ...args) })
  const QuizCard = Function('React', 'h', 'useStudyText', 'writeDraft', 'Styles', 'MarkdownBody',
    source + '\nreturn QuizCard')(React, h, useStudyText, writeDraft, 'styles', 'markdown')
  return () => {
    cursor = 0
    const nodes = []
    function collect(node) {
      nodes.push(node)
      node.children?.forEach(collect)
    }
    collect(QuizCard({ sessionId: 'current', ctx: {}, card }))
    return tag => nodes.filter(n => n.type === tag).map(n => n.props)
  }
}

test('no question spoilers, answer choices preserve order, stay on failure and clear only after draft write', () => {
  const writes = []
  const draft = (_, id, text) => {
    writes.push({ id, text })
    return { ok: writes.length > 1 }
  }
  const card = { kind: 'question', markdown: '$H$', steps: ['basis','energy','sign'] }
  assert.deepEqual(renderCard(card, draft)()('input'), [])
  const render = renderCard({ ...card, kind: 'solution' }, draft)
  assert.ok(render()('button')[0].disabled)
  render()('input')[2].onChange()
  render()('input')[0].onChange()
  assert.deepEqual(writes, [])
  render()('button')[0].onClick()
  assert.deepEqual(render()('input').map(input => input.checked), [true, false, true])
  render()('button')[0].onClick()
  assert.equal(writes[1].id, 'current')
  assert.match(writes[1].text, /basis[\s\S]*sign/)
  assert.doesNotMatch(writes[1].text, /energy/)
  assert.ok(render()('button')[0].disabled)
})
