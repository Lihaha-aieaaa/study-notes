#!/usr/bin/env node
/**
 * Stress driver v3 — real UI, network vs render split, one plugin tab at a time.
 *
 *   node plugins/study-notes/scripts/stress-ui.mjs --url 'http://127.0.0.1:5991/?token=…' \
 *        --scale 200 --out /tmp/stress/ui-200.json [--query 等腰三角形]
 *
 * Design notes (learned the hard way in v1/v2):
 *  - every measurement closes the other plugin tabs first, so the panel selector
 *    is unambiguous (several `.sn-root` stay mounted at once);
 *  - a `fetch` wrapper records each plugin request's window, so a step reports
 *    `net` (query) and `render` (total − net) separately;
 *  - every in-page promise is capped on the Node side, so one stuck predicate
 *    can never hang the whole run.
 */
import fs from 'node:fs'
import path from 'node:path'

import { connect, launch, waitForDebugger } from './cdp.mjs'

function arg(name, fallback) {
  const index = process.argv.indexOf(`--${name}`)
  return index === -1 ? fallback : process.argv[index + 1]
}

const URL_ = arg('url')
const SCALE = Number(arg('scale', '0'))
const OUT = arg('out', `/tmp/stress-${SCALE}-ui.json`)
const QUERY = arg('query', '等腰三角形')
const TIMEOUT = Number(arg('timeout', '20000'))
if (URL_ === undefined) {
  console.error('需要 --url http://127.0.0.1:<port>/?token=…')
  process.exit(2)
}

const PLUGIN_TABS = ['学习笔记', '笔记与讲解', '知识图谱']
let client
const results = []

async function evaluate(expression, capMs = 90000) {
  const result = await Promise.race([
    client.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true }),
    new Promise((_, reject) => setTimeout(() => reject(new Error(`evaluate timeout (${capMs}ms)`)), capMs)),
  ])
  if (result.exceptionDetails) {
    throw new Error(`evaluate failed: ${result.exceptionDetails.exception?.description ?? JSON.stringify(result.exceptionDetails)}`)
  }
  return result.result.value
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function shot(name) {
  const dir = path.join(path.dirname(OUT), 'shots')
  fs.mkdirSync(dir, { recursive: true })
  const png = await client.send('Page.captureScreenshot', { format: 'png' })
  fs.writeFileSync(path.join(dir, `${SCALE}-${name}.png`), Buffer.from(png.data, 'base64'))
}

async function step(name, body) {
  const started = Date.now()
  try {
    const readings = await body()
    const entry = { step: name, ok: readings?.ok !== false, wallMs: Date.now() - started, ...readings }
    results.push(entry)
    console.log(JSON.stringify({ step: name, ok: entry.ok, total: entry.total, net: entry.net, render: entry.render, note: entry.error }))
    if (!entry.ok) await shot(`fail-${results.length}-${name}`).catch(() => {})
    return entry
  } catch (error) {
    const entry = { step: name, ok: false, wallMs: Date.now() - started, error: String(error.message ?? error) }
    results.push(entry)
    console.log(JSON.stringify({ step: name, ok: false, error: entry.error }))
    await shot(`fail-${results.length}-${name}`).catch(() => {})
    return entry
  }
}

async function closePluginTabs() {
  for (const title of PLUGIN_TABS) {
    await evaluate(`(() => {
      const tab = [...document.querySelectorAll('[role=tab]')].find((t) => t.textContent.trim() === ${JSON.stringify(title)})
      if (!tab) return 'absent'
      const close = tab.querySelector('button[aria-label="关闭"]') ?? [...tab.querySelectorAll('button')].pop()
      close?.click()
      return 'closed'
    })()`)
    await wait(250)
  }
  await wait(200)
}

