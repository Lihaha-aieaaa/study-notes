/**
 * Minimal Chrome DevTools Protocol driver used to *look at* the plugin in a real
 * browser (t4 acceptance: page effects must be seen, not inferred).
 *
 * Why hand-rolled: the repo has no Playwright/Puppeteer and the plugin itself
 * must stay dependency-free. Node 24+ ships a global `WebSocket`, and Chrome
 * ships `--remote-debugging-port`, so this is ~150 lines with nothing to
 * install.
 *
 * Usage (a launched Chrome is reused between calls):
 *   node scripts/cdp.mjs launch 'http://127.0.0.1:5963/?token=…'
 *   node scripts/cdp.mjs text
 *   node scripts/cdp.mjs eval 'document.querySelectorAll("button").length'
 *   node scripts/cdp.mjs shot /tmp/step.png
 */
import fs from 'node:fs'
import { spawn } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const PORT = Number(process.env.CDP_PORT ?? 9222)
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const PROFILE = process.env.CDP_PROFILE ?? path.join(os.tmpdir(), 'sn-cdp-profile')

async function listTargets() {
  const response = await fetch(`http://127.0.0.1:${PORT}/json/list`)
  return response.json()
}

export async function connect() {
  const targets = await listTargets()
  const page = targets.find((target) => target.type === 'page')
  if (page === undefined) throw new Error('no page target; run `launch` first')
  const socket = new WebSocket(page.webSocketDebuggerUrl)
  const pending = new Map()
  let id = 0
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true })
    socket.addEventListener('error', reject, { once: true })
  })
  socket.addEventListener('message', (event) => {
    const message = JSON.parse(event.data)
    if (message.id === undefined) return
    const waiter = pending.get(message.id)
    if (waiter === undefined) return
    pending.delete(message.id)
    if (message.error) waiter.reject(new Error(JSON.stringify(message.error)))
    else waiter.resolve(message.result)
  })
  return {
    send(method, params = {}) {
      id += 1
      const current = id
      socket.send(JSON.stringify({ id: current, method, params }))
      return new Promise((resolve, reject) => pending.set(current, { resolve, reject }))
    },
    close() {
      socket.close()
    },
  }
}

async function waitForPort(timeoutMs = 15000) {
  const until = Date.now() + timeoutMs
  for (;;) {
    try {
      await listTargets()
      return
    } catch {
      if (Date.now() > until) throw new Error('Chrome did not open its debugging port')
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
  }
}

export async function launch(url) {
  const child = spawn(
    CHROME,
    [
      '--headless=new',
      `--remote-debugging-port=${PORT}`,
      `--user-data-dir=${PROFILE}`,
      '--window-size=1680,1050',
      '--hide-scrollbars',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-features=Translate,MediaRouter',
      url ?? 'about:blank',
    ],
    { detached: true, stdio: 'ignore' },
  )
  child.unref()
  await waitForPort()
  console.log(`chrome ready on ${PORT}`)
}

export async function waitForDebugger(timeoutMs = 15000) {
  await waitForPort(timeoutMs)
}

async function main() {
  const [command, ...rest] = process.argv.slice(2)
  if (command === 'launch') {
    await launch(rest[0])
    return
  }
  if (command === 'kill') {
    const targets = await listTargets().catch(() => [])
    void targets
    spawn('pkill', ['-f', 'sn-cdp-profile'], { stdio: 'ignore' })
    return
  }
  const client = await connect()
  try {
    if (command === 'goto') {
      await client.send('Page.enable')
      await client.send('Page.navigate', { url: rest[0] })
      await new Promise((resolve) => setTimeout(resolve, Number(rest[1] ?? 1500)))
      console.log('navigated')
    } else if (command === 'text') {
      const result = await client.send('Runtime.evaluate', {
        expression: 'document.body.innerText',
        returnByValue: true,
        awaitPromise: true,
      })
      console.log(result.result.value)
    } else if (command === 'eval') {
      const result = await client.send('Runtime.evaluate', {
        expression: rest.join(' '),
        returnByValue: true,
        awaitPromise: true,
        userGesture: true,
      })
      if (result.exceptionDetails) {
        console.error(JSON.stringify(result.exceptionDetails, null, 2))
        process.exitCode = 1
        return
      }
      console.log(JSON.stringify(result.result.value, null, 2))
    } else if (command === 'shot') {
      const result = await client.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false })
      const file = rest[0] ?? '/tmp/shot.png'
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, Buffer.from(result.data, 'base64'))
      console.log(file)
    } else if (command === 'wait') {
      await new Promise((resolve) => setTimeout(resolve, Number(rest[0] ?? 1000)))
    } else {
      console.error(`unknown command: ${command}`)
      process.exitCode = 2
    }
  } finally {
    client.close()
  }
}

// Importable as a module (scripts/evidence.mjs reuses `connect`), runnable as a
// CLI (`node scripts/cdp.mjs launch <url>`).
if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error)
    process.exit(1)
  })
}
