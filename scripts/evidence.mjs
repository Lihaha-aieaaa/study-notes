/**
 * One reproducible pass through everything t4 claims, in a real browser, with a
 * screenshot per claim.
 *
 * This is **evidence tooling**, not runtime code: it needs a running isolated
 * Host (see README §12) and headless Chrome, and it is not part of the plugin's
 * test suite. Its job is to make "I looked at it" checkable: run it again and
 * the same screenshots come out of the same asserts.
 *
 *   node plugins/study-notes/scripts/evidence.mjs --url 'http://127.0.0.1:5963/?token=…' \
 *        --material 358e89f492aa3378 --page 12
 *
 * Every step prints one JSON line `{step, ok, readings}` and writes
 * `evidence/<nn>-<name>.png`.
 */
import fs from 'node:fs'
import path from 'node:path'

import { connect, launch, waitForDebugger } from './cdp.mjs'

const ROOT = path.resolve(import.meta.dirname, '..', 'evidence')

function arg(name, fallback) {
  const index = process.argv.indexOf(`--${name}`)
  return index === -1 ? fallback : process.argv[index + 1]
}

const URL_ = arg('url')
const MATERIAL = arg('material')
const PAGE = Number(arg('page', '12'))
if (URL_ === undefined) {
  console.error('需要 --url http://127.0.0.1:<port>/?token=…')
  process.exit(2)
}

const results = []
let client

async function evaluate(expression) {
  const result = await client.send('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true,
    userGesture: true,
  })
  if (result.exceptionDetails) {
    throw new Error(`evaluate failed: ${result.exceptionDetails.exception?.description ?? JSON.stringify(result.exceptionDetails)}`)
  }
  return result.result.value
}

async function shot(name) {
  fs.mkdirSync(ROOT, { recursive: true })
  const result = await client.send('Page.captureScreenshot', { format: 'png' })
  const file = path.join(ROOT, `${name}.png`)
  fs.writeFileSync(file, Buffer.from(result.data, 'base64'))
  return file
}

async function wait(ms) {
  await new Promise((resolve) => setTimeout(resolve, ms))
}

async function step(name, body) {
  try {
    const readings = await body()
    results.push({ step: name, ok: true, readings })
    console.log(JSON.stringify({ step: name, ok: true, readings }))
    return readings
  } catch (error) {
    results.push({ step: name, ok: false, error: String(error.message ?? error) })
    console.log(JSON.stringify({ step: name, ok: false, error: String(error.message ?? error) }))
    throw error
  }
}

/** Reuse an already-running Chrome if there is one. */
async function ensureBrowser() {
  try {
    client = await connect()
  } catch {
    await launch(URL_)
    await waitForDebugger()
    client = await connect()
  }
}

const OPEN_TAB = (label) => `(async () => {
  const plus = [...document.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') || '') === '新标签页' && b.getBoundingClientRect().y < 40)
  plus?.click()
  await new Promise((r) => setTimeout(r, 400))
  const items = [...document.querySelectorAll('*')].filter((e) => (e.innerText || '').trim() === ${JSON.stringify(label)} && e.getBoundingClientRect().width > 0)
  items[items.length - 1]?.click()
  await new Promise((r) => setTimeout(r, 1200))
  return [...document.querySelectorAll('[role=tab]')].map((t) => t.textContent.trim())
})()`

const READER = `document.querySelector('iframe').contentDocument`
const READER_WIN = `document.querySelector('iframe').contentWindow`