const OPEN_TAB = (title) => `(async () => {
  const existing = [...document.querySelectorAll('[role=tab]')].find((t) => t.textContent.trim() === ${JSON.stringify(title)})
  if (existing) { existing.click(); return 'existing' }
  // A menu left open by the previous step would make the next + click *close* it.
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  document.body.click()
  await new Promise((r) => setTimeout(r, 250))
  let plus = [...document.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') || '') === '新建标签页')
  if (!plus) return 'no-plus'
  plus.click()
  await new Promise((r) => setTimeout(r, 500))
  const card = [...document.querySelectorAll('*')]
    .filter((el) => (el.textContent || '').trim().startsWith(${JSON.stringify(title)}))
    .map((el) => ({ el, rect: el.getBoundingClientRect() }))
    .filter((x) => x.rect.width > 100 && x.rect.height > 40)
    .sort((a, b) => a.rect.width * a.rect.height - b.rect.width * b.rect.height)
    .pop()
  if (!card) {
    document.body.click()
    await new Promise((r) => setTimeout(r, 200))
    plus = [...document.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') || '') === '新建标签页')
    plus?.click()
    await new Promise((r) => setTimeout(r, 500))
    const retry = [...document.querySelectorAll('*')]
      .filter((el) => (el.textContent || '').trim().startsWith(${JSON.stringify(title)}))
      .map((el) => ({ el, rect: el.getBoundingClientRect() }))
      .filter((x) => x.rect.width > 100 && x.rect.height > 40)
      .sort((a, b) => a.rect.width * a.rect.height - b.rect.width * b.rect.height)
      .pop()
    if (!retry) return 'no-card'
    retry.el.click()
    return 'menu-retry'
  }
  card.el.click()
  return 'menu'
})()`

const panelExpr = (marker) => `([...document.querySelectorAll('.sn-root')].find((el) => {
  const r = el.getBoundingClientRect()
  return r.width > 0 && r.height > 0 && el.querySelector(${JSON.stringify(marker)}) !== null
}))`

async function installProbe() {
  await evaluate(`(() => {
    if (window.__snProbe !== undefined) return true
    window.__snProbe = { requests: [] }
    const original = window.fetch
    window.fetch = async (...args) => {
      const url = String(args[0] instanceof Request ? args[0].url : args[0])
      const start = performance.now()
      try {
        const response = await original(...args)
        window.__snProbe.requests.push({ url, start, end: performance.now(), status: response.status })
        return response
      } catch (error) {
        window.__snProbe.requests.push({ url, start, end: performance.now(), status: 'error', error: String(error) })
        throw error
      }
    }
    return true
  })()`)
}

async function measure({ clickJs, readyJs, matchUrl, label, timeout = TIMEOUT }) {
  return evaluate(`(async () => {
    const probe = window.__snProbe
    const before = probe.requests.length
    const t0 = performance.now()
    try { (() => { ${clickJs} })() } catch (error) { return { ok: false, error: 'click: ' + String(error), label: ${JSON.stringify(label)} } }
    const deadline = t0 + ${timeout}
    let ready = false
    while (performance.now() < deadline) {
      try { ready = (() => { ${readyJs} })() === true } catch (error) { ready = false }
      if (ready) break
      await new Promise((resolve) => setTimeout(resolve, 8))
    }
    await new Promise((resolve) => requestAnimationFrame(() => resolve()))
    const t1 = performance.now()
    const reqs = probe.requests.slice(before).filter((entry) => entry.url.includes(${JSON.stringify(matchUrl)}))
    const net = reqs.length === 0 ? null : Math.round((reqs[reqs.length - 1].end - reqs[0].start) * 10) / 10
    return {
      ok: ready,
      label: ${JSON.stringify(label)},
      total: Math.round((t1 - t0) * 10) / 10,
      net,
      render: net === null ? null : Math.round((t1 - t0 - net) * 10) / 10,
      requests: reqs.map((entry) => ({ url: entry.url.slice(0, 100), ms: Math.round((entry.end - entry.start) * 10) / 10, status: entry.status })),
      error: ready ? undefined : 'timeout (' + Math.round((t1 - t0)) + 'ms)',
    }
  })()`)
}

const clickTextIn = (marker, text) => `(() => {
  const panel = ${panelExpr(marker)}
  if (!panel) throw new Error('panel not mounted')
  const button = [...panel.querySelectorAll('button')].find((b) => b.textContent.trim() === ${JSON.stringify(text)})
  if (!button) throw new Error('no button ' + ${JSON.stringify(text)})
  button.click()
})()`

