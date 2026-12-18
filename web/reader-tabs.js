/** Browser boundary for DSH's public resource tabs; no database or better-sidebar internals. */
export const READER_KIND = 'study-notes:reader'
const PREFIX = 'dsh-resource://study-notes/material/'
export function readerAddress(materialId) {
  if (typeof materialId !== 'string' || !materialId) throw new Error('Missing material ID')
  return PREFIX + encodeURIComponent(materialId)
}
export function readerMaterial(address) {
  if (typeof address !== 'string' || !address.startsWith(PREFIX)) return null
  try { return decodeURIComponent(address.slice(PREFIX.length)) || null } catch { return null }
}
export function positionKey(sessionId, materialId) {
  return `study-notes.reader.position:${JSON.stringify([sessionId ?? '', materialId])}`
}
export function readPosition(storage, sessionId, materialId) {
  try {
    const value = JSON.parse(storage.getItem(positionKey(sessionId, materialId)))
    return Number.isInteger(value?.page) && value.page > 0 ? value : null
  } catch { return null }
}
export function savePosition(storage, sessionId, materialId, position) {
  if (!materialId || !Number.isInteger(position?.page) || position.page < 1) return
  try { storage.setItem(positionKey(sessionId, materialId), JSON.stringify(position)) } catch { /* private mode */ }
}
export function openReaderResource(sidebar, sessionId, request) {
  if (!sessionId || sidebar.mounted.getSnapshot() !== sessionId) throw new Error('Reader session is not on screen')
  sidebar.openResource(readerAddress(request.materialId), {
    kind: READER_KIND,
    params: { page: request.page ?? null, title: request.title ?? null, excerpt: request.excerpt ?? null },
  })
}

/** One consumer per mounted session. GET is non-destructive; ACK follows a successful open. */
export function createReaderConsumer({ read, open, acknowledge, active }) {
  let delivered = null
  let flight = null
  async function drain() {
    if (!active()) return
    const requests = await read()
    for (const request of requests) {
      if (!active()) return
      const key = `${request.seq}:${request.at}`
      if (delivered !== key) {
        await open(request)
        delivered = key
      }
      if (!active()) return
      await acknowledge(request)
    }
  }
  return () => {
    if (flight === null) flight = drain().finally(() => { flight = null })
    return flight
  }
}

/** Register a native resource body and title; the guide page remains the material picker. */
export function registerReaderTabs(ctx, React, { id, title, description, order, component: Reader, loadMaterial }) {
  const h = React.createElement
  const dispose = []
  function Body(props) {
    const { tab } = props.useTabInfo()
    const materialId = readerMaterial(tab.contentId)
    return h(Reader, {
      ctx, scope: { sessionId: props.sessionId }, visible: tab.visible,
      tab: { id: tab.id, meta: { ...tab.navigation.params, materialId, navigationId: tab.navigation.revision } },
    })
  }
  function Title(props) {
    const { tab } = props.useTabInfo()
    const materialId = readerMaterial(tab.contentId)
    const [book, setBook] = React.useState(null)
    React.useEffect(() => {
      if (!materialId) return
      let alive = true
      loadMaterial(materialId).then(value => { if (alive) setBook(value?.material?.title ?? null) }).catch(() => {})
      return () => { alive = false }
    }, [materialId])
    const name = tab.navigation.params?.title || book
    return name ? `《${name}》` : title()
  }
  try {
    dispose.push(ctx.sidebarRightTabs.register({
      id, kind: READER_KIND, patterns: [PREFIX + '**'], canOpen: address => readerMaterial(address) !== null,
      priority: 'extension', keepMounted: true, title,
      guide: [{ id, title, description, order }],
    }))
    for (const [slot, Component] of [['sidebar.right.pane.tab', Body], ['sidebar.right.pane.tab.title', Title]]) {
      dispose.push(ctx.slots.inject(slot, () => ctx.slots.register({
        name: slot, key: id, inject: sessionId => ({ sessionId }),
      }, Component)))
    }
  } catch (error) {
    for (const release of dispose.reverse()) release()
    throw error
  }
  return () => { for (const release of dispose.reverse()) release() }
}