async function main() {
  await ensureBrowser()
  await client.send('Page.enable')
  await client.send('Page.navigate', { url: URL_ })
  await wait(3500)
  // First run of a fresh profile shows the preview notice.
  await evaluate(`(async () => {
    const again = [...document.querySelectorAll('button')].find((b) => b.innerText.trim() === '继续')
    again?.click()
    const open = [...document.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') || '') === '打开右侧边栏')
    open?.click()
    await new Promise((r) => setTimeout(r, 600))
    return true
  })()`)

  await step('tabs-registered', async () => {
    const tabs = await evaluate(OPEN_TAB('学习笔记'))
    return { tabs, hasReader: tabs.includes('学习笔记') }
  })

  await step('reader-opens-book', async () => {
    await evaluate(`(() => {
      const frame = document.querySelector('iframe')
      frame.contentWindow.location.href = '/study-notes/reader?material=' + encodeURIComponent(${JSON.stringify(MATERIAL)}) + '&page=${PAGE}'
      return true
    })()`)
    await wait(3500)
    const readings = await evaluate(`(() => {
      const d = ${READER}
      return {
        title: d.getElementById('book-title').textContent,
        meta: d.getElementById('book-meta').textContent,
        pages: d.querySelectorAll('section.page').length,
        figures: d.querySelectorAll('figure img').length,
        firstParagraph: (d.querySelector('p.block')?.textContent || '').slice(0, 40),
        captions: [...d.querySelectorAll('figcaption')].slice(0, 2).map((c) => c.innerText.replace(/\\n/g, ' | ').slice(0, 80)),
        progress: d.getElementById('progress').style.width,
      }
    })()`)
    await shot('01-reader-book')
    if (!(readings.pages > 1)) throw new Error('reader rendered no pages')
    return readings
  })

  await step('layout-controls', async () => {
    const readings = await evaluate(`(async () => {
      const f = document.querySelector('iframe')
      const d = f.contentDocument
      const w = f.contentWindow
      d.getElementById('layout-toggle').click()
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
      const set = (id, value) => {
        const el = d.getElementById(id)
        setter.call(el, String(value))
        el.dispatchEvent(new Event('input', { bubbles: true }))
      }
      set('knob-measure', 60)
      set('knob-tracking', 4)
      set('knob-leading', 21)
      await new Promise((r) => setTimeout(r, 300))
      const cs = w.getComputedStyle(d.documentElement)
      const before = d.getElementById('book-meta').textContent
      d.dispatchEvent(new w.KeyboardEvent('keydown', { key: ' ', bubbles: true }))
      await new Promise((r) => setTimeout(r, 1800))
      const afterSpace = d.getElementById('book-meta').textContent
      d.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'k', bubbles: true }))
      await new Promise((r) => setTimeout(r, 1800))
      const afterK = d.getElementById('book-meta').textContent
      return {
        measure: cs.getPropertyValue('--sn-measure'),
        tracking: cs.getPropertyValue('--sn-tracking'),
        leading: cs.getPropertyValue('--sn-leading'),
        stored: w.localStorage.getItem('study-notes.reader.layout'),
        before, afterSpace, afterK,
      }
    })()`)
    await shot('02-reader-layout-and-paging')
    if (readings.measure !== '60ch') throw new Error('the measure knob did not apply')
    if (readings.afterSpace === readings.before) throw new Error('space did not turn the page')
    return readings
  })

  await step('text-selection-bar', async () => {
    const readings = await evaluate(`(async () => {
      const f = document.querySelector('iframe')
      const d = f.contentDocument
      const w = f.contentWindow
      const section = d.querySelector('section.page[data-page="${PAGE}"]')
      const paragraph = [...section.querySelectorAll('p.block')].find((p) => p.textContent.length > 20)
      const range = d.createRange()
      range.selectNodeContents(paragraph)
      const selection = w.getSelection()
      selection.removeAllRanges()
      selection.addRange(range)
      d.dispatchEvent(new w.MouseEvent('mouseup', { bubbles: true }))
      await new Promise((r) => setTimeout(r, 350))
      const bar = d.getElementById('bar')
      const box = bar.getBoundingClientRect()
      return {
        selected: selection.toString().slice(0, 40),
        buttons: [...bar.querySelectorAll('button')].map((b) => b.textContent),
        count: d.getElementById('bar-count').textContent,
        inViewport: box.top >= 0 && box.bottom <= w.innerHeight,
      }
    })()`)
    await shot('03-text-selection-bar')
    const labels = readings.buttons.join('')
    if (!labels.includes('就问这段') || !labels.includes('只复制')) throw new Error('the action bar is missing a button')
    return readings
  })

  const chipText = () =>
    evaluate(`(() => [...new Set([...document.querySelectorAll('div')]
      .map((e) => e.textContent || '')
      .filter((t) => t.startsWith('选中：')))].filter((t) => t.length < 80))()`)

  await step('text-selection-chip', async () => {
    const readings = await evaluate(`(async () => {
      const f = document.querySelector('iframe')
      const d = f.contentDocument
      const scrollBefore = d.getElementById('scroller').scrollTop
      d.getElementById('ask-button').click()
      await new Promise((r) => setTimeout(r, 900))
      const host = await fetch('/study-notes/selection').then((r) => r.json())
      return {
        scrollBefore,
        scrollAfter: d.getElementById('scroller').scrollTop,
        frameReloaded: f.contentWindow.location.href,
        barAfterSend: d.getElementById('bar').dataset.open,
        status: d.getElementById('status').textContent,
        hostSelection: { chars: host.selection?.chars, page: host.selection?.page, blocks: host.selection?.blocks, images: host.selection?.images?.length ?? 0 },
      }
    })()`)
    const chips = await chipText()
    await shot('04-chip-reader-selection')
    if (!chips.some((text) => text.includes('P.'))) throw new Error(`no reader chip: ${JSON.stringify(chips)}`)
    return { ...readings, chips }
  })

  await step('marquee-gesture', async () => {
    const readings = await evaluate(`(async () => {
      const f = document.querySelector('iframe')
      const d = f.contentDocument
      const w = f.contentWindow
      const doc = d.getElementById('doc')
      const section = d.querySelector('section.page[data-page="${PAGE}"]')
      const paragraph = [...section.querySelectorAll('p.block')].find((p) => p.textContent.length > 10)
      const figure = section.querySelector('figure.block')
      const a = paragraph.getBoundingClientRect()
      const b = figure.getBoundingClientRect()
      const dispatch = (type, x, y) => doc.dispatchEvent(new w.PointerEvent(type, { bubbles: true, clientX: x, clientY: y, button: 0, pointerId: 3, altKey: true }))
      dispatch('pointerdown', a.left + 2, a.top + 2)
      dispatch('pointermove', (a.left + b.right) / 2, (a.top + b.bottom) / 2)
      dispatch('pointerup', b.right - 2, b.bottom - 2)
      await new Promise((r) => setTimeout(r, 250))
      const marquee = d.getElementById('marquee')
      const box = marquee.getBoundingClientRect()
      return {
        marqueeVisible: marquee.style.display === 'block',
        pinned: marquee.dataset.pinned,
        count: d.getElementById('bar-count').textContent,
        onScreen: box.top >= 0 && box.bottom <= (w.innerHeight + 40),
      }
    })()`)
    await shot('05-marquee-pinned')
    if (!readings.marqueeVisible) throw new Error('the marquee is not visible')
    return readings
  })

  await step('marquee-chip-with-figure', async () => {
    const readings = await evaluate(`(async () => {
      const f = document.querySelector('iframe')
      const d = f.contentDocument
      d.getElementById('ask-button').click()
      await new Promise((r) => setTimeout(r, 900))
      const host = await fetch('/study-notes/selection').then((r) => r.json())
      return {
        marqueeAfterSend: d.getElementById('marquee').style.display,
        hostSelection: {
          chars: host.selection?.chars,
          page: host.selection?.page,
          blocks: host.selection?.blocks,
          images: host.selection?.images,
        },
      }
    })()`)
    const chips = await chipText()
    await shot('06-chip-with-figure')
    if (!chips.some((text) => text.includes('张图'))) throw new Error(`chip has no figure count: ${JSON.stringify(chips)}`)
    return { ...readings, chips }
  })

  await step('graph-selection-chip', async () => {
    await evaluate(OPEN_TAB('知识图谱'))
    await wait(800)
    const readings = await evaluate(`(async () => {
      // The graph's note rows carry an explicit checkbox (single click on the
      // row opens the note — the graph is an entrance, §4.1).
      const checks = [...document.querySelectorAll('.sn-node-check')]
      checks[0]?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await new Promise((r) => setTimeout(r, 250))
      checks[1]?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await new Promise((r) => setTimeout(r, 600))
      const graph = await fetch('/study-notes/graph-selection').then((r) => r.json())
      const reader = await fetch('/study-notes/selection').then((r) => r.json())
      return { noteChecks: checks.length, graphCount: graph.selection?.count, readerStillAlive: reader.selection?.page }
    })()`)
    const chips = await chipText()
    await shot('07-chip-graph-selection')
    if (!chips.some((text) => text.includes('张笔记'))) throw new Error(`no graph chip: ${JSON.stringify(chips)}`)
    return { ...readings, chips }
  })

  await step('panes-swap-chips-keep-data', async () => {
    const readings = await evaluate(`(async () => {
      const readerTab = [...document.querySelectorAll('[role=tab]')].find((t) => t.textContent.trim() === '学习笔记')
      readerTab.click()
      await new Promise((r) => setTimeout(r, 800))
      return true
    })()`)
    const chips = await chipText()
    await shot('08-reader-chip-returns')
    if (!chips.some((text) => text.includes('P.'))) throw new Error(`the reader chip did not come back: ${JSON.stringify(chips)}`)
    return { ...readings, chips }
  })

  async function openFirstNote() {
    await evaluate(OPEN_TAB('笔记与讲解'))
    await wait(800)
    await evaluate(`(async () => {
      const row = [...document.querySelectorAll('.sn-item')][0]
      row.click()
      await new Promise((r) => setTimeout(r, 1200))
      return true
    })()`)
  }

  await step('note-editor-save-history', async () => {
    await openFirstNote()
    const readings = await evaluate(`(async () => {
      const textarea = document.querySelector('.sn-textarea')
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set
      setter.call(textarea, textarea.value + '\\n【证据跑批：验证谁改的、改了什么】')
      textarea.dispatchEvent(new Event('input', { bubbles: true }))
      await new Promise((r) => setTimeout(r, 250))
      ;[...document.querySelectorAll('.sn-btn')].find((b) => b.textContent.trim() === '保存').click()
      await new Promise((r) => setTimeout(r, 1600))
      return {
        flash: [...document.querySelectorAll('.sn-muted')].map((e) => e.textContent).find((t) => t.startsWith('已保存')),
        revisions: [...document.querySelectorAll('.sn-rev')].map((e) => e.innerText.replace(/\\n/g, ' ')).slice(0, 3),
        badges: [...document.querySelectorAll('.sn-badge')].map((e) => e.textContent),
      }
    })()`)
    await shot('09-note-saved-who-what')
    if (!/改了什么/.test(readings.flash ?? '')) throw new Error('the save message does not say who changed what')
    return readings
  })

  // t72: a round is kept as-is and carries no derived status, so this step now
  // records "the round is listed, no badge is attached" instead of looking for
  // a stale badge (that behaviour was deleted at the user's request).
  await step('quiz-rounds-no-status', async () => {
    const readings = await evaluate(`(async () => {
      ;[...document.querySelectorAll('.sn-btn')].find((b) => b.textContent.trim() === '重新出题').click()
      await new Promise((r) => setTimeout(r, 1600))
      const sets = [...document.querySelectorAll('.sn-section')].map((e) => e.innerText)
        .filter((t) => t.includes('张卡片'))
        .flatMap((t) => t.split('\\n').filter((l) => l.includes('张卡片') || l.includes('一致')))
      return { sets: [...new Set(sets)], badges: [...document.querySelectorAll('.sn-badge')].map((e) => e.textContent) }
    })()`)
    await shot('10-quiz-rounds-no-status')
    if (readings.sets.length === 0) throw new Error('the quiz round is not listed at all')
    if (readings.badges.some((badge) => /过期/.test(badge))) throw new Error('a derived status badge came back')
    return readings
  })

  await step('revert-to-model-draft', async () => {
    const readings = await evaluate(`(async () => {
      ;[...document.querySelectorAll('.sn-btn')].find((b) => b.textContent.trim() === '回退到模型原稿').click()
      await new Promise((r) => setTimeout(r, 1600))
      return {
        flash: [...document.querySelectorAll('.sn-muted')].map((e) => e.textContent).find((t) => t.startsWith('已回退')),
        bodyTail: document.querySelector('.sn-textarea').value.slice(-40),
        revisions: [...document.querySelectorAll('.sn-rev')].map((e) => e.innerText.replace(/\\n/g, ' ')).slice(0, 3),
      }
    })()`)
    await shot('11-revert-to-model-draft')
    if (readings.flash === undefined) throw new Error('no revert confirmation')
    return readings
  })

  for (const { label: kind, name } of [
    { label: '概念导入', name: '12-template-concept' },
    { label: '推导演示', name: '13-template-derive' },
    { label: '检查理解', name: '14-template-check' },
  ]) {
    await step(`template-${name}`, async () => {
      const readings = await evaluate(`(async () => {
        ;[...document.querySelectorAll('.sn-btn')].find((b) => b.textContent.trim() === ${JSON.stringify(kind)}).click()
        await new Promise((r) => setTimeout(r, 1800))
        const spec = document.querySelector('.sn-spec')
        spec.scrollIntoView({ block: 'start' })
        await new Promise((r) => setTimeout(r, 400))
        const slider = spec.querySelector('input[type=range]')
        if (slider) {
          const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
          setter.call(slider, '2.4')
          slider.dispatchEvent(new Event('input', { bubbles: true }))
          await new Promise((r) => setTimeout(r, 300))
        }
        const radios = [...spec.querySelectorAll('.sn-question')]
        for (const question of radios) {
          question.querySelector('.sn-option')?.click()
          await new Promise((r) => setTimeout(r, 100))
        }
        ;[...spec.querySelectorAll('button')].find((b) => b.textContent.includes('交卷'))?.click()
        await new Promise((r) => setTimeout(r, 400))
        return {
          nodeTypes: [...spec.children].map((e) => e.className || e.tagName),
          images: spec.querySelectorAll('img').length,
          plot: spec.querySelectorAll('svg path').length,
          questions: radios.length,
          verdicts: [...spec.querySelectorAll('.sn-option')].map((o) => o.dataset.verdict).filter(Boolean),
          graded: [...spec.querySelectorAll('span')].map((s) => s.textContent).find((t) => t.includes('已判分')) ?? null,
          captions: [...spec.querySelectorAll('figcaption')].map((c) => c.textContent.slice(0, 40)),
        }
      })()`)
      await shot(name)
      if (readings.nodeTypes.length === 0) throw new Error('the template rendered nothing')
      return readings
    })
  }

  client.close()
  const failed = results.filter((entry) => entry.ok !== true)
  fs.writeFileSync(path.join(ROOT, 'evidence.json'), JSON.stringify({ url: URL_, material: MATERIAL, page: PAGE, results }, null, 2))
  console.log(JSON.stringify({ steps: results.length, failed: failed.length, evidence: path.join(ROOT, 'evidence.json') }))
  if (failed.length > 0) process.exitCode = 1
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