async function main() {
  try {
    client = await connect()
  } catch {
    await launch(URL_)
    await waitForDebugger()
    client = await connect()
  }
  await client.send('Page.enable')
  await client.send('Page.navigate', { url: URL_ })
  await wait(4500)
  await evaluate(`(async () => {
    const again = [...document.querySelectorAll('button')].find((b) => b.innerText.trim() === '继续')
    again?.click()
    await new Promise((r) => setTimeout(r, 500))
    const open = [...document.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') || '') === '打开右侧边栏')
    open?.click()
    await new Promise((r) => setTimeout(r, 800))
  })()`)
  await installProbe()

  await step('graph-cold-open', async () => {
    await closePluginTabs()
    const reading = await evaluate(`(async () => {
      const probe = window.__snProbe
      const before = probe.requests.length
      const t0 = performance.now()
      const how = await ${OPEN_TAB('知识图谱')}
      const deadline = t0 + ${TIMEOUT}
      let ready = false
      while (performance.now() < deadline) {
        ready = ${panelExpr('.sn-graph, [data-dimension]')} !== undefined
        if (ready) break
        await new Promise((resolve) => setTimeout(resolve, 8))
      }
      await new Promise((resolve) => requestAnimationFrame(() => resolve()))
      const t1 = performance.now()
      const reqs = probe.requests.slice(before).filter((entry) => entry.url.includes('/study-notes/graph'))
      const net = reqs.length === 0 ? null : Math.round((reqs[reqs.length - 1].end - reqs[0].start) * 10) / 10
      const panel = ${panelExpr('.sn-graph, [data-dimension]')}
      return {
        ok: ready, how, total: Math.round((t1 - t0) * 10) / 10, net,
        render: net === null ? null : Math.round((t1 - t0 - net) * 10) / 10,
        nodes: panel === undefined ? 0 : panel.querySelectorAll('.sn-graph circle').length,
        regions: panel === undefined ? 0 : panel.querySelectorAll('[data-dimension]').length,
        summary: panel === undefined ? '' : (panel.innerText || '').split(String.fromCharCode(10)).filter((line) => line.includes('张') || line.includes('块')).slice(0, 3).join(' | ').slice(0, 240),
        error: ready ? undefined : 'timeout',
      }
    })()`)
    await shot('graph-cold-open')
    return reading
  })

  await step('graph-views', async () => {
    const views = {}
    for (const label of ['分区图', '章节图', '内容关系']) {
      views[label] = await measure({
        clickJs: clickTextIn('.sn-graph, [data-dimension]', label),
        readyJs:
          label === '分区图'
            ? `return ${panelExpr('[data-dimension]')} !== undefined`
            : `const panel = ${panelExpr('.sn-graph')}; return panel !== undefined && panel.querySelectorAll('.sn-graph circle').length > 0`,
        matchUrl: '/study-notes/graph',
        label: `view-${label}`,
      })
      await wait(150)
    }
    const ok = Object.values(views).every((entry) => entry.ok === true)
    return { ok, views }
  })

  await step('graph-group-by', async () => {
    await evaluate(`(() => { ${clickTextIn('.sn-graph, [data-dimension]', '分区图')} })()`)
    await wait(600)
    const dims = {}
    for (const dim of ['tag', 'material', 'chapter', 'order']) {
      dims[dim] = await measure({
        clickJs: `(() => {
          const panel = ${panelExpr('[data-dimension]')}
          if (!panel) throw new Error('grouping panel not mounted')
          const button = panel.querySelector('[data-dimension="${dim}"]')
          if (!button) throw new Error('no dimension ${dim}')
          button.click()
        })()`,
        readyJs: `const panel = ${panelExpr('[data-dimension]')}
          if (panel === undefined) return false
          return panel.querySelector('[data-dimension="${dim}"][data-on="true"]') !== null`,
        matchUrl: `groupBy=${dim}`,
        label: `groupBy-${dim}`,
      })
      await wait(120)
    }
    const spaces = await evaluate(`(() => { const panel = ${panelExpr('[data-dimension]')}; return panel === undefined ? 0 : panel.querySelectorAll('[data-space]').length })()`)
    let space = null
    if (spaces > 0) {
      space = await measure({
        clickJs: `(() => {
          const panel = ${panelExpr('[data-dimension]')}
          const buttons = [...panel.querySelectorAll('[data-space]')]
          const target = buttons.find((b) => b.dataset.on !== 'true') ?? buttons[0]
          target.click()
        })()`,
        readyJs: `(() => { const panel = ${panelExpr('[data-dimension]')}; return panel !== undefined && [...panel.querySelectorAll('[data-space]')].some((b) => b.dataset.on === 'true') })()`,
        matchUrl: '/study-notes/graph',
        label: 'tag-space',
      })
    }
    const ok = Object.values(dims).every((entry) => entry.ok === true) && (space === null || space.ok === true)
    return { ok, dims, spaceButtons: spaces, space }
  })

  await step('search-graph', async () => {
    const reading = await evaluate(`(async () => {
      const panel = ${panelExpr('.sn-graph, [data-dimension]')}
      const input = panel?.querySelector('input[type=search]')
      if (!input) return { ok: false, error: 'no search input' }
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
      const probe = window.__snProbe
      const before = probe.requests.length
      const t0 = performance.now()
      setter.call(input, ${JSON.stringify(QUERY)})
      input.dispatchEvent(new Event('input', { bubbles: true }))
      const deadline = t0 + ${TIMEOUT}
      let header = ''
      while (performance.now() < deadline) {
        header = ([...panel.querySelectorAll('.sn-muted')].map((el) => el.textContent || '').find((v) => v.includes('当前筛选')) ?? '').trim()
        if (header !== '') break
        await new Promise((resolve) => setTimeout(resolve, 8))
      }
      await new Promise((resolve) => requestAnimationFrame(() => resolve()))
      const t1 = performance.now()
      const reqs = probe.requests.slice(before).filter((entry) => entry.url.includes('/study-notes/graph'))
      const net = reqs.length === 0 ? null : Math.round((reqs[reqs.length - 1].end - reqs[0].start) * 10) / 10
      return {
        ok: header !== '', total: Math.round((t1 - t0) * 10) / 10, net,
        render: net === null ? null : Math.round((t1 - t0 - net) * 10) / 10,
        header, graphRequests: reqs.length, error: header === '' ? 'timeout' : undefined,
      }
    })()`)
    await shot('search-graph')
    return reading
  })

  await step('notes-list-cold-open', async () => {
    await closePluginTabs()
    const reading = await evaluate(`(async () => {
      const probe = window.__snProbe
      const before = probe.requests.length
      const t0 = performance.now()
      const how = await ${OPEN_TAB('笔记与讲解')}
      const deadline = t0 + ${TIMEOUT}
      let rows = 0
      while (performance.now() < deadline) {
        const panel = ${panelExpr('.sn-list')}
        rows = panel === undefined ? 0 : panel.querySelectorAll('.sn-list li').length
        if (rows > 0) break
        await new Promise((resolve) => setTimeout(resolve, 8))
      }
      await new Promise((resolve) => requestAnimationFrame(() => resolve()))
      const t1 = performance.now()
      const reqs = probe.requests.slice(before).filter((entry) => entry.url.includes('/study-notes/note?'))
      const net = reqs.length === 0 ? null : Math.round((reqs[reqs.length - 1].end - reqs[0].start) * 10) / 10
      return {
        ok: rows > 0, how, total: Math.round((t1 - t0) * 10) / 10, net,
        render: net === null ? null : Math.round((t1 - t0 - net) * 10) / 10,
        rows, listRequests: reqs.map((entry) => ({ url: entry.url.slice(0, 80), ms: Math.round((entry.end - entry.start) * 10) / 10 })).slice(0, 3),
        error: rows === 0 ? 'timeout' : undefined,
      }
    })()`)
    await shot('notes-list-cold-open')
    return reading
  })

  await step('search-notes-list', async () => {
    const reading = await evaluate(`(async () => {
      const panel = ${panelExpr('.sn-list')}
      const input = panel?.querySelector('input[type=search]')
      if (!input) return { ok: false, error: 'no search input' }
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
      const t0 = performance.now()
      setter.call(input, ${JSON.stringify(QUERY)})
      input.dispatchEvent(new Event('input', { bubbles: true }))
      const deadline = t0 + ${TIMEOUT}
      let header = ''
      let rows = 0
      while (performance.now() < deadline) {
        header = ([...panel.querySelectorAll('.sn-muted')].map((el) => el.textContent || '').find((v) => v.includes('当前筛选')) ?? '').trim()
        rows = panel.querySelectorAll('.sn-list li').length
        if (header !== '') break
        await new Promise((resolve) => setTimeout(resolve, 8))
      }
      await new Promise((resolve) => requestAnimationFrame(() => resolve()))
      const t1 = performance.now()
      return { ok: header !== '', total: Math.round((t1 - t0) * 10) / 10, header, rows, error: header === '' ? 'timeout' : undefined }
    })()`)
    await shot('search-notes-list')
    return reading
  })

  client.close()
  const failed = results.filter((entry) => entry.ok !== true)
  fs.mkdirSync(path.dirname(OUT), { recursive: true })
  fs.writeFileSync(OUT, JSON.stringify({ url: URL_, scale: SCALE, query: QUERY, steps: results.length, failed: failed.length, results }, null, 2))
  console.log(JSON.stringify({ scale: SCALE, steps: results.length, failed: failed.length, out: OUT }))
  if (failed.length > 0) process.exitCode = 1
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
