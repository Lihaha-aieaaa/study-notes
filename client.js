/**
 * study-notes — browser half.
 *
 * Loaded by the Client module loader: `window.__ModuleLoader__` registers a
 * lazy factory whose id equals the package name, and React comes from the
 * browser module table (`require('react')`) — no duplicate React, no CDN.
 *
 * Four seats, each settled by inspection of the live client bundles (README §5):
 *
 *  1. Reading surface — native resource tabs through web/reader-tabs.js.
 *     Material identity belongs to DSH; page navigation and per-session reading
 *     positions stay independent. The body reuses the PDF/iframe reader.
 *  2. Note surface — a betterSidebar.registerTab descriptor for the
 *     editable note, its revisions, its quiz rounds and the three templates.
 *  3. Graph surface — a third tab; selecting notes there feeds the **graph**
 *     selection channel (「选中：N 张笔记」).
 *  4. Selection chips — `conversation.input.dock`, a `list` slot declared by
 *     `@deepseek-ai/dsh-client-ui-conversation` (`lib/client.js:19953-19956`)
 *     and rendered immediately above the composer card (`:17907`). The shipped
 *     queue dock occupies the same slot the same way (`:17264-17282`).
 *
 *     `conversation.input.attachments` is NOT usable: it is `kind: "single"`
 *     (`:20096-20099`) and already occupied by
 *     `@deepseek-ai/dsh-client-ui-attachment` (`:901-903`).
 *
 * The two selection channels are deliberately separate state: clearing the
 * reader's chip must not clear the graph's, and switching tabs collapses the
 * other channel's chip while keeping its data (t4 acceptance).
 */
window.__ModuleLoader__.load({
  id: 'study-notes',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    /** Where the Host serves the reader page (src/reader.js READER_PATH). */
    const READER_PATH = '/study-notes/reader'

    // The development sync script substitutes an immutable asset directory.
    const WEB_ASSET_BASE = '/study-notes/web/'

    /**
     * How many notes the search index loads, in **one** place.
     *
     * Both the note list and the graph read this index, so a second number here
     * would be a second truth: t41 caught `limit=100` on one side and
     * `limit=200` on the other, and notes past the smaller one were silently
     * unsearchable in the graph.
     *
     * `order=reading` is the only listing the Host serves past 100
     * (`notesInReadingOrder()` clamps to 500; the default `findNotes()` clamps
     * to `MAX_FIND_LIMIT = 100`). So the index asks for exactly that ceiling and
     * the UI says so when the library is bigger than it.
     */
    const NOTE_INDEX_LIMIT = 500

    /** Dock slot our chip occupies. */
    const DOCK_SLOT = 'conversation.input.dock'

    // #fold:begin — three-level folding (design §4.1.2.2). Pure, so the URL
    // rules and the level rule have one testable home.

    /**
     * Which URL one fold state asks the Host for.
     *
     * L2 (a search box with text) wins over everything: `?query=` is the scope.
     * A chosen material comes next, then the selected tag roots.
     *
     * @param {{ materialId?: string, query?: string, roots?: string[] }} state
     * @returns {string}
     */
    function graphRequestUrl(state) {
      const params = new URLSearchParams()
      const query = String(state?.query ?? '').trim()
      const materialId = String(state?.materialId ?? '').trim()
      if (query !== '') params.set('query', query)
      else if (materialId !== '') params.set('materialId', materialId)
      // 分区与空间也是 scope：换分区键 / 换 tag 空间都要重新问 Host。
      const groupBy = String(state?.groupBy ?? '').trim()
      const space = String(state?.space ?? '').trim()
      if (groupBy !== '') params.set('groupBy', groupBy)
      if (space !== '') params.set('space', space)
      if (state?.roots?.some((root) => root.includes(','))) {
        for (const root of state.roots) params.append('roots[]', root)
      } else if (state?.roots?.length > 0) {
        params.set('roots', state.roots.join(','))
      }
      const serialized = params.toString()
      return serialized === '' ? '/study-notes/graph' : `/study-notes/graph?${serialized}`
    }

    /**
     * The fold level for one state — never inferred from what happens to be
     * drawn ("一层只画一层").
     *
     * @param {{ query?: string, openSection?: string|null }} state
     * @returns {'L0'|'L1'|'L2'}
     */
    function foldLevel(state) {
      if (String(state?.query ?? '').trim() !== '') return 'L2'
      if (typeof state?.openSection === 'string' && state.openSection !== '') return 'L1'
      return 'L0'
    }

    /**
     * Which nodes one level draws.
     *
     * L0 hides every note (a chapter/section is the fold); L1 draws only the
     * open section's notes; L2 draws the hits the Host returned.
     *
     * @param {object[]} nodes
     * @param {{ level: 'L0'|'L1'|'L2', openSection?: string|null }} fold
     */
    function nodesForFold(nodes, fold) {
      const list = Array.isArray(nodes) ? nodes : []
      if (fold.level === 'L0') return list.filter((node) => node.kind !== 'note')
      if (fold.level === 'L1') {
        return list.filter((node) => node.kind !== 'note' || node.parentId === fold.openSection)
      }
      return list
    }

    /**
     * One tag cluster as a bounded region (captain, 2026-11-08: a tag is a
     * labelled **area**, not an isolated dot).
     *
     * The box height follows how many notes the tag holds, but it is **capped**
     * (`maxHeight`): a 500-note tag must not be ten times taller than a 40-note
     * one or the whole layout collapses. The label on the box always states the
     * real count, so the cap never hides a number.
     *
     * @param {{ x: number, y: number }[]} positions member positions
     * @param {{ width: number }} layout
     * @param {number} maxHeight
     * @returns {{ x: number, y: number, width: number, height: number, capped: boolean } | null}
     */
    function clusterRegion(positions, layout, maxHeight) {
      const list = Array.isArray(positions) ? positions.filter(Boolean) : []
      if (list.length === 0) return null
      const top = Math.min(...list.map((position) => position.y))
      const bottom = Math.max(...list.map((position) => position.y))
      const raw = bottom - top
      const height = Math.min(raw, Number.isFinite(maxHeight) ? maxHeight : raw)
      return {
        x: 6,
        y: top - 12,
        width: Math.max(40, (layout?.width ?? 320) - 14),
        height: Math.max(24, height + 22),
        capped: raw > height,
      }
    }

    /**
     * Zoom drives how much detail one drawing shows (the three tiers the design
     * asks for), while the fold state decides *which* notes exist at all.
     *
     * @param {number} scale
     * @returns {'L0'|'L1'|'L2'}
     */
    function zoomTier(scale) {
      const value = Number(scale)
      if (!Number.isFinite(value) || value < 0.75) return 'L0'
      if (value < 1.4) return 'L1'
      return 'L2'
    }

    /**
     * The view the panel opens on.
     *
     * The user's rule (2026-11-08): 「大块 = tag，细分 = note」 — the graph opens
     * on the tag fold (a desktop of labelled regions), and the chapter view is a
     * switchable aid for 「哪几节还没有 note」, not the entrance.
     */
    // 默认回到「分区图」：内容关系那张的坐标还没修好（卡片全堆在左边、字被裁），
    // 用户 2026-11-08 实测后说「更难用了……分区图不是不行，其实我觉得可以用」。
    const DEFAULT_GRAPH_VIEW = 'grouping'

    /**
     * Per-view UI state: each view keeps its own unfolded section and its own
     * zoom/pan, so switching 分区图 ↔ 内容关系 never resets the other one.
     *
     * @param {Record<string, object>} all
     * @param {string} kind
     * @returns {{ openSection: string|null, zoom: number, pan: { x: number, y: number } }}
     */
    function viewStateOf(all, kind) {
      const bucket = (all ?? {})[kind] ?? {}
      return {
        openSection: typeof bucket.openSection === 'string' ? bucket.openSection : null,
        zoom: Number.isFinite(bucket.zoom) ? bucket.zoom : 1,
        pan: { x: Number(bucket.pan?.x) || 0, y: Number(bucket.pan?.y) || 0 },
      }
    }

    /**
     * Zoom tiers come from the payload (`views.tags.regions.zoom.tiers`), never
     * from numbers invented here. A payload without tiers means "no zoom
     * gating": every level is drawn.
     *
     * @param {object|null} payload
     * @returns {{ level: number, label: string, showsNotes: boolean, upToZoom: number|null }[]}
     */
    function zoomTiersOf(payload) {
      const tiers = payload?.views?.tags?.regions?.zoom?.tiers
      return Array.isArray(tiers) ? tiers : []
    }

    /**
     * The zoom threshold that shows `level`: the first tier whose `level` is at
     * least this deep (its own `upToZoom`). Null means "always visible".
     *
     * @param {object[]} tiers
     * @param {number} level
     */
    function tierForLevel(tiers, level) {
      const list = Array.isArray(tiers) ? tiers : []
      const exact = list.find((tier) => Number(tier.level) === Number(level))
      return exact ?? list.find((tier) => Number(tier.level) >= Number(level)) ?? null
    }

    /**
     * Which regions are visible at one zoom: every level up to the deepest tier
     * whose threshold the zoom has passed. Unlimited depth by construction —
     * the number of levels comes from the payload.
     *
     * @param {object[]} regions
     * @param {{ zoom: number, tiers: object[] }} view
     */
    function visibleRegions(regions, view) {
      const list = Array.isArray(regions) ? regions : []
      const tiers = Array.isArray(view?.tiers) ? view.tiers : []
      if (tiers.length === 0) return list
      const zoom = Number(view?.zoom ?? 1)
      // Tiers are exclusive upper bounds: the first one the zoom falls under
      // decides how deep the picture goes (later tiers would only widen it).
      let deepest = Number(tiers[tiers.length - 1]?.level) || 0
      for (const tier of tiers) {
        const threshold = tier.upToZoom === null ? Infinity : Number(tier.upToZoom)
        if (zoom < threshold) {
          deepest = Number(tier.level) || 0
          break
        }
      }
      return list.filter((region) => Number(region.level) <= deepest)
    }

    /**
     * Edges the panel may draw: knowledge edges only, and `related` stays hidden
     * until the user asks for it (design: 关联默认不画).
     *
     * @param {object[]} edges
     * @param {{ showRelated?: boolean }} [options]
     */
    function edgesForDisplay(edges, options) {
      const list = Array.isArray(edges) ? edges : []
      return list.filter((edge) => {
        // `kind` says knowledge vs structural; the *relation* says 前置/推导/关联.
        if (String(edge?.kind ?? '') !== 'knowledge') return false
        const relation = String(edge?.relation ?? '')
        if (relation === 'related') return options?.showRelated === true
        return relation === 'prerequisite' || relation === 'derivation'
      })
    }

    /** The sentence one edge carries as its evidence, or an empty string. */
    function edgeEvidence(edge) {
      const text = typeof edge?.evidence === 'string' ? edge.evidence.trim() : ''
      return text
    }

    /**
     * A region's share of the biggest region, 0..1 — what the bar under its
     * count draws. Purely visual: the number beside it is still the Host's.
     *
     * @param {number} count
     * @param {number} max
     */
    function regionShare(count, max) {
      const value = Number(count)
      const top = Number(max)
      if (!Number.isFinite(value) || !Number.isFinite(top) || top <= 0) return 0
      return Math.max(value <= 0 ? 0 : 0.04, Math.min(1, value / top))
    }

    /**
     * Where one hit sits: 「在第 X 块」 from the region that lists it, or a plain
     * statement that it is outside every region (未分组).
     *
     * @param {object[]} regions
     * @param {string} noteId
     */
    function regionOfNote(regions, noteId) {
      const list = Array.isArray(regions) ? regions : []
      // Deepest match wins: a note in 统计力学/系综 also belongs to 统计力学.
      let found = null
      for (const region of list) {
        if (Array.isArray(region?.notes) && region.notes.includes(noteId)) {
          if (found === null || Number(region.level) > Number(found.level)) found = region
        }
      }
      return found
    }

    /**
     * What an empty result means, in words: no hit at all, or hits that the Host
     * had to leave out. The two are different problems and say different things.
     *
     * @param {{ hits: number, hitsTotal?: number, hitsOmitted?: number, drawn?: number, omitted?: number }} counts
     * @param {string} query
     */
    function emptyResultMessage(counts, query) {
      const hits = Number(counts?.hits ?? 0)
      const hitsOmitted = Number(counts?.hitsOmitted ?? 0)
      if (hits > 0) return ''
      if (hitsOmitted > 0) return `「${query}」有 ${hitsOmitted} 张命中但被截断了（图上一次只画得下这么多），不是没有。`
      return `「${query}」没命中任何一张 note（标题、正文、tag 都查过了）。`
    }

    /**
     * The chapter dimension's regions, straight from the Host's chapter view.
     *
     * `grouping.regions` only contains blocks that hold notes, so an empty
     * section would vanish there. The chapter view carries every recognised
     * section with `empty: true` and its own `noteCount` — that is the one thing
     * the old 「章节图」 did that the partition panel must keep (t73).
     *
     * @param {object|null} payload
     * @returns {object[]} regions shaped like `grouping.regions`
     */
    /** 「本节 N 张」 next to a section that is acting as a fold. */
    function sectionFoldLabel(node) {
      const count = Number(node?.noteCount ?? 0)
      return `本节 ${Number.isFinite(count) ? count : 0} 张`
    }
    // #fold:end

    // #search:begin — the one filter the human search box and (later) the model
    // both use. test/search.test.js slices this block out and runs it in Node.

    /**
     * Read the box: `tag:热力学 P.44 勾股` is three terms, all of which must
     * match. A bare number is a page (the design lists `44` next to `P.44`).
     * No fuzzy expansion and no suggestions — the user's words, exactly.
     *
     * @param {string} text
     * @returns {{ text: string, terms: { kind: 'tag'|'page'|'text', value: string|number }[] }}
     */
    function parseSearchQuery(text) {
      const raw = String(text ?? '').trim()
      const terms = []
      for (const token of raw.split(/\s+/).filter(Boolean)) {
        const tag = token.match(/^tag:(.+)$/i)
        if (tag !== null) {
          terms.push({ kind: 'tag', value: tag[1] })
          continue
        }
        const page = token.match(/^(?:p\.?|第)?(\d{1,4})(?:页)?$/i)
        if (page !== null) {
          terms.push({ kind: 'page', value: Number(page[1]) })
          continue
        }
        terms.push({ kind: 'text', value: token })
      }
      return { text: raw, terms }
    }

    /** Case-insensitive containment, no stemming, no synonyms. */
    function contains(haystack, needle) {
      return String(haystack ?? '').toLowerCase().includes(String(needle ?? '').toLowerCase())
    }

    /**
     * Does one record match every term?
     *
     * A record is the shape both tabs can produce without inventing data:
     * `{ title, body, tags: string[], page: number|null, origin: string }`.
     * Page matching also accepts `pageEnd` when a record carries a range.
     *
     * @param {{ title?: string, body?: string, tags?: string[], page?: number|null, pageEnd?: number|null, origin?: string }} record
     * @param {{ terms: { kind: string, value: any }[] }} query
     */
    function matchesRecord(record, query) {
      const tags = Array.isArray(record?.tags) ? record.tags : []
      for (const term of query?.terms ?? []) {
        if (term.kind === 'tag') {
          if (!tags.some((tag) => contains(tag, term.value))) return false
          continue
        }
        if (term.kind === 'page') {
          const page = Number(record?.page)
          const pageEnd = Number(record?.pageEnd)
          const hit = page === term.value || (Number.isFinite(pageEnd) && pageEnd === term.value)
          if (!hit) return false
          continue
        }
        const inTitle = contains(record?.title, term.value)
        const inBody = contains(record?.body, term.value)
        const inTag = tags.some((tag) => contains(tag, term.value))
        if (!inTitle && !inBody && !inTag) return false
      }
      return true
    }

    /** 「tag:热力学」 — what the zero-result line quotes（来源筛选已删，2026-11-08 用户判定无意义）。 */
    function describeFilter(text) {
      const trimmed = String(text ?? '').trim()
      return trimmed === '' ? '' : trimmed
    }

    /**
     * Filter records. Returns the kept rows plus what the header must say, so a
     * tab cannot render an empty list without the explanation.
     *
     * @param {object[]} records
     * @param {string} text
     */
    function filterRecords(records, text) {
      const query = parseSearchQuery(text)
      const list = Array.isArray(records) ? records : []
      const rows = list.filter((record) => matchesRecord(record, query))
      return {
        rows,
        total: list.length,
        shown: rows.length,
        filtered: query.terms.length > 0,
        describe: describeFilter(text),
      }
    }
    /**
     * The note-list request for one query.
     *
     * The list used to filter a 500-row local copy, so a note outside the first
     * 500 could be found by the Host and not by the panel (a false negative).
     * Now the box is a **server query** and the Host owns `total/returned/
     * truncated`.
     *
     * @param {{ query?: string, limit?: number }} [options]
     */
    function searchNotesUrl(options) {
      const limit = Number.isFinite(Number(options?.limit)) ? Math.trunc(Number(options.limit)) : 100
      const params = new URLSearchParams()
      params.set('limit', String(limit))
      const query = String(options?.query ?? '').trim()
      if (query !== '') params.set('query', query)
      return `/study-notes/note?${params.toString()}`
    }
    // #search:end

    // #segments:begin — pure helpers, no DOM and no React. test/segments.test.js
    // slices this block out of the file and exercises it in Node, so the split
    // and excerpt formatting have one source and one test.

    /**
     * Soft hint threshold only. The user removed the hard cap (2026-11-08:
     * 「这个上限也是没事强加」): segments accumulate freely, and past this many
     * the dock just says 「当前 N 段」 so a long list is visible at a glance.
     * Nothing is ever refused or dropped.
     */
    const SEGMENT_HINT_COUNT = 8

    /**
     * A reader page can clear **its own selection** at any moment: clicking the
     * header, pressing Escape, or clicking anywhere outside the text column all
     * send `{type:'clear'}`.
     *
     * That message says nothing about the segments the reader already handed
     * over — those are the user's pending batch and only the user removes them
     * (chip ×, 「清空」, or a successful 「写入输入框」). Wiping them on a stray click
     * is the t77 bug where a chip vanished "after a while" (root cause found
     * 2026-11-08: selection-level clear was wired to batch-level clear).
     *
     * @param {object[]} segments
     * @returns {object[]} the same list, untouched
     */
    function segmentsAfterSelectionClear(segments) {
      return Array.isArray(segments) ? segments : []
    }

    /**
     * 「归档」 is a **tag**, not a hidden flag: the data layer has no
     * `archived_at` column (only a hard `DELETE`), so archiving has to be
     * something reversible that survives a restart. A reserved tag is the one
     * write the note routes already allow, and the list filters on it.
     *
     * 删除 = 先归档（可恢复）；「彻底删除」才是真的 DELETE。
     */
    const ARCHIVE_TAG = '已归档'

    /** @param {{ tags?: string[] }} note */
    function isArchived(note) {
      return Array.isArray(note?.tags) && note.tags.includes(ARCHIVE_TAG)
    }

    /**
     * The list's archive filter: hide archived notes by default, or show only
     * them (that is where 恢复 / 彻底删除 live).
     *
     * @param {object[]} notes
     * @param {'hide'|'all'|'only'} mode
     */
    function filterArchived(notes, mode) {
      const list = Array.isArray(notes) ? notes : []
      if (mode === 'all') return list
      if (mode === 'only') return list.filter((note) => isArchived(note))
      return list.filter((note) => !isArchived(note))
    }


    /** One line describing where a segment came from: 「P.42 · 1 段」. */
    function segmentWhere(segment) {
      const page = segmentPageLabel(segment)
      const blocks = Number(segment?.blocks ?? 1)
      const shape = blocks > 0 ? `${blocks} 段` : '1 段'
      return [page, shape].filter(Boolean).join(' · ')
    }

    function segmentPageLabel(segment) {
      if (!Number.isInteger(segment.page) || segment.page < 1) return null
      return segment.pageEnd > segment.page ? `P.${segment.page}–${segment.pageEnd}` : `P.${segment.page}`
    }

    function excerptDraft(segments) {
      return segments.map((segment) => {
        const location = [segment.title, segmentPageLabel(segment)].filter(Boolean).join(' · ')
        const quote = String(segment.text ?? '').split('\n').map((line) => `> ${line}`).join('\n')
        return location ? `${location}\n${quote}` : quote
      }).join('\n\n')
    }
    // #segments:end

    /** The three tab ids this plugin registers. */
    const TAB = {
      reader: 'study-notes:reader',
      notes: 'study-notes:notes',
      graph: 'study-notes:graph',
    }

    let studyCopy

    function useStudyText() {
      const language = React.useSyncExternalStore(studyCopy.subscribeLanguage, studyCopy.readLanguage)
      return React.useMemo(() => ({
        language,
        t: (key, ...args) => studyCopy.studyText(language, key, ...args),
      }), [language])
    }

    function tabText(key) {
      return () => studyCopy.studyText(studyCopy.readLanguage(), key)
    }

    function useDefaultTabTitle(props, localizedTitle) {
      const id = props.tab?.id
      const sidebar = props.ctx?.betterSidebar
      const sessionId = props.scope?.sessionId
      React.useEffect(() => {
        if (id && localizedTitle) sidebar?.updateTab?.(id, { title: localizedTitle }, sessionId)
      }, [id, sidebar, sessionId, localizedTitle])
    }

    /* ══════════════════════════════════════════════════════════════════════
     * Panel store — module-level so the dock chip (a different React tree from
     * the sidebar tabs) can read it through `useSyncExternalStore`.
     * ══════════════════════════════════════════════════════════════════════ */

    const store = createPanelStore()

    /** Counter for reader-frame ids (see ReaderTab's frame registration). */
    let frameSeq = 0
    let readerTabs = null
    let openReader = null

    /** In-flight note-index request shared by both tabs. */
    let notesIndexFlight = null
    let notesIndexFlightVersion = -1

    function createPanelStore() {
      /** @type {any} */
      let state = {
        /** 'reader' | 'graph' — which channel's chip is on screen. */
        active: 'reader',
        reader: {
          /**
           * Accumulated segments (2026-11-08 ruling: a second selection **adds**
           * a chip, it does not replace the previous one). Each entry:
           * `{ key, text, title, materialId, page, pageEnd, paraStart, paraEnd,
           *    blocks, images, refs }`.
           * @type {{ key: string, text: string, title: string, materialId: string|null,
           *   page: number|null, pageEnd: number|null, paraStart: number|null, paraEnd: number|null,
           *   blocks: number, images: number, refs: string[] }[]} */
          segments: [],
          /** No cap. Kept on the snapshot so the dock can show 「当前 N 段」. */
          capacity: null,
          /** Monotonic key source for segment chips. */
          seq: 0,

        },
        graph: {
          command: null,
          /** @type {null | { noteIds: string[], titles: string[], count: number }} */
          selection: null,
        },
        /** Reader iframe posters by tab id (one entry per open reader frame). */
        frames: new Map(),
        /**
         * A context that can reach host services (`sessions`, `conversation`).
         *
         * The plugin's own `ctx` and the dock's injection scope are both
         * service-restricted ("cannot get property without inject"), while the
         * context a sidebar tab receives is not. The tab registers it here so
         * the dock can write the batch into the composer with the same path the
         * single-selection flow already uses.
         */
        serviceCtx: null,
        /**
         * The note list's search. The graph uses the same filter with its own query.
         */
        search: { text: '', source: 'all' },
        /**
         * Notes as the list endpoint returns them (title/body/tags/page/origin).
         * The graph needs the body and the origin to match the same query, and
         * note nodes on the wire only carry the label.
         */
        notesIndex: [],
        /** Which `notesVersion` the index was loaded for (see ensureNotesIndex). */
        notesIndexVersion: -1,
        /** A note the notes tab should focus (set by the graph tab). */
        notesFocus: null,
        /** Bumped when the note list must be reloaded (after save/revert/quiz). */
        notesVersion: 0,
      }
      const listeners = new Set()
      let snapshot = { ...state }

      /**
       * Tell every open reader frame how many segments are held.
       *
       * The cap lives on the Host side of the bridge (one list, one truth), but
       * the page has to refuse *before* it starts a 14-paragraph add — so it
       * gets the count pushed to it on every change.
       */
      function broadcastSegments() {
        for (const poster of state.frames.values()) {
          try {
            poster({
              source: 'study-notes-host',
              type: 'segments-state',
              count: state.reader.segments.length,
              capacity: state.reader.capacity,
            })
          } catch (error) {
            console.error('[study-notes] could not publish the segment count', error)
          }
        }
      }

      function emit() {
        snapshot = { ...state }
        for (const listener of listeners) listener()
      }

      return {
        subscribe(listener) {
          listeners.add(listener)
          return () => listeners.delete(listener)
        },
        getSnapshot() {
          return snapshot
        },
        /** Which pane the user is in; the other channel's chip hides. */
        setActive(channel) {
          if (state.active === channel) return
          state.active = channel
          emit()
        },
        /**
         * Register/unregister one reader frame poster.
         *
         * A **set**, not a single slot: the sidebar can hold more than one
         * reader tab, and each tab owns its own iframe. Chip-level messages
         * (`clear`) are broadcast to every open frame — clearing the chip is
         * about the one active selection, and a frame that has nothing to clear
         * simply ignores it.
         */
        registerServiceCtx(ctx) {
          state.serviceCtx = ctx ?? null
          emit()
        },
        registerFrame(id, poster) {
          if (poster === null || poster === undefined) {
            if (state.frames.has(id)) {
              state.frames.delete(id)
              emit()
            }
            return
          }
          state.frames.set(id, poster)
          emit()
        },
        /** Broadcast one chip-level message to every open reader frame. */
        postToFrame(payload) {
          let delivered = 0
          for (const poster of state.frames.values()) {
            try {
              poster(payload)
              delivered += 1
            } catch (error) {
              console.error('[study-notes] could not post to a reader frame', error)
            }
          }
          return delivered > 0
        },
        /**
         * Append one segment. Always succeeds: there is no cap to hit, and a
         * segment is never dropped or refused.
         *
         * Deliberately does NOT touch materialId/page: the frame reported this
         * segment from the page it is already showing. Changing the src would
         * reload the frame and throw the reader back to the top.
         */
        addReaderSegment(entry) {
          state.active = 'reader'
          state.reader.seq += 1
          const key = `seg-${state.reader.seq}`
          state.reader.segments = [...state.reader.segments, { ...entry, key }]
          emit()
          broadcastSegments()
          return { ok: true, key, count: state.reader.segments.length, capacity: null }
        },
        /** Remove exactly one chip (its own ×), leaving the others alone. */
        removeReaderSegment(key) {
          const next = state.reader.segments.filter((segment) => segment.key !== key)
          if (next.length === state.reader.segments.length) return
          state.reader.segments = next
          emit()
          broadcastSegments()
        },
        /** Drop every chip (used after a successful send and by × on 「全部」). */
        clearReader() {
          if (state.reader.segments.length === 0) return
          state.reader.segments = []
          emit()
          broadcastSegments()
          // Tell the framed pages to drop their marquees as well; the chips and
          // the frames describe the same segments, not two sets.
          try {
            state.frame?.({ source: 'study-notes-host', type: 'clear' })
          } catch (error) {
            console.error('[study-notes] could not tell the reader frame to clear', error)
          }
        },
        setGraphCommand(command) {
          state.graph = { ...state.graph, command }
          emit()
        },
        setGraphSelection(noteIds, notes) {
          if (!Array.isArray(noteIds) || noteIds.length === 0) {
            state.graph.selection = null
          } else {
            state.graph.selection = {
              noteIds: [...noteIds],
              titles: (notes ?? []).map((note) => note.title ?? ''),
              count: noteIds.length,
            }
          }
          state.active = 'graph'
          emit()
        },
        clearGraph() {
          if (state.graph.selection === null) return
          state.graph.selection = null
          emit()
        },
        setSearchText(text) {
          const next = typeof text === 'string' ? text : ''
          if (state.search.text === next) return
          state.search = { ...state.search, text: next }
          emit()
        },
        /** Back to the full view (the one-click clear). */
        clearSearch() {
          if (state.search.text === '') return
          state.search = { text: '', source: 'all' }
          emit()
        },
        setNotesIndex(notes) {
          state.notesIndex = Array.isArray(notes) ? notes : []
          emit()
        },
        /**
         * Load the search index for the current `notesVersion`.
         *
         * One loader for both tabs, and **no early return when the cache is
         * non-empty**: t41 caught the graph skipping the refill forever once it
         * had any rows, which made a later `notesVersion` bump invisible.
         * Concurrent callers share one in-flight request.
         */
        async ensureNotesIndex(version) {
          const wanted = Number(version ?? 0)
          if (state.notesIndexVersion === wanted && state.notesIndex.length > 0) return state.notesIndex
          if (notesIndexFlight !== null && notesIndexFlightVersion === wanted) return notesIndexFlight
          notesIndexFlightVersion = wanted
          notesIndexFlight = (async () => {
            try {
              const data = await getJson(`/study-notes/note?order=reading&limit=${NOTE_INDEX_LIMIT}`)
              const list = Array.isArray(data.notes) ? data.notes : []
              state.notesIndex = list
              state.notesIndexVersion = wanted
              emit()
              return list
            } finally {
              notesIndexFlight = null
            }
          })()
          return notesIndexFlight
        },
        /** Force the search index to reload on the next effect pass. */
        refreshNotes() {
          state.notesIndexVersion = -1
          state.notesVersion += 1
          emit()
        },
        requestNote(noteId) {
          state.notesFocus = noteId ?? null
          state.notesVersion += 1
          emit()
        },
        bumpNotes() {
          state.notesVersion += 1
          emit()
        },
      }
    }

    /* ══════════════════════════════════════════════════════════════════════
     * Host HTTP helpers
     * ══════════════════════════════════════════════════════════════════════ */

    async function getJson(url) {
      const response = await fetch(url, { headers: { accept: 'application/json' } })
      const data = await response.json().catch(() => ({ ok: false, error: 'HTTP ' + response.status }))
      if (!response.ok) throw new Error(data.error ?? 'HTTP ' + response.status)
      return data
    }

    async function sendJson(url, method, body) {
      const response = await fetch(url, {
        method,
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      const data = await response.json().catch(() => ({ ok: false, error: 'HTTP ' + response.status }))
      if (!response.ok) throw new Error(data.error ?? 'HTTP ' + response.status)
      return data
    }

    /** Whitespace-insensitive read-back check (the editor may normalise). */
    function draftContains(draft, text) {
      const squash = (value) => String(value ?? '').replace(/\s+/g, '')
      const needle = squash(text)
      if (needle === '') return false
      const probe = needle.slice(0, Math.min(24, needle.length))
      return squash(draft).includes(probe)
    }

    /**
     * Write one excerpt into a session's composer draft — and **read it back**.
     *
     * The sidebar is our seat; the conversation stays in the middle column. The
     * public write path is `ctx.get('conversation').input.for(actx).setDraft`,
     * where `actx` is the retained session scope from `ctx.sessions.scope(id)`
     * (the same pair `dsh-better-sidebar` uses in
     * `src/client/conversation-draft.ts:172-183`).
     *
     * Why this returns a result object instead of `true/false`: t5 caught the
     * reader saying 「已送进输入框」 while the composer was empty. The old code
     * asked `ctx.get('agents')` for the scope — a service that does not exist
     * on the client, so `for(...)` was never reached and the failure was only
     * logged. A message the user reads must be derived from what happened, so
     * the write is verified by reading the draft back and the outcome travels
     * to the framed page.
     *
     * @param {any} ctx client context
     * @param {string|undefined} sessionId
     * @param {string} text
     * @returns {{ ok: boolean, reason?: string, detail?: string, chars?: number }}
     */
    function writeDraft(ctx, sessionId, text) {
      if (typeof sessionId !== 'string' || sessionId === '') {
        return { ok: false, reason: 'no-session', detail: '没有会话 id（当前是预览/落地页）' }
      }
      try {
        const sessions = ctx.sessions ?? ctx.get('sessions')
        if (sessions === undefined) {
          return { ok: false, reason: 'no-sessions-service', detail: '宿主没提供 sessions 服务' }
        }
        const conversation = ctx.get('conversation')
        if (conversation === undefined) {
          return { ok: false, reason: 'no-conversation-service', detail: '宿主没提供 conversation 服务' }
        }
        const actx = sessions.scope?.(sessionId)
        if (actx === undefined) {
          return { ok: false, reason: 'no-session-scope', detail: '这个会话没有保留的作用域' }
        }
        const input = conversation.input?.for?.(actx)
        if (input === undefined) {
          return { ok: false, reason: 'no-input', detail: '拿不到这个会话的输入机' }
        }
        const before = String(input.state.getSnapshot().draft ?? '')
        input.setDraft(before === '' ? text : `${before}\n\n${text}`)
        const after = String(input.state.getSnapshot().draft ?? '')
        if (!draftContains(after, text)) {
          return { ok: false, reason: 'write-not-landed', detail: '调用了写入，但读回来草稿里没有这段' }
        }
        return { ok: true, chars: after.length }
      } catch (error) {
        return { ok: false, reason: 'threw', detail: String(error?.message ?? error) }
      }
    }

    /** The question the model reads for a graph selection. */
    function graphPrompt(selection) {
      const lines = [`关于这 ${selection.count} 张笔记：`, '']
      selection.noteIds.forEach((id, index) => {
        const title = selection.titles[index]
        lines.push(`- ${title === '' ? id : `${title}（${id}）`}`)
      })
      lines.push('', '请先讲清这几张笔记之间的关系，再决定要不要新建或改写其中某一张。')
      return lines.join('\n')
    }

    /* ══════════════════════════════════════════════════════════════════════
     * The dock chip
     * ══════════════════════════════════════════════════════════════════════ */

    /**
     * One line about the active channel's selection, with a dismiss control.
     *
     * Two shapes, on purpose (t4 acceptance):
     *  - reader: 「选中：<书名> · P.xx · N 段 + M 张图」
     *  - graph : 「选中：N 张笔记」
     * The channel that is not active renders nothing — switching panes
     * collapses the other chip but keeps its data, so switching back shows it
     * again without re-selecting.
     */
    /**
     * One note as a filter record. The list payload already carries every field
     * the query needs (title/body/tags/page/origin); the graph gets the same
     * fields from `state.notesIndex`, so both tabs feed the same shape into
     * `filterRecords()` and cannot disagree.
     */
    /** 资料清单缓存：`[[week02:P.10]]` 要用资料名换 id，只拉一次。 */
    let materialsCache = null
    async function listMaterialChoices() {
      if (materialsCache !== null) return materialsCache
      const response = await fetch('/study-notes/material')
      const payload = await response.json()
      const list = Array.isArray(payload?.materials) ? payload.materials : []
      materialsCache = list.map((material) => ({
        id: String(material.id ?? ''),
        label: String(material.title ?? material.name ?? material.path ?? ''),
        path: String(material.path ?? ''),
      }))
      return materialsCache
    }

    /** 按名字找资料：先精确、再包含（不分大小写）。找不到返回 ''。 */
    async function resolveMaterialByLabel(label) {
      const wanted = String(label ?? '').trim().toLowerCase()
      if (wanted === '') return ''
      const list = await listMaterialChoices()
      const hit = list.find((material) => material.label.toLowerCase() === wanted)
        ?? list.find((material) => material.label.toLowerCase().includes(wanted))
        ?? list.find((material) => material.path.toLowerCase().includes(wanted))
      return hit === undefined ? '' : hit.id
    }

    function openSidebarNote(sidebar, sessionId, noteId, title, req = String(Date.now())) {
      return sidebar.openTab({
        type: TAB.notes,
        id: `note:${noteId}`,
        title: String(title ?? '笔记'),
        meta: { noteId, req },
      }, { sessionId })
    }

    async function openNoteSource(sessionId, note, parsed, raw, readerTitle) {
      const label = parsed.materialLabel
      const materialId = parsed.materialId ?? (label ? await resolveMaterialByLabel(label) : note?.source?.materialId)
      if (!materialId) {
        return label
          ? `库里找不到资料「${label}」，跳不到 ${raw}`
          : `这张 note 没记来源资料，跳不到 ${raw}`
      }
      const page = parsed.page
      const excerpt = note?.pdfExcerpt
      const bookTitle = parsed.materialTitle || (note?.source?.materialId === materialId ? note.bookTitle : null) || label
      try {
        openReader(sessionId, {
          materialId, page, title: bookTitle || readerTitle,
          excerpt: parsed.para === null && excerpt?.materialId === materialId && excerpt.page === page
            ? { ...excerpt, sessionId } : null,
        })
      } catch (error) {
        return `资料未打开：${error.message}`
      }
      return ''
    }



    /**
     * 把一个 `[[…]]` 目标解析成「跳到哪」。
     *
     * **纯函数**，不碰 DOM、不碰 state——两个渲染引擎（现在的 HTML 块编辑器、
     * 将来的单编辑器装饰层）都调它。C16 换编辑器时只换「谁把点击传进来」，
     * 这个函数一行都不用改（2026-11-09 用户问「会不会返工」，这就是答案）。
     *
     * 认得的写法：
     * - `P.11` / `p11` / `P11`        → 第 11 页
     * - `P.11#2`                     → 第 11 页第 2 段
     * - `第十页` / `第10页` / `第 10 页` → 第 10 页
     * - `11页` / `第11页#2`           → 同上（带段落号）
     * - 其他                          → 当笔记标题
     *
     * @param {unknown} raw
     * @returns {{kind:'page',page:number,para:number|null}|{kind:'note',title:string}}
     */
    function parseWikiTarget(raw) {
      const text = String(raw ?? '').trim()
      const para = (match) => (match === undefined || match === null ? null : Number(match))
      // P.11 / p11 / P11#2
      const ascii = /^[Pp]\.?(\d{1,4})(?:#(\d+))?$/.exec(text)
      if (ascii !== null) return { kind: 'page', page: Number(ascii[1]), para: para(ascii[2]) }
      // 第 10 页 / 第十页（含「页」字必须有，避免把「第3章」当页码）
      const cn = /^第\s*([0-9０-９一二三四五六七八九十百零]{1,6})\s*页(?:#(\d+))?$/.exec(text)
      if (cn !== null) {
        const page = toChinesePage(cn[1])
        if (page !== null) return { kind: 'page', page, para: para(cn[2]) }
      }
      // 11页 / 第11页#2
      const bare = /^(?:第\s*)?(\d{1,4})\s*页(?:#(\d+))?$/.exec(text)
      if (bare !== null) return { kind: 'page', page: Number(bare[1]), para: para(bare[2]) }
      // 资料名:页码 —— 一条笔记挂多份资料时必须这样写（[[week02:P.10]] / [[week02:第10页#2]]）
      const labelled = /^(.+?)\s*:\s*(?:[Pp]\.?\s*(\d{1,4})|第?\s*(\d{1,4})\s*页)(?:#(\d+))?$/.exec(text)
      if (labelled !== null) {
        const page = Number(labelled[2] ?? labelled[3])
        if (Number.isFinite(page) && page > 0) {
          return { kind: 'page', materialLabel: labelled[1].trim(), page, para: para(labelled[4]) }
        }
      }
      return { kind: 'note', title: text }
    }

    /** 「十」「十二」「二十一」「10」「１２」→ 数字；认不出返回 null。 */
    function toChinesePage(raw) {
      const text = String(raw ?? '').trim()
      if (/^[0-9０-９]+$/.test(text)) {
        const digits = text.replace(/[０-９]/g, (ch) => String(ch.charCodeAt(0) - 0xff10))
        return Number(digits)
      }
      const digits = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 }
      let total = 0
      let current = 0
      for (const ch of text) {
        if (ch in digits) {
          current = digits[ch]
          continue
        }
        if (ch === '十') {
          total += (current === 0 ? 1 : current) * 10
          current = 0
          continue
        }
        if (ch === '百') {
          total += (current === 0 ? 1 : current) * 100
          current = 0
          continue
        }
        return null
      }
      const value = total + current
      return value > 0 ? value : null
    }

    function noteRecord(note) {
      return {
        id: note.id,
        title: note.title ?? '',
        body: note.body ?? '',
        tags: Array.isArray(note.tags) ? note.tags : [],
        page: note.source?.page ?? note.page ?? null,
        pageEnd: note.source?.pageEnd ?? null,
        origin: note.origin ?? 'model',
      }
    }

    /**
     * The search row: one text box, the three source choices, and an honest
     * count. Used by **both** tabs (design §4.1.2.1) so the two cannot drift.
     *
     * Filters on every keystroke (no Enter), never suggests completions: the
     * user's words are taken literally ("猜错词比不猜更烦").
     */
    function SearchRow(props) {
      const { text, source } = props.search
      const t = props.t
      const filtered = props.describe !== ''
      return h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: 6, margin: '0 0 10px' } },
        h(
          'div',
          { style: { display: 'flex', gap: 6, alignItems: 'center' } },
          h('input', {
            type: 'search',
            className: 'sn-input',
            // Deliberately no completion list and no combobox role: the user's
            // words are taken literally (猜错词比不猜更烦).
            'aria-label': t?.('search') ?? '检索笔记：标题、正文、tag:热力学、P.44',
            placeholder: t?.('search') ?? '检索：标题 / 正文 / tag:热力学 / P.44',
            value: text,
            autoComplete: 'off',
            spellCheck: false,
            onChange: (event) => props.onSearch(event.target.value),
            style: { flex: '1 1 auto' },
          }),
          text === '' && source === 'all'
            ? null
            : h(
                'button',
                { type: 'button', className: 'sn-btn', onClick: props.onClear },
                t?.('clear') ?? '清空',
              ),
        ),
        props.showCount === false ? null : h(
          'div',
          { style: { display: 'flex', gap: 4, flexWrap: 'wrap', alignItems: 'center' } },
          h(
            'span',
            { className: 'sn-muted', style: { marginLeft: 6, fontSize: 11.5 } },
            // A server answer is printed as the Host wrote it — 「共 N 命中，
            // 显示 M」 comes from `page.note`, never recomputed here.
            props.server?.note
              ? props.server.note
              : props.describe !== ''
                ? `${props.shown} 条（当前筛选：${props.describe}）`
                : (t?.('searchCount', props.shown) ?? `${props.shown} 条`),
          ),
          props.pending === true ? h('span', { className: 'sn-muted', style: { fontSize: 11 } }, '· 正在问服务端…') : null,
          props.truncated === true
            ? h(
                'span',
                { className: 'sn-muted', style: { fontSize: 11.5, color: 'var(--sn-warn)' } },
                `· 已加载前 ${NOTE_INDEX_LIMIT} 张（单次上限），更早的笔记还没进来`,
              )
            : null,
        ),
        props.showCount !== false && filtered && props.shown === 0
          ? h(
              'div',
              { className: 'sn-muted', style: { fontSize: 12 } },
              `0 条（当前筛选：${props.describe}）—— 没有笔记符合，换个词或点「清空」回到全部`,
            )
          : null,
      )
    }

    /** Pending reader excerpts and the independent graph selection. */
    function SelectionDock(props) {
      const state = React.useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
      const [flash, setFlash] = React.useState('')
      const active = state.active
      const segments = state.reader.segments
      const graph = state.graph.selection
      const serviceCtx = state.serviceCtx
      const sessionId = props.sessionId

      function writeExcerpts() {
        if (segments.length === 0) return
        const draft = serviceCtx === null
          ? { ok: false, reason: 'no-service-ctx', detail: '还没有打开过阅读标签页，拿不到写草稿的上下文' }
          : writeDraft(serviceCtx, sessionId, excerptDraft(segments))
        if (draft.ok) store.clearReader()
        setFlash(draft.ok
          ? `已写入输入框（${segments.length} 段），可以接着提问`
          : `没能写进输入框（${draft.detail ?? draft.reason}）：选段还在，可重试`)
        store.postToFrame({
          type: 'batch-result',
          ok: draft.ok,
          count: segments.length,
          reason: draft.reason ?? null,
          detail: draft.detail ?? null,
        })
      }

      if (active === 'reader' && segments.length > 0) {
        return h(
          'div',
          { style: { display: 'flex', flexDirection: 'column', gap: 4, margin: '0 0 6px' } },
          segments.map((segment) =>
            h(Chip, {
              key: segment.key,
              label: `选中：${segmentLabel(segment)}`,
              title: String(segment.text ?? '').slice(0, 400),
              onClear: () => store.removeReaderSegment(segment.key),
            }),
          ),
          h(
            'div',
            { className: 'sn-actions', 'data-group': 'action', style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', font: 'inherit', marginTop: 6 } },
            h(
              'button',
              {
                type: 'button',
                onClick: writeExcerpts,
                'data-action': 'send-batch',
                style: {
                  border: 0,
                  borderRadius: 8,
                  padding: '6px 14px',
                  background: 'var(--sn-brand, Highlight)',
                  color: 'var(--sn-card, HighlightText)',
                  font: 'inherit',
                  cursor: 'pointer',
                },
              },
              `写入输入框（${segments.length} 段）`,
            ),
            // Soft hint only: a long list is announced, never trimmed.
            segments.length > SEGMENT_HINT_COUNT
              ? h('span', { className: 'sn-muted', style: { fontSize: 11.5 } }, `当前 ${segments.length} 段`)
              : null,
            h(
              'button',
              {
                type: 'button',
                onClick: () => store.clearReader(),
                style: { border: 0, background: 'transparent', color: 'inherit', font: 'inherit', cursor: 'pointer', opacity: 0.7 },
              },
              '全部清掉',
            ),
          ),
          flash === '' ? null : h('div', { style: { opacity: 0.75 } }, flash),
        )
      }
      if (active === 'graph' && graph !== null) {
        return h(Chip, {
          label: `选中：${graph.count} 张笔记`,
          title: graph.titles.filter(Boolean).slice(0, 8).join('、'),
          onClear: () => {
            sendJson('/study-notes/graph-selection', 'DELETE').catch(() => {})
            store.clearGraph()
          },
        })
      }
      return active === 'reader' && flash !== '' ? h('div', { role: 'status', className: 'sn-muted' }, flash) : null
    }

    /** 「书名 · P.42 · 1 段」 — the same shape the single-selection chip had. */
    function segmentLabel(segment) {
      const where = [segment.title, segmentWhere(segment)].filter(Boolean).join(' · ')
      return where
    }

    function Chip(props) {
      return h(
        'div',
        {
          style: {
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            margin: '0 0 6px',
            padding: '4px 8px',
            borderRadius: 8,
            border: '1px solid var(--sn-line, color-mix(in srgb, currentColor 22%, transparent))',
            background: 'var(--sn-brand-soft, color-mix(in srgb, currentColor 6%, transparent))',
            color: 'var(--sn-ink2, currentColor)',
            font: 'var(--dsw-font-xxs-12, 12px/1.5 inherit)',
            maxWidth: '100%',
          },
          title: props.title,
        },
        h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, props.label),
        h(
          'button',
          {
            type: 'button',
            'aria-label': '取消选区',
            onClick: props.onClear,
            style: {
              border: 0,
              background: 'transparent',
              color: 'inherit',
              cursor: 'pointer',
              font: 'inherit',
              lineHeight: 1,
              padding: '0 2px',
            },
          },
          '×',
        ),
      )
    }

    /* ══════════════════════════════════════════════════════════════════════
     * Shared look — hierarchy from type, not from boxes (genui paradigm)
     * ══════════════════════════════════════════════════════════════════════ */

    const CSS = `
      /* ── 设计令牌（t112 浅色 / t124 深色）────────────────────────────────
         一套键名、两套值。**前景和背景必须来自同一套**——上一版的事故就是把
         宿主的前景色套在自己的浅底上（白底白字），反过来在深色下就是一块刺眼
         的白。所以这里不再出现任何 --dsw-alias-* 变量：两边都由自己给。

         跟随主题：宿主若在 <html>/<body> 上打 data-theme="dark"（或 .dark），
         用属性选择器接管；没有标记就退到 prefers-color-scheme。不提供开关。 */
      .sn-root {
        /* 浅色（照旧程序 feedback_mvp） */
        /* 用户 2026-11-08：米色配白底文字对比不足 → 底压深、卡片纯白、正文更深。 */
        --sn-bg: #efece6;
        --sn-card: #ffffff;
        --sn-gcard-bg: #ffffff;
        --sn-ink: #171b20;
        --sn-ink2: #59636d;
        --sn-ink3: #737c84;
        --sn-line: #cfd0cc;
        --sn-brand: #4b627a;
        --sn-brand-soft: #e7ebef;
        --sn-brand-ink: #34495e;
        --sn-warn: #b07d16;
        --sn-danger: #c0392b;
        --sn-ok: #2e9e6b;
        /* 知识图谱专用：画布比页面底略深一档，点阵更低对比；区域框再浅一档。 */
        --sn-graph-bg: #fbfcfd;
        /* 参考程序（LaoZhuangYuan.app）读数：节点深蓝、边按关系分四种淡彩。 */
        --sn-node-dot: #2b6cb0;
        --sn-edge-pale-prerequisite: #f0c4cb;
        --sn-edge-pale-derivation: #f2d3b6;
        --sn-edge-pale-related: #c9ced6;
        --sn-edge-strong: #9aa3ad;
        --sn-card-bar: #7aa7d9;
        --sn-region-tint-0: #e9effb;
        --sn-region-tint-1: #e8f1f3;
        --sn-region-tint-2: #eef0f8;
        --sn-region-tint-3: #eef2e9;
        --sn-region-tint-4: #f2edf6;
        --sn-region-tint-5: #eaf1fa;
        --sn-graph-dot: #f1f3f6;
        --sn-region-bg: #e9effb;
        --sn-region-line: #2f5fa8;
        /* PDF 画布底：白纸黑字，深色下也只换“桌面”不换纸 */
        --sn-slide-bg: #ffffff;
        --sn-slide-ink: #171b20;
        --sn-reader-scheme: light;
        --sn-pdf-bg: #e6e4df;
        --sn-pdf-placeholder: rgb(207 209 212);
        --sn-radius: 10px;
        --sn-shadow: 0 1px 2px rgba(32, 37, 43, .04);
        --sn-gap: 24px;
        --sn-font: 15px;
        --sn-line-height: 1.6;
        background: var(--sn-bg); color: var(--sn-ink);
      }
      /* 深色：暖深灰（不纯黑）、卡片稍亮、字浅灰（不纯白）。键名与浅色一一对应。 */
      .sn-root[data-sn-theme="dark"], html[data-theme="dark"] .sn-root, body[data-theme="dark"] .sn-root, .dark .sn-root {
        --sn-bg: #1c1b19;
        --sn-card: #24231f;
        --sn-gcard-bg: #302e29;
        --sn-ink: #e9e6e0;
        --sn-ink2: #b3aea6;
        --sn-ink3: #8d8880;
        --sn-line: #3a3833;
        --sn-brand: #8fa8c4;
        --sn-brand-soft: #2c3440;
        --sn-brand-ink: #dbe4ee;
        --sn-warn: #d9a441;
        --sn-danger: #e08379;
        --sn-ok: #7fc3a0;
        --sn-graph-bg: #171614;
        --sn-node-dot: #7fb2e8;
        --sn-edge-pale-prerequisite: #6a4a52;
        --sn-edge-pale-derivation: #6b5540;
        --sn-edge-pale-related: #4a5058;
        --sn-edge-strong: #8b949e;
        --sn-card-bar: #4f7ba8;
        --sn-region-tint-0: #1d2430;
        --sn-region-tint-1: #1c2626;
        --sn-region-tint-2: #20222e;
        --sn-region-tint-3: #1f2620;
        --sn-region-tint-4: #251f2a;
        --sn-region-tint-5: #1b2430;
        --sn-graph-dot: #2a2824;
        --sn-region-bg: #201f1c;
        --sn-region-line: #34322d;
        --sn-slide-bg: #ffffff;
        --sn-slide-ink: #171b20;
        --sn-reader-scheme: dark;
        --sn-pdf-bg: #14130f;
        --sn-pdf-placeholder: rgb(65 67 71);
        --sn-shadow: 0 1px 2px rgba(0, 0, 0, .35);
      }
      @media (prefers-color-scheme: dark) {
        .sn-root:not([data-sn-theme="light"]) {
          --sn-bg: #1c1b19;
          --sn-card: #24231f;
          --sn-gcard-bg: #302e29;
          --sn-ink: #e9e6e0;
          --sn-ink2: #b3aea6;
          --sn-ink3: #8d8880;
          --sn-line: #3a3833;
          --sn-brand: #8fa8c4;
          --sn-brand-soft: #2c3440;
          --sn-brand-ink: #dbe4ee;
          --sn-warn: #d9a441;
          --sn-danger: #e08379;
          --sn-ok: #7fc3a0;
          --sn-slide-bg: #ffffff;
          --sn-slide-ink: #171b20;
          --sn-reader-scheme: dark;
          --sn-pdf-bg: #14130f;
          --sn-pdf-placeholder: rgb(65 67 71);
          --sn-shadow: 0 1px 2px rgba(0, 0, 0, .35);
        }
      }
      /* ── 图谱 B 形态（t128）：三色箭头 + 卡片节点 ─────────────────────── */
      .sn-root {
        --sn-edge-prerequisite: #2f6f5b;   /* 前置：绿（走在前面的） */
        --sn-edge-derivation: #8a5a00;     /* 推导：琥珀 */
        --sn-edge-related: #5b6b8c;        /* 关联：蓝灰 */
      }
      .sn-root[data-sn-theme="dark"], html[data-theme="dark"] .sn-root, body[data-theme="dark"] .sn-root, .dark .sn-root {
        --sn-edge-prerequisite: #6fc4a6;
        --sn-edge-derivation: #e0a94a;
        --sn-edge-related: #9db0d4;
      }
      @media (prefers-color-scheme: dark) {
        .sn-root:not([data-sn-theme="light"]) {
          --sn-edge-prerequisite: #6fc4a6;
          --sn-edge-derivation: #e0a94a;
          --sn-edge-related: #9db0d4;
        }
      }
      /* 卡片节点：13px 标题，两行以内省略号；整块可点。 */
      .sn-gcard { background: var(--sn-gcard-bg); border: 1px solid var(--sn-line); position: absolute; width: 168px; box-sizing: border-box; text-align: left;
        background: var(--sn-card); border: 1px solid var(--sn-line); border-radius: var(--sn-radius);
        box-shadow: var(--sn-shadow); padding: 8px 10px; cursor: pointer; font: inherit;
        color: var(--sn-ink); display: grid; gap: 2px; }
      .sn-gcard:hover { border-color: var(--sn-brand); }
      .sn-gcard-title { font-size: 13px; line-height: 1.35; font-weight: 600;
        display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
      .sn-gcard-meta { font-size: 11px; color: var(--sn-ink3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      /* 分区框：按 tag 套的浅框 */
      .sn-gframe { position: absolute; border: 1px dashed var(--sn-line); border-radius: var(--sn-radius);
        background: var(--sn-brand-soft); opacity: .5; }
      .sn-gframe-label { position: absolute; font-size: 11px; color: var(--sn-ink2); white-space: nowrap; }
      .sn-edge-label { font-size: 10.5px; fill: var(--sn-ink2); }
      .sn-reader { display: flex; flex-direction: column; width: 100%; height: 100%; min-height: 0; color-scheme: var(--sn-reader-scheme); }
      .sn-study-bar, .sn-pdf-ctl { display: flex; align-items: center; flex: none; flex-wrap: wrap;
        font-size: 12px; line-height: 1.5; gap: 4px; padding: 4px 8px; font-variant-numeric: tabular-nums; }
      .sn-study-bar { gap: 8px; background: var(--sn-card); border-bottom: 1px solid var(--sn-line); }
      .sn-study-bar label, .sn-study-switch { display: inline-flex; align-items: center; gap: 6px; }
      .sn-study-bar label { color: var(--sn-ink2); min-width: 0; flex: 1 1 auto; }
      .sn-study-bar select { font: inherit; color: var(--sn-ink); background: var(--sn-card);
        border: 1px solid var(--sn-line); border-radius: 6px; padding: 2px 4px; min-width: 0; cursor: pointer; }
      .sn-study-switch { font: inherit; font-weight: 600; color: var(--sn-ink); border: 0;
        padding: 4px 0; background: transparent; cursor: pointer; }
      .sn-study-switch::after { content: ""; width: 24px; height: 14px; border-radius: 1em;
        background: radial-gradient(circle at 7px center, var(--sn-card) 5px, transparent 6px) var(--sn-ink3); }
      .sn-study-switch[aria-pressed="true"]::after { background-color: var(--sn-brand);
        background-position: 10px center; }
      .sn-study-bar .sn-muted { margin-left: auto; }
      .sn-reader :is(button, select, input):focus-visible { outline: 2px solid var(--sn-brand); outline-offset: -1px; }
      .sn-pdf-ctl { justify-content: space-between; }
      .sn-pdf-ctl button { display: inline-flex; align-items: center; justify-content: center; min-width: 26px;
        height: 26px; padding: 0 6px; border-radius: 6px; background: transparent; border: 0;
        color: var(--sn-ink); cursor: pointer; font: inherit; font-weight: 500; white-space: nowrap; }
      .sn-pdf-ctl button:disabled { color: var(--sn-ink3); opacity: .55; cursor: default; }
      .sn-pdf-ctl button:enabled:hover { background: var(--sn-card); color: var(--sn-brand); }
      .sn-pdf-ctl button[data-pdf-mode] { gap: 4px; padding-inline-start: 2px; color: var(--sn-brand-ink); }
      .sn-pdf-ctl button:has(>svg:only-child):not([data-pdf-mode]) { padding: 0; }
      .sn-page-nav, .sn-zoom, .sn-page-number { display: inline-flex; align-items: center; gap: 2px; }
      .sn-page-number { gap: 4px; white-space: nowrap; }
      .sn-page-number input { box-sizing: border-box; width: 5ch; min-width: 3em; appearance: textfield;
        padding: 2px; font: inherit; color: var(--sn-ink); background: var(--sn-card); text-align: center;
        border: 1px solid var(--sn-line); border-radius: 6px; }
      .sn-page-number input::-webkit-inner-spin-button { appearance: none; }
      .sn-zoom { margin-left: auto; }
      .sn-zoom [data-pdf-zoom-label] { min-width: 5ch; text-align: center; }
      .sn-zoom::after { content: ""; width: 1px; height: 1.2em; background: var(--sn-line); }
      .sn-zoom [data-pdf-fit] { order: 1; }
      .sn-pptx-stage { flex: 1 1 auto; min-height: 0; overflow: auto; background: var(--sn-pdf-bg);
        display: flex; flex-direction: column; padding: 8px; }
      .sn-pptx-sheet { position: relative; container-type: inline-size; flex: none; width: 100%; margin: auto;
        background: var(--sn-slide-bg); color: var(--sn-slide-ink); overflow: hidden;
        box-shadow: 0 1px 4px color-mix(in srgb, var(--sn-ink) 12%, transparent); }
      .sn-pptx-flow { box-sizing: border-box; display: flex; flex-direction: column; gap: 16px;
        padding: 20px; font-size: var(--sn-font); overflow-wrap: anywhere; }
      .sn-pptx-flow [data-pptx-shape="title"] { font-size: 19px; }
      .sn-pptx-flow img { align-self: center; max-width: 100%; }
      .sn-pptx-sheet .missing { display: grid; place-items: center; color: var(--sn-ink2); background: var(--sn-card); }
      .sn-pptx-empty { display: grid; gap: 8px; justify-items: center; margin: auto; padding: 16px; }
      .sn-reader-loading { align-self: center; margin: auto; color: var(--sn-ink2); font-size: 13px; }
      /* PDF 画布区域：只换“桌面”与边框，纸面（canvas 内容）原样，绝不反色。 */
      .sn-pdf-scroll { overflow-anchor: none; background: var(--sn-pdf-bg); border: 1px solid var(--sn-line); border-radius: var(--sn-radius); }
      .sn-pdf-scroll [data-pdf-page-frame] { background: var(--sn-pdf-placeholder); }
      .sn-pdf-scroll [data-pdf-bitmap] { filter: none; }
      .sn-source-page { background: none; border: 0; color: var(--sn-accent); cursor: pointer;
        font: inherit; padding: 0; text-decoration: underline; text-underline-offset: 2px; }
      .sn-search-highlight { position: absolute; inset: 0; pointer-events: none; overflow: hidden; }
      .sn-search-highlight span { position: absolute; background: color-mix(in srgb, var(--sn-accent) 45%, transparent); outline: 1px solid var(--sn-accent); }
      .sn-pdf-excerpt { position: absolute; inset: 0; overflow: hidden; pointer-events: none; }
      .sn-pdf-excerpt span { position: absolute; background: color-mix(in srgb, var(--sn-accent) 35%, transparent); }
      /* PDF.js TextLayer uses page-relative coordinates, including on rotated pages. */
      .sn-pdf-text {
        position: absolute; inset: 0; overflow: clip; line-height: 1;
        text-align: initial; text-size-adjust: none; forced-color-adjust: none;
        transform-origin: 0 0; user-select: text; z-index: 0;
      }
      .sn-pdf-text :is(span, br) {
        position: absolute; color: transparent; white-space: pre;
        cursor: text; transform-origin: 0 0; z-index: 1;
      }
      .sn-pdf-text span.markedContent { top: 0; height: 0; z-index: auto; }
      .sn-pdf-text [data-pdf-selection-boundary] { position: absolute; inset: 0; cursor: text; }
      .sn-pdf-text [data-pdf-selection-boundary][hidden] { display: none; }
      .sn-pdf-text span[role="img"] { user-select: none; cursor: default; }
      .sn-pdf-text ::selection { background: color-mix(in srgb, var(--sn-accent) 30%, transparent); }
      .sn-pdf-text br::selection { background: transparent; }
      .sn-pdf-text[data-main-rotation="90"] { transform: rotate(90deg) translateY(-100%); }
      .sn-pdf-text[data-main-rotation="180"] { transform: rotate(180deg) translate(-100%, -100%); }
      .sn-pdf-text[data-main-rotation="270"] { transform: rotate(270deg) translateX(-100%); }
      @media (max-width: 520px) { .sn-root { --sn-gap: 20px; } }

      /* One accent for the whole panel, defined here rather than read from the
         host: the host's brand token is the *label* colour in the dark theme
         (var(--sn-card)), so a primary button coloured by it rendered white on white.
         The plugin's accent is its own. */
      /* 只用本插件自己的令牌，**不许让宿主主题变量赢**：
         宿主深色主题下 --dsw-alias-label-primary 是白色，而我们是浅色底
         → 白字配暖米灰底，整面板看不见（2026-11-08 用户实测「白底白字」）。 */
      .sn-root { --sn-accent: var(--sn-brand); background: var(--sn-bg); color: var(--sn-ink);
        font: var(--sn-font, 15px)/var(--sn-line-height, 1.6) -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif; }
      .sn-root h1, .sn-root h2, .sn-root h3 { font-weight: 650; letter-spacing: -0.01em; }
      .sn-card, .sn-region, .sn-note-row { background: var(--sn-card); border-radius: var(--sn-radius);
        box-shadow: var(--sn-shadow); padding: var(--sn-gap); }
      .sn-scroll { overflow: auto; height: 100%; }
      .sn-pad { padding: 12px 12px 40px; }
      .sn-muted { color: var(--sn-ink2); font-size: 12px; }
      .sn-btn { border: 1px solid var(--sn-line); background: transparent; color: inherit;
        border-radius: 8px; padding: 4px 10px; font: inherit; cursor: pointer; }
      .sn-btn:hover { border-color: var(--sn-accent, var(--sn-brand)); color: var(--sn-accent, var(--sn-brand)); }
      .sn-btn[disabled] { opacity: .45; cursor: default; }
      .sn-btn.primary { background: var(--sn-accent, var(--sn-brand)); border-color: transparent; color: #fff; }
      .sn-btn.primary[disabled] { background: var(--sn-accent, var(--sn-brand)); }
      .sn-btn.primary:hover { filter: brightness(1.06); color: #fff; }
      .sn-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
      .sn-list { list-style: none; margin: 0; padding: 0; }
      .sn-list > li { border-bottom: 1px solid var(--sn-line); }
      .sn-item { display: flex; gap: 8px; align-items: baseline; width: 100%; text-align: left;
        padding: 8px 4px; background: transparent; border: 0; color: inherit; font: inherit; cursor: pointer; }
      .sn-item:hover { color: var(--sn-accent, var(--sn-brand)); }
      .sn-item[data-on="true"] { color: var(--sn-accent, var(--sn-brand)); font-weight: 600; }
      .sn-input, .sn-textarea { width: 100%; border: 1px solid var(--sn-line);
        border-radius: 8px; background: transparent; color: inherit; font: inherit; padding: 6px 8px; }
      /* 块编辑器：高度跟着内容走（auto-grow），绝不出现「内容被切一刀」的观感。 */
      /* 单编辑器（CodeMirror）：跟正文同一套字体与留白，不抢视觉 */
      .sn-cm .cm-editor { font: inherit; color: inherit; background: transparent; }
      .sn-cm .cm-editor.cm-focused { outline: none; }
      .sn-cm .cm-content { padding: 0; caret-color: var(--sn-ink); }
      .sn-cm .cm-scroller { font: inherit; }
      .sn-cm .cm-line { padding-inline: 0; }
      .sn-cm .cm-activeLine { background: transparent; }
      .sn-cm .cm-focused .cm-activeLine { background: color-mix(in srgb, var(--sn-brand) 8%, transparent); }
      .sn-cm .cm-cursor { border-left-color: var(--sn-ink); }
      .sn-cm .cm-gutters { display: none; }
      .sn-textarea { min-height: 0; resize: vertical; line-height: 1.7; overflow: hidden; }
      .sn-material-search { padding: 4px; flex: 0 0 auto; min-width: 0; border-top: 1px solid var(--sn-line); }
      .sn-material-search form { display: flex; align-items: center; gap: 2px; padding: 1px 2px;
        border: 1px solid var(--sn-line); border-radius: 8px; background: var(--sn-card); }
      .sn-material-search:focus-within form { border-color: var(--sn-accent); }
      .sn-material-search .sn-input { flex: 1 1 0; width: 0; min-width: 0; border: 0; padding: 3px 2px;
        outline: none; font-size: 13px; line-height: 20px; }
      .sn-material-search .sn-input::-webkit-search-cancel-button { display: none; }
      .sn-material-search button { flex: none; display: grid; place-items: center; width: 26px; height: 26px;
        padding: 0; border: 0; border-radius: 6px; background: transparent; color: var(--sn-ink2); cursor: pointer; }
      .sn-material-search button:disabled { opacity: .45; cursor: default; }
      .sn-material-search button:enabled:hover { background: var(--sn-brand-soft); color: var(--sn-accent); }
      .sn-material-search button:focus-visible { outline: 2px solid var(--sn-accent); outline-offset: -2px; }
      .sn-search-count { flex: none; font-size: 12px; white-space: nowrap; font-variant-numeric: tabular-nums; }
      .sn-search-count:not(:empty) { padding: 0 8px 0 4px; margin-right: 2px; border-right: 1px solid var(--sn-line); }
      .sn-search-message { font-size: 12px; overflow-wrap: anywhere; }
      .sn-section { margin-top: 18px; }
      .sn-section > h3 { font-size: 13px; margin: 0 0 6px; }
      .sn-divider { height: 1px; background: var(--sn-line); margin: 14px 0; border: 0; }
      .sn-spec { display: flex; flex-direction: column; }
      .sn-text-display { font-size: 22px; font-weight: 650; letter-spacing: -0.012em; }
      .sn-text-h1 { font-size: 19px; font-weight: 650; }
      .sn-text-h2 { font-size: 16px; font-weight: 650; margin: 2px 0; }
      .sn-text-h3 { font-size: 14px; font-weight: 650; }
      .sn-text-body { font-size: 13.5px; line-height: 1.75; }
      .sn-text-muted { font-size: 12px; color: var(--sn-ink2); }
      .sn-text-caption { font-size: 11.5px; color: var(--sn-ink2); line-height: 1.6; }
      .sn-math { font-family: "Cambria Math", "STIX Two Math", Georgia, serif; }
      .sn-code { font: 12px/1.6 ui-monospace, SFMono-Regular, Menlo, monospace; background: rgba(127,127,127,.10);
        border-radius: 8px; padding: 8px 10px; white-space: pre-wrap; word-break: break-word; }
      .sn-inline-code { font: 12px/1.4 ui-monospace, Menlo, monospace; background: rgba(127,127,127,.14);
        border-radius: 4px; padding: 0 4px; }
      .sn-image { margin: 0; }
      .sn-image img { max-width: 100%; border-radius: 8px; border: 1px solid var(--sn-line); display: block; }
      .sn-image figcaption { font-size: 11.5px; color: var(--sn-ink2); margin-top: 5px; line-height: 1.6; }
      .sn-callout { border-radius: 10px; padding: 9px 11px; font-size: 12.5px; line-height: 1.7;
        border: 1px solid var(--sn-line); }
      .sn-callout[data-tone="info"] { background: rgba(79,107,255,.06); border-color: rgba(79,107,255,.22); }
      .sn-callout[data-tone="success"] { background: rgba(40,160,90,.08); border-color: rgba(40,160,90,.24); }
      .sn-callout[data-tone="warning"] { background: rgba(214,158,46,.10); border-color: rgba(214,158,46,.28); }
      .sn-callout[data-tone="error"] { background: rgba(203,60,60,.09); border-color: rgba(203,60,60,.26); }
      .sn-badge { display: inline-block; border-radius: 999px; padding: 0 7px; font-size: 11px; line-height: 17px;
        background: rgba(127,127,127,.14); }
      .sn-badge[data-tone="warning"] { background: rgba(214,158,46,.18); }
      .sn-badge[data-tone="success"] { background: rgba(40,160,90,.16); }
      .sn-question { border-top: 1px solid var(--sn-line); padding-top: 10px; margin-top: 10px; }
      .sn-options { display: flex; flex-direction: column; gap: 4px; margin-top: 6px; }
      .sn-option { text-align: left; border: 1px solid var(--sn-line); background: transparent;
        color: inherit; font: inherit; border-radius: 8px; padding: 5px 9px; cursor: pointer; }
      .sn-option:hover { border-color: var(--sn-accent, var(--sn-brand)); }
      .sn-option[data-picked="true"] { border-color: var(--sn-accent, var(--sn-brand));
        background: rgba(79,107,255,.08); }
      .sn-option[data-verdict="right"] { border-color: rgba(40,160,90,.6); background: rgba(40,160,90,.10); }
      .sn-option[data-verdict="wrong"] { border-color: rgba(203,60,60,.55); background: rgba(203,60,60,.08); }
      .sn-explain { font-size: 11.5px; color: var(--sn-ink2); margin-top: 5px; }
      .sn-plot-controls { display: flex; flex-direction: column; gap: 6px; margin-top: 8px; }
      .sn-param { display: flex; align-items: center; gap: 8px; font-size: 11.5px; color: var(--sn-ink2); }
      .sn-param input[type=range] { flex: 1; accent-color: var(--sn-accent, var(--sn-brand)); }
      .sn-param output { min-width: 42px; text-align: right; font-variant-numeric: tabular-nums;
        color: var(--sn-ink); }
      .sn-figure-note { font-size: 11.5px; color: var(--sn-ink2); margin-top: 4px; }
      .sn-rev { display: flex; gap: 8px; font-size: 11.5px; padding: 3px 0; color: var(--sn-ink2); }
      .sn-rev b { color: var(--sn-ink); font-weight: 600; }
      .sn-error { color: var(--sn-danger); font-size: 12px; }
      /* The SVG is drawn at its layout size (real pixels). A 100% width rule
         would scale the whole graph up and turn 11px labels into 25px ones. */
      /* 画布不许撑开容器盖住别的控件：限宽 + 由外层裁切（2026-11-08 截图实锤）。 */
      .sn-graph { display: block; max-width: 100%; border-radius: 8px; }
      .sn-graph-scroll { overflow: auto; max-width: 100%; }
      /* 画布要跟面板区分开，否则看不出「这块能拖」。底色一档 + 24px 点阵。 */
      /* Cytoscape 只画几何；覆盖层统一排版，公式也按卡片的字号缩放。 */
      .sn-cy-overlay { position: absolute; inset: 0; pointer-events: none; overflow: hidden; }
      .sn-cy-region, .sn-cy-title, .sn-cy-relation { position: absolute; box-sizing: border-box; }
      .sn-cy-region {
        border: 0; padding: 0; background: transparent; font: inherit; text-align: left;
        line-height: 1; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
        pointer-events: auto; cursor: pointer;
      }
      .sn-cy-region:hover, .sn-cy-region:focus-visible { text-decoration: underline; }
      .sn-cy-title {
        display: grid; place-items: center; text-align: center; overflow: hidden;
      }
      .sn-cy-title-text {
        display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3;
        overflow: hidden; overflow-wrap: anywhere; max-width: 100%; max-height: 4.05em;
      }
      .sn-cy-title-text > * { margin: 0; font: inherit; }
      .sn-cy-title-text .katex { font-size: 1em; }
      .sn-cy-relation {
        padding: .15em .45em; border-radius: .45em; white-space: nowrap;
        background: var(--sn-graph-bg); font-weight: 600; line-height: 1.2;
      }
      /* Cytoscape 画布：自己管平移缩放，容器只要给高度 */
      .sn-cy-wrap { position: relative; border: 1px solid var(--sn-line); border-radius: 10px; overflow: hidden; background: var(--sn-graph-bg); height: 520px; }
      .sn-cy { width: 100%; height: 100%; }
      .sn-graph-canvas {
        fill: var(--sn-graph-bg);
      }
      .sn-graph-dots {
        fill: url(#sn-graph-dot-pattern);
      }
      /* 区域背景：淡填充 + 柔和描边。原来不透明填充像大色块压在卡片上（2026-11-09 反馈）。 */
      .sn-region-box { fill: var(--sn-region-bg); fill-opacity: .55; stroke: var(--sn-region-line); stroke-opacity: .75; stroke-width: 1.5; }
      /* 父区域：虚线 + 更淡，表示「包着一层」，不与子区域的实框争视觉 */
      .sn-region-parent { fill-opacity: .28; stroke-opacity: .55; stroke-dasharray: 6 5; }
      .sn-region-label { fill: var(--sn-ink2); }
      /* 文字描边底色：让节点文字盖住线条后仍可读（浅色用卡片白，深色用深底） */
      .sn-root { --sn-graph-halo: var(--sn-card); }
      .sn-graph circle { cursor: pointer; }
      .sn-node text { user-select: none; }
      .sn-viewbtn { border: 0; background: transparent; color: var(--sn-ink2);
        font: inherit; font-size: 11.5px; cursor: pointer; padding: 2px 5px; border-radius: 6px; }
      .sn-viewbtn[data-on="true"] { color: var(--sn-accent, var(--sn-brand)); background: rgba(47,107,255,.12); font-weight: 600; }
      .sn-scope-options { flex-wrap: nowrap; overflow-x: auto; }
      .sn-scope-chip { flex: none; border: 1px solid var(--sn-line); border-radius: 12px; }
      .sn-scope-outsider {
        border: 1px dashed var(--sn-line); border-radius: 8px; color: var(--sn-ink2);
        background: rgba(127,127,127,.06); padding: 5px 8px; text-align: left; cursor: pointer;
      }
      .sn-graph-controls { position: sticky; top: 0; z-index: 2; background: var(--sn-bg);
        padding: 4px 0 6px; font-size: 11.5px; }
      .sn-node-check { cursor: pointer; }
      .sn-check { accent-color: var(--sn-accent, var(--sn-brand)); }
      .sn-toolbar { position: sticky; top: 0; z-index: 5; background: var(--sn-bg);
        padding: 8px 12px 6px; border-bottom: 1px solid var(--sn-line); }
      .sn-viewbar { display: flex; gap: 10px; font-size: 12px; }
      .sn-viewbar button { border: 0; background: transparent; color: var(--sn-ink2);
        font: inherit; cursor: pointer; padding: 3px 0; }
      .sn-viewbar button[data-on="true"] { color: var(--sn-accent, var(--sn-brand)); font-weight: 600; }
    `

    /** Same-origin KaTeX stylesheet (vendored — never a CDN, t92). */
    const KATEX_CSS_HREF = WEB_ASSET_BASE + 'vendor/katex.min.css'

    /**
     * Styles for the plugin's own chrome **and** the rendered Markdown.
     *
     * The `<link>` is emitted once per mount and the browser de-duplicates it,
     * so the note detail and every later Markdown surface share one stylesheet
     * (and its 20 vendored woff2 fonts, resolved relative to the CSS file).
     */
    function Styles() {
      return h(
        React.Fragment,
        null,
        h('link', { rel: 'stylesheet', href: KATEX_CSS_HREF, 'data-sn-katex': 'true' }),
        h('style', null, CSS),
        h('style', null, MARKDOWN_CSS),
      )
    }

    /* ══════════════════════════════════════════════════════════════════════
     * Inline rich text + the GenUI subset renderer
     *
     * The teaching templates are `dsh-ui` specs (src/templates.js). Rendering
     * them here — instead of depending on @changfenhuang/dsh-genui, which is
     * not guaranteed to be installed — keeps the plugin dependency-free while
     * the **document format** stays exactly GenUI's. Only the node types the
     * templates emit are implemented; an unknown type renders its raw JSON in a
     * muted line rather than disappearing.
     * ══════════════════════════════════════════════════════════════════════ */

    /** `**bold**`, ``code``, `$math$`, `==mark==`, `[text](url)` — no HTML. */
    function RichText(props) {
      const text = String(props.content ?? '')
      const pattern = /(\*\*[^*]+\*\*|`[^`]+`|\$[^$]+\$|==[^=]+==|\[[^\]]+\]\([^)]+\))/g
      const parts = []
      let last = 0
      let match
      let index = 0
      while ((match = pattern.exec(text)) !== null) {
        if (match.index > last) parts.push(text.slice(last, match.index))
        const token = match[0]
        index += 1
        if (token.startsWith('**')) parts.push(h('strong', { key: index }, token.slice(2, -2)))
        else if (token.startsWith('`')) parts.push(h('code', { key: index, className: 'sn-inline-code' }, token.slice(1, -1)))
        else if (token.startsWith('$')) parts.push(h('span', { key: index, className: 'sn-math' }, token.slice(1, -1)))
        else if (token.startsWith('==')) parts.push(h('mark', { key: index }, token.slice(2, -2)))
        else {
          const link = token.match(/^\[([^\]]+)\]\(([^)]+)\)$/)
          parts.push(
            link === null
              ? token
              : h('a', { key: index, href: link[2], target: '_blank', rel: 'noreferrer' }, link[1]),
          )
        }
        last = match.index + token.length
      }
      if (last < text.length) parts.push(text.slice(last))
      return h('span', null, parts)
    }

    /**
     * Render one `dsh-ui` node.
     *
     * @param {{ node: any, ctxState: any, key?: string }} props
     */
    function SpecNode(props) {
      const node = props.node
      if (node === null || node === undefined) return null
      if (typeof node === 'string') return h('div', { className: 'sn-text-body' }, h(RichText, { content: node }))
      if (typeof node !== 'object') return null
      const type = node.type
      switch (type) {
        case 'text':
          return h(
            'div',
            { className: `sn-text-${node.size ?? 'body'}`, style: node.align ? { textAlign: node.align } : undefined },
            h(RichText, { content: node.content }),
          )
        case 'list':
          return h(
            'ul',
            { style: { margin: '2px 0', paddingLeft: 18, fontSize: 13 } },
            (node.items ?? []).map((item, index) => {
              if (typeof item === 'string') return h('li', { key: index }, h(RichText, { content: item }))
              if (item && typeof item === 'object' && item.type) {
                return h('li', { key: index }, h(SpecNode, { node: item, ctxState: props.ctxState }))
              }
              return h(
                'li',
                { key: index },
                h('div', null, h(RichText, { content: item?.title ?? '' })),
                item?.desc ? h('div', { className: 'sn-muted' }, h(RichText, { content: item.desc })) : null,
              )
            }),
          )
        case 'keyvalue':
          return h(
            'div',
            { style: { display: 'flex', flexDirection: 'column', gap: 3, fontSize: 12.5 } },
            (node.pairs ?? []).map((pair, index) =>
              h(
                'div',
                { key: index, style: { display: 'flex', gap: 10, alignItems: 'baseline' } },
                h('span', { className: 'sn-muted', style: { flex: '0 0 auto', minWidth: 64 } }, h(RichText, { content: pair.key })),
                h('span', null, h(RichText, { content: pair.value })),
              ),
            ),
          )
        case 'callout':
          return h(
            'div',
            { className: 'sn-callout', 'data-tone': node.tone ?? 'info' },
            node.title ? h('div', { style: { fontWeight: 650, marginBottom: 2 } }, h(RichText, { content: node.title })) : null,
            h(RichText, { content: node.content }),
          )
        case 'image':
          return h(ImageNode, { node })
        case 'code':
          return h('pre', { className: 'sn-code' }, String(node.code ?? ''))
        case 'badge':
          return h('span', { className: 'sn-badge', 'data-tone': node.tone }, node.label)
        case 'divider':
          return h('hr', { className: 'sn-divider' })
        case 'stat':
          return h(
            'div',
            null,
            h('div', { className: 'sn-muted' }, node.label),
            h('div', { style: { fontSize: 20, fontWeight: 650, fontVariantNumeric: 'tabular-nums' } }, node.value),
          )
        case 'progress':
          return h(
            'div',
            null,
            h(
              'div',
              { style: { height: 4, borderRadius: 999, background: 'rgba(127,127,127,.18)', overflow: 'hidden' } },
              h('div', {
                style: {
                  width: `${Math.max(0, Math.min(100, Number(node.value) || 0))}%`,
                  height: '100%',
                  background: 'var(--sn-accent, var(--sn-brand))',
                },
              }),
            ),
            node.label ? h('div', { className: 'sn-muted', style: { marginTop: 3 } }, node.label) : null,
          )
        case 'card':
          return h(
            'div',
            {
              style: {
                border: '1px solid var(--sn-line)',
                borderRadius: 10,
                padding: '10px 12px',
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
              },
            },
            node.title ? h('div', { style: { fontWeight: 650 } }, h(RichText, { content: node.title })) : null,
            ...(node.items ?? []).map((child, index) => h(SpecNode, { key: index, node: child, ctxState: props.ctxState })),
          )
        case 'row':
        case 'col':
          return h(
            'div',
            {
              style: {
                display: 'flex',
                flexDirection: type === 'row' ? 'row' : 'column',
                gap: node.gap ?? 8,
                flexWrap: node.wrap === false ? 'nowrap' : 'wrap',
                alignItems: type === 'row' ? 'flex-start' : 'stretch',
              },
            },
            ...(node.items ?? []).map((child, index) => h(SpecNode, { key: index, node: child, ctxState: props.ctxState })),
          )
        case 'grid':
          return h(
            'div',
            { style: { display: 'grid', gridTemplateColumns: `repeat(${Number(node.cols) || 2}, minmax(0, 1fr))`, gap: 8 } },
            ...(node.items ?? []).map((child, index) => h(SpecNode, { key: index, node: child, ctxState: props.ctxState })),
          )
        case 'steps':
          return h(
            'ol',
            { style: { margin: '2px 0', paddingLeft: 18, fontSize: 13 } },
            (node.steps ?? []).map((step, index) =>
              h(
                'li',
                { key: index },
                h('div', null, h(RichText, { content: step.title ?? '' })),
                step.desc ? h('div', { className: 'sn-muted' }, h(RichText, { content: step.desc })) : null,
              ),
            ),
          )
        case 'table':
          return h(
            'table',
            { style: { borderCollapse: 'collapse', fontSize: 12.5, width: '100%' } },
            h(
              'thead',
              null,
              h(
                'tr',
                null,
                (node.columns ?? []).map((column, index) =>
                  h(
                    'th',
                    { key: index, style: { textAlign: 'left', borderBottom: '1px solid var(--sn-line)', padding: '4px 6px' } },
                    h(RichText, { content: column }),
                  ),
                ),
              ),
            ),
            h(
              'tbody',
              null,
              (node.rows ?? []).map((row, rowIndex) =>
                h(
                  'tr',
                  { key: rowIndex },
                  row.map((cell, cellIndex) =>
                    h(
                      'td',
                      { key: cellIndex, style: { borderBottom: '1px solid var(--sn-line)', padding: '4px 6px' } },
                      h(RichText, { content: String(cell ?? '') }),
                    ),
                  ),
                ),
              ),
            ),
          )
        case 'plot':
          return h(PlotNode, { node })
        case 'radio':
          return h(RadioNode, { node, ctxState: props.ctxState })
        case 'submit':
          return h(SubmitNode, { node, ctxState: props.ctxState })
        case 'quiz':
          return h(QuizNode, { node })
        default:
          return h('div', { className: 'sn-muted' }, `（这个教学模板用到的 ${String(type)} 组件，面板还没实现，原始内容：${JSON.stringify(node).slice(0, 160)}）`)
      }
    }

    /**
     * A GenUI `image` node: same-origin URL only, caption below, alt above.
     * Never `data:` or a filesystem path — the Host route is the only source.
     */
    function ImageNode(props) {
      const node = props.node
      const src = typeof node.src === 'string' ? node.src : ''
      const [broken, setBroken] = React.useState(false)
      if (src === '' || (!src.startsWith('/') && !/^https?:/i.test(src)) || broken) {
        return h(
          'div',
          { className: 'sn-muted' },
          `（图取不回来：${src === '' ? '没有地址' : src}）`,
        )
      }
      return h(
        'figure',
        { className: 'sn-image' },
        node.alt ? h('div', { className: 'sn-muted', style: { marginBottom: 4 } }, node.alt) : null,
        h('img', { src, alt: node.alt ?? '', loading: 'lazy', onError: () => setBroken(true) }),
        node.caption ? h('figcaption', null, h(RichText, { content: node.caption })) : null,
      )
    }

    /* ── plot: function curve with draggable parameters ─────────────────── */

    /**
     * A tiny expression evaluator for the `plot` node.
     *
     * Supports what the templates emit plus the functions GenUI's plot lists
     * (`sin cos tan asin acos atan sqrt cbrt exp log ln abs floor ceil round
     * min max pow`), constants `pi e tau`, the variable `x` and single-letter
     * parameters. No `eval`, no `Function` — the spec is data, never code.
     */
    function compileExpression(source) {
      const text = String(source ?? '')
      let at = 0

      function skip() {
        while (at < text.length && /\s/.test(text[at])) at += 1
      }

      function parseSum() {
        let node = parseProduct()
        for (;;) {
          skip()
          const op = text[at]
          if (op !== '+' && op !== '-') return node
          at += 1
          const rhs = parseProduct()
          const left = node
          node = op === '+' ? (vars) => left(vars) + rhs(vars) : (vars) => left(vars) - rhs(vars)
        }
      }

      function parseProduct() {
        let node = parsePower()
        for (;;) {
          skip()
          const op = text[at]
          if (op !== '*' && op !== '/') return node
          at += 1
          const rhs = parsePower()
          const left = node
          node = op === '*' ? (vars) => left(vars) * rhs(vars) : (vars) => left(vars) / rhs(vars)
        }
      }

      function parsePower() {
        const base = parseUnary()
        skip()
        if (text[at] !== '^') return base
        at += 1
        const exponent = parsePower()
        return (vars) => Math.pow(base(vars), exponent(vars))
      }

      function parseUnary() {
        skip()
        if (text[at] === '-') {
          at += 1
          const node = parseUnary()
          return (vars) => -node(vars)
        }
        if (text[at] === '+') {
          at += 1
          return parseUnary()
        }
        return parseAtom()
      }

      function parseAtom() {
        skip()
        if (text[at] === '(') {
          at += 1
          const node = parseSum()
          skip()
          if (text[at] !== ')') throw new Error('缺少右括号')
          at += 1
          return node
        }
        const number = text.slice(at).match(/^\d+(\.\d+)?/)
        if (number !== null) {
          at += number[0].length
          const value = Number(number[0])
          return () => value
        }
        const name = text.slice(at).match(/^[A-Za-z_][A-Za-z0-9_]*/)
        if (name === null) throw new Error(`看不懂的表达式：${text.slice(at, at + 8)}`)
        at += name[0].length
        const id = name[0]
        if (id === 'pi') return () => Math.PI
        if (id === 'e') return () => Math.E
        if (id === 'tau') return () => Math.PI * 2
        skip()
        if (text[at] === '(') {
          at += 1
          const args = []
          skip()
          if (text[at] !== ')') {
            for (;;) {
              args.push(parseSum())
              skip()
              if (text[at] === ',') {
                at += 1
                continue
              }
              break
            }
          }
          if (text[at] !== ')') throw new Error('函数缺少右括号')
          at += 1
          const fn = MATH_FUNCTIONS[id]
          if (fn === undefined) throw new Error(`不支持的函数：${id}`)
          return (vars) => fn(...args.map((arg) => arg(vars)))
        }
        if (id === 'x') return (vars) => vars.x
        if (id.length === 1) return (vars) => vars[id] ?? 1
        throw new Error(`不支持的变量：${id}`)
      }

      const compiled = parseSum()
      skip()
      if (at !== text.length) throw new Error(`表达式有多余内容：${text.slice(at)}`)
      return compiled
    }

    const MATH_FUNCTIONS = {
      sin: Math.sin,
      cos: Math.cos,
      tan: Math.tan,
      asin: Math.asin,
      acos: Math.acos,
      atan: Math.atan,
      sqrt: Math.sqrt,
      cbrt: Math.cbrt,
      exp: Math.exp,
      ln: Math.log,
      log: Math.log10,
      abs: Math.abs,
      floor: Math.floor,
      ceil: Math.ceil,
      round: Math.round,
      min: Math.min,
      max: Math.max,
      pow: Math.pow,
    }

    /**
     * SVG curve + one slider per parameter. Dragging redraws locally (zero
     * round trip); the y axis is locked once the curve first renders, which is
     * what makes "拖参数看形状怎么变" legible.
     */
    function PlotNode(props) {
      const node = props.node
      const series = Array.isArray(node.series) ? node.series : []
      const first = series[0] ?? {}
      const exprSource = String(first.expr ?? 'x')
      const params = Array.isArray(first.params) ? first.params : []
      const [values, setValues] = React.useState(() => params.map((param) => Number(param.value ?? 1)))
      const [lockRange, setLockRange] = React.useState(null)
      // The y axis is locked while a parameter moves, so a bigger value must
      // leave the box instead of rescaling everything: clip it, or the curve
      // paints over the prose above the plot.
      const clipId = `sn-plot-${React.useId().replace(/[^a-zA-Z0-9_-]/g, '')}`

      let evaluate = null
      let error = null
      try {
        evaluate = compileExpression(exprSource)
      } catch (problem) {
        error = problem instanceof Error ? problem.message : String(problem)
      }

      const xMin = Number.isFinite(Number(node.xMin)) ? Number(node.xMin) : -3
      const xMax = Number.isFinite(Number(node.xMax)) ? Number(node.xMax) : 3
      const samples = []
      if (evaluate !== null) {
        const vars = { x: 0 }
        params.forEach((param, index) => {
          vars[param.name] = values[index]
        })
        for (let step = 0; step <= 160; step += 1) {
          const x = xMin + ((xMax - xMin) * step) / 160
          vars.x = x
          let y = evaluate(vars)
          if (!Number.isFinite(y)) y = null
          samples.push({ x, y })
        }
      }
      const finite = samples.filter((sample) => sample.y !== null)
      let yMin = finite.length === 0 ? -1 : Math.min(...finite.map((sample) => sample.y))
      let yMax = finite.length === 0 ? 1 : Math.max(...finite.map((sample) => sample.y))
      if (lockRange !== null) {
        yMin = lockRange[0]
        yMax = lockRange[1]
      }
      if (yMax - yMin < 1e-6) {
        yMax += 1
        yMin -= 1
      }
      const width = 280
      const height = 150
      const pad = 8
      const sx = (x) => pad + ((x - xMin) / (xMax - xMin)) * (width - pad * 2)
      const sy = (y) => height - pad - ((y - yMin) / (yMax - yMin)) * (height - pad * 2)
      const path = finite
        .map((sample, index) => `${index === 0 ? 'M' : 'L'}${sx(sample.x).toFixed(2)},${sy(sample.y).toFixed(2)}`)
        .join(' ')
      const x0 = sx(xMin) + ((0 - xMin) / (xMax - xMin)) * (width - pad * 2)
      const y0 = sy(Math.max(yMin, Math.min(yMax, 0)))

      return h(
        'div',
        null,
        node.title ? h('div', { className: 'sn-muted', style: { marginBottom: 4 } }, node.title) : null,
        error !== null
          ? h('div', { className: 'sn-muted' }, `这条曲线画不出来：${error}`)
          : h(
              'svg',
              {
                viewBox: `0 0 ${width} ${height}`,
                width: '100%',
                style: { maxWidth: 360, display: 'block', touchAction: 'none', overflow: 'hidden' },
                role: 'img',
                'aria-label': `${exprSource} 的曲线`,
              },
              h('defs', null, h('clipPath', { id: clipId }, h('rect', { x: pad, y: pad, width: width - pad * 2, height: height - pad * 2 }))),
              h('rect', { x: 0, y: 0, width, height, fill: 'transparent' }),
              h('g', { clipPath: `url(#${clipId})` },
              h('line', {
                x1: pad,
                y1: y0,
                x2: width - pad,
                y2: y0,
                stroke: 'currentColor',
                strokeOpacity: 0.18,
                strokeWidth: 1,
              }),
              h('line', {
                x1: x0,
                y1: pad,
                x2: x0,
                y2: height - pad,
                stroke: 'currentColor',
                strokeOpacity: 0.18,
                strokeWidth: 1,
              }),
              h('path', {
                d: path,
                fill: 'none',
                stroke: 'var(--sn-accent, var(--sn-brand))',
                strokeWidth: 1.8,
                strokeLinejoin: 'round',
              }),
              ),
            ),
        h(
          'div',
          { className: 'sn-plot-controls' },
          params.map((param, index) =>
            h(
              'label',
              { key: param.name, className: 'sn-param' },
              h('span', { style: { minWidth: 22 } }, param.name),
              h('input', {
                type: 'range',
                min: Number(param.min ?? -3),
                max: Number(param.max ?? 3),
                step: Number(param.step ?? 0.1),
                value: values[index],
                onChange: (event) => {
                  const next = values.slice()
                  next[index] = Number(event.target.value)
                  setValues(next)
                  if (lockRange === null && finite.length > 0) setLockRange([yMin, yMax])
                },
              }),
              h('output', null, Number(values[index]).toFixed(2)),
            ),
          ),
          h('div', { className: 'sn-muted' }, `${exprSource} · x ∈ [${xMin}, ${xMax}]`),
        ),
      )
    }

    /* ── quiz nodes: radio groups graded locally by a submit ────────────── */

    function RadioNode(props) {
      const node = props.node
      const group = node.group ?? node.label
      const picked = props.ctxState?.answers?.[group]
      const graded = props.ctxState?.graded === true
      return h(
        'div',
        { className: 'sn-question' },
        h('div', { style: { fontWeight: 600, fontSize: 13 } }, h(RichText, { content: node.label })),
        h(
          'div',
          { className: 'sn-options' },
          (node.options ?? []).map((option, index) => {
            const pickedThis = picked === index
            let verdict
            if (graded && node.answer !== undefined) {
              if (index === node.answer) verdict = 'right'
              else if (pickedThis) verdict = 'wrong'
            }
            return h(
              'button',
              {
                key: index,
                type: 'button',
                className: 'sn-option',
                'data-picked': String(pickedThis),
                'data-verdict': verdict,
                onClick: () => props.ctxState?.setAnswer(group, index),
              },
              h(RichText, { content: option }),
            )
          }),
        ),
        graded && node.explanation
          ? h('div', { className: 'sn-explain' }, h(RichText, { content: `解析：${node.explanation}` }))
          : null,
      )
    }

    function SubmitNode(props) {
      const node = props.node
      const state = props.ctxState ?? {}
      const groups = Array.isArray(node.groups) ? node.groups : []
      const answers = state.answers ?? {}
      const answered = groups.filter((group) => answers[group] !== undefined).length
      return h(
        'div',
        { className: 'sn-row', style: { marginTop: 10 } },
        h(
          'button',
          {
            type: 'button',
            className: 'sn-btn primary',
            disabled: groups.length > 0 && answered < groups.length,
            onClick: () => state.setGraded?.(true),
          },
          node.label ?? '交卷',
        ),
        h('span', { className: 'sn-muted' }, state.graded === true ? '已判分（本地，不联网）' : `${answered}/${groups.length} 已作答`),
      )
    }

    /** A self-contained `quiz` node (options carry `correct`): click to grade. */
    function QuizNode(props) {
      const node = props.node
      const [picked, setPicked] = React.useState(null)
      return h(
        'div',
        { className: 'sn-question' },
        h('div', { style: { fontWeight: 600, fontSize: 13 } }, h(RichText, { content: node.question })),
        h(
          'div',
          { className: 'sn-options' },
          (node.options ?? []).map((option, index) => {
            let verdict
            if (picked !== null) {
              if (option.correct === true) verdict = 'right'
              else if (picked === index) verdict = 'wrong'
            }
            return h(
              'button',
              {
                key: index,
                type: 'button',
                className: 'sn-option',
                'data-picked': String(picked === index),
                'data-verdict': verdict,
                onClick: () => setPicked(index),
              },
              h(RichText, { content: option.label ?? String(option) }),
              picked === index && option.feedback
                ? h('div', { className: 'sn-explain' }, h(RichText, { content: option.feedback }))
                : null,
            )
          }),
        ),
        picked !== null && node.explanation
          ? h('div', { className: 'sn-explain' }, h(RichText, { content: node.explanation }))
          : null,
      )
    }

    /** One whole `dsh-ui` document (`{title, gap, items}`). */
    function SpecView(props) {
      const spec = props.spec
      const [answers, setAnswers] = React.useState({})
      const [graded, setGraded] = React.useState(false)
      React.useEffect(() => {
        setAnswers({})
        setGraded(false)
      }, [spec])
      if (spec === null || spec === undefined) return null
      const ctxState = {
        answers,
        graded,
        setAnswer: (group, index) => setAnswers((previous) => ({ ...previous, [group]: index })),
        setGraded,
      }
      return h(
        'div',
        { className: 'sn-spec', style: { gap: Number(spec.gap) || 10 } },
        spec.title ? h('div', { className: 'sn-text-h2' }, h(RichText, { content: spec.title })) : null,
        ...(spec.items ?? []).map((node, index) => h(SpecNode, { key: index, node, ctxState })),
      )
    }

    /**
     * What a rendered note body looks like. Deliberately small: KaTeX brings its
     * own typography; this covers the Obsidian-flavoured blocks (`callout`,
     * `wiki-link`) and code, which would otherwise inherit the panel's UI font.
     */
    const MARKDOWN_CSS = `
      .sn-md, .sn-note-measure { font-size: var(--sn-font); }
      .sn-note-toolbar .sn-row { flex-wrap: nowrap; }
      .sn-note-toolbar .sn-btn { font-size: 13px; white-space: nowrap; }
      .sn-note-toolbar .sn-note-back { border-color: transparent; padding-inline: 0; }
      .sn-note-toolbar [data-note-save] { margin-inline-start: auto; }
      .sn-note-toolbar [data-note-save]:enabled { background: var(--sn-brand); color: var(--sn-card); }
      .sn-note-paper { container-type: inline-size; background: var(--sn-card); padding: 18px 16px 40px; min-height: 100%; box-sizing: border-box; }
      .sn-note-detail { max-inline-size: 40ic; margin-inline: auto; }
      .sn-note-fields { padding-bottom: 12px; margin-bottom: 16px; border-bottom: 1px solid var(--sn-line); }
      .sn-note-fields textarea { field-sizing: content; display: block; resize: none; inline-size: 100%; min-block-size: 1lh;
        box-sizing: border-box; border: 0; border-radius: 4px; background: transparent; color: inherit;
        font: inherit; padding: 0; overflow-wrap: anywhere; }
      .sn-note-fields textarea:hover { background: color-mix(in srgb, var(--sn-brand) 6%, transparent); }
      .sn-note-fields textarea:focus { outline: 2px solid var(--sn-brand); outline-offset: 2px; }
      .sn-note-fields .sn-note-title { text-wrap: balance; font-size: clamp(19px, 100cqi / 16, 22px); line-height: 1.35; font-weight: 650; }
      .sn-note-tags { display: flex; gap: 6px; align-items: baseline; color: var(--sn-ink2); font-size: 12px; margin-top: 8px; }
      .sn-note-tags > span { color: var(--sn-accent); font-weight: 600; flex: none; }
      .sn-note-tags textarea { min-inline-size: 0; }
      .sn-note-detail [data-note-sources] { margin-top: 18px; border-top: 1px solid var(--sn-line); padding-top: 12px; }
      .sn-note-detail .sn-source-page { background: var(--sn-brand-soft); border-radius: 6px; padding: 3px 8px;
        color: var(--sn-brand-ink); overflow-wrap: anywhere; text-decoration: none; }
      .sn-note-detail .sn-source-page:hover { text-decoration: underline; }
      .sn-md { line-height: 1.8; }
      .sn-md > *:first-child { margin-top: 0; }
      .sn-md > *:last-child { margin-bottom: 0; }
      .sn-md p { margin: 0 0 .6em; }
      /* WCAG 2.2 SC 1.4.8 uses 40 CJK characters as its line-width reference. */
      .sn-note-measure { max-inline-size: min(100%, 40ic); min-inline-size: 0; margin-inline: auto; }
      .sn-note-measure .katex-display { overflow-x: auto; overflow-y: hidden; padding-block: .15em; }
      .sn-note-measure .katex-display > .katex { min-inline-size: max-content; font-size: 1.1em; }
      .sn-note-measure table { display: block; max-inline-size: 100%; overflow-x: auto; }
      .sn-note-measure .cm-content { min-inline-size: 0; }
      /* Make the local scrollbar visible on overflowing formulas and wide tables. */
      .sn-note-measure :is(.sn-cm-table, .katex-display, .sn-cm-math-inline)::-webkit-scrollbar { height: 6px; }
      .sn-note-measure :is(.sn-cm-table, .katex-display, .sn-cm-math-inline)::-webkit-scrollbar-thumb {
        background: color-mix(in srgb, var(--sn-brand) 50%, transparent); border-radius: 6px; }
      .sn-note-questions { border-top: 1px solid var(--sn-line); margin-top: 16px; padding-top: 12px; }
      .sn-note-questions .sn-row { margin-block: 12px 6px; }
      .sn-root.sn-quiz { margin-block: 1em; border-radius: var(--sn-radius); padding: 1em 1.25em;
        background: var(--sn-card); border: 1px solid var(--sn-line); min-inline-size: 0; }
      .sn-quiz > header, .sn-quiz footer { display: flex; align-items: center; flex-wrap: wrap; gap: .75em; }
      .sn-quiz > header { justify-content: space-between; color: var(--sn-brand-ink); margin-bottom: .8em; }
      .sn-quiz .sn-note-body { max-inline-size: 100%; overflow-wrap: anywhere; }
      .sn-quiz small { color: var(--sn-ink2); }
      .sn-quiz fieldset { margin: 1em 0 0; padding: .4em 0 0; border: 0; min-inline-size: 0; }
      .sn-quiz legend { padding: 0; font-weight: 600; }
      .sn-quiz label { display: flex; gap: .6em; align-items: baseline; border-radius: .5em;
        padding: .4em; cursor: pointer; overflow-wrap: anywhere; }
      .sn-quiz input { accent-color: var(--sn-brand); }
      .sn-quiz label:hover, .sn-quiz label:has(:checked) { background: var(--sn-brand-soft); }
      .sn-quiz footer { margin-top: .75em; }
      .sn-note-questions article { border-left: 2px solid var(--sn-line); padding-inline-start: 12px; margin-block: 8px; }
      .sn-note-questions article .sn-note-body { margin-inline: 0; overflow-wrap: anywhere; }
      .sn-note-questions .sn-answer { color: var(--sn-ink2); font-size: 12px; margin-top: 6px; }
      /* The editor and Markdown reader share one image measure; never crop a diagram. */
      /* CM inserts inline caret guards around these widgets. A block would
         put each guard on its own empty line above and below the content. */
      .sn-cm .cm-line > :is(.sn-cm-table, .sn-cm-image, .sn-cm-math-block) {
        display: inline-block; inline-size: 100%; vertical-align: middle;
      }
      .sn-cm-image { display: block; max-inline-size: 100%; }
      .sn-md img, .sn-cm-image img { display: block; max-inline-size: 100%; block-size: auto;
        box-sizing: border-box; margin: .6em auto; border: 1px solid var(--sn-line); border-radius: 8px; cursor: zoom-in; }
      .sn-md img:focus-visible, .sn-cm-image img:focus-visible { outline: 2px solid var(--sn-brand); outline-offset: 2px; }
      .sn-image-dialog { box-sizing: border-box; inline-size: calc(100vw - 2 * var(--sn-gap));
        block-size: calc(100vh - 2 * var(--sn-gap)); max-inline-size: none; max-block-size: none;
        padding: 12px; border: 1px solid var(--sn-line); border-radius: var(--sn-radius);
        background: var(--sn-card); color: var(--sn-ink); }
      .sn-image-dialog[open] { display: flex; flex-direction: column; gap: 12px; }
      .sn-image-dialog::backdrop { background: rgba(0, 0, 0, .65); }
      .sn-image-dialog .sn-row { flex: none; justify-content: flex-end; }
      .sn-image-stage { min-block-size: 0; flex: 1; display: flex; overflow: auto; }
      .sn-image-stage img { display: block; flex: none; margin: auto; max-inline-size: 100%; max-block-size: 100%; object-fit: contain; }
      .sn-image-stage[data-original="true"] img { max-inline-size: none; max-block-size: none; }

      /* 行内 Live Preview：标题按级别放大（编辑器内也要看得出层级） */
      .sn-cm .cm-line.sn-h1 { font-size: 19px; font-weight: 650; line-height: 1.5; }
      .sn-cm .cm-line.sn-h2 { font-size: 17px; font-weight: 650; line-height: 1.5; }
      .sn-cm .cm-line.sn-h3 { font-size: var(--sn-font); font-weight: 650; }
      .sn-cm .cm-line:is(.sn-h1,.sn-h2,.sn-h3,.sn-h4,.sn-h5,.sn-h6) { padding-bottom: .4em; }
      .sn-cm .cm-line:is(.sn-h1,.sn-h2,.sn-h3,.sn-h4,.sn-h5,.sn-h6) > span { text-decoration: none; }
      .sn-cm .cm-line:has(> br:only-child):not(.cm-activeLine) { line-height: 1; }
      .sn-cm .cm-line.sn-h4, .sn-cm .cm-line.sn-h5, .sn-cm .cm-line.sn-h6 { font-weight: 600; }
      .sn-cm .wiki-link { color: var(--sn-brand); text-decoration: none; border-bottom: 1px dashed currentColor; }
      /* 编辑器里的公式：行内跟随字号，独立成行居中并留上下间距 */
      .sn-cm .sn-cm-math-inline { display: inline-block; vertical-align: middle; max-inline-size: 100%;
        padding: .12em .1em; overflow-x: auto; overflow-y: hidden; box-sizing: border-box; }
      .sn-cm .sn-cm-math-inline > .katex { display: inline-block; }
      .sn-cm .sn-cm-math-block { display: block; text-align: center; max-inline-size: 100%; }
      .sn-cm .sn-cm-math-block .katex-display { margin: 0; }
      /* 编辑器里的渲染块：去掉重复的内边距，让它像正常正文一样铺开 */
      .sn-cm .cm-content .sn-cm-preview { display: block; padding: 0; margin: 0; cursor: text; min-height: 1.5em; }
      .sn-cm .cm-line:has(.sn-cm-preview) { padding: 0; }
      /* 用户敲的额外空行：渲染成一个占位间距块（高度由渲染器内联给出） */
      .sn-md .sn-blank-gap { margin: 0; width: 100%; }
      .sn-md h1, .sn-md h2, .sn-md h3, .sn-md h4 { margin: 1em 0 .4em; line-height: 1.35; }
      .sn-md ul, .sn-md ol { margin: 0 0 .6em; padding-left: 1.4em; }
      .sn-md li { margin: .15em 0; }
      .sn-md blockquote { margin: 0 0 .6em; padding-left: 10px; border-left: 2px solid var(--sn-line, var(--sn-line)); color: var(--sn-muted); }
      .sn-md hr { border: 0; border-top: 1px solid var(--sn-line, var(--sn-line)); margin: 1em 0; }
      .sn-md table { border-spacing: 0; margin: 0 0 .6em; font-size: 13.5px; line-height: 1.6;
        overflow-wrap: normal; word-break: normal; }
      .sn-md th, .sn-md td { padding: .4em .6em; vertical-align: top; text-align: start;
        border-bottom: 1px solid var(--sn-line); text-wrap: pretty; }
      .sn-md th { background: var(--sn-brand-soft); color: var(--sn-brand-ink); font-weight: 600; word-break: keep-all; }
      .sn-md td:first-child { font-weight: 500; word-break: keep-all; }
      .sn-md tr:last-child td { border-bottom: 0; }
      .sn-md tbody tr:nth-child(even) { background: color-mix(in srgb, var(--sn-brand) 4%, transparent); }
      .sn-cm-table { display: block; max-inline-size: 100%; overflow-x: auto; white-space: normal;
        box-sizing: border-box; border: 1px solid var(--sn-line); border-radius: 8px; }
      .sn-cm-table table { display: table; inline-size: 100%; margin: 0; overflow: visible; }
      .sn-cm .cm-activeLine:has(.sn-cm-table) { background: transparent; }
      /* wiki links read as links, not as raw [[brackets]] */
      .sn-md .wiki-link { color: var(--sn-accent, var(--sn-brand)); text-decoration: none; border-bottom: 1px dashed currentColor; cursor: help; }
      /* Obsidian callouts: a tinted block with a title line */
      .sn-md .callout { margin: 0 0 .7em; padding: 8px 10px; border-radius: 8px; border-left: 3px solid var(--sn-accent, var(--sn-brand)); background: color-mix(in srgb, var(--sn-accent, var(--sn-brand)) 8%, transparent); }
      .sn-md .callout[data-kind="warning"], .sn-md .callout[data-kind="caution"] { border-left-color: var(--sn-warn); background: rgba(180, 83, 9, .08); }
      .sn-md .callout[data-kind="danger"], .sn-md .callout[data-kind="error"] { border-left-color: var(--sn-danger); background: rgba(185, 28, 28, .08); }
      .sn-md .callout[data-kind="tip"], .sn-md .callout[data-kind="success"] { border-left-color: var(--sn-ok); background: rgba(21, 128, 61, .08); }
      .sn-md .callout-title { font-weight: 600; margin: 0 0 .3em; }
      .sn-md .callout-title:first-letter { text-transform: uppercase; }
      /* code: monospace, indentation preserved, horizontal scroll */
      .sn-md pre { margin: 0 0 .7em; padding: 8px 10px; border-radius: 8px; background: rgba(127, 127, 127, .12); overflow-x: auto; }
      .sn-md pre code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12.5px; white-space: pre; }
      .sn-md :not(pre) > code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: .92em; padding: 1px 4px; border-radius: 4px; background: rgba(127, 127, 127, .14); }
      /* a formula that failed to parse stays readable */
      .sn-md [data-error="latex"] { color: var(--sn-warn); font-family: ui-monospace, monospace; }
    `

    /* ══════════════════════════════════════════════════════════════════════
     * Markdown body — the ONE renderer
     * ══════════════════════════════════════════════════════════════════════ */

    /**
     * `web/render.js` is loaded once and shared, so the note detail and (later)
     * the teaching panels cannot drift into two renderers. It is a real module
     * served by `/study-notes/web/render.js`, not a copy inlined here.
     */

    /**
     * Cytoscape.js（vendored，`web/vendor/cytoscape/`，MIT）。
     *
     * 为什么用它：图谱的平移/缩放/区域包围/命中判定不要自己拿 SVG 手搓。
     * 2026-11-09 在 SVG 上连栽四轮（拖起来像一张图片、缩小露出外层背景、
     * 区域框切到卡片、灵敏度反复调不对）；用户的老程序
     * `feedback_mvp/app_assets/web/js/course-map/graph.js` 用的就是 Cytoscape。
     */
    let cytoscapeFlight = null
    function loadCytoscape() {
      if (cytoscapeFlight === null) {
        cytoscapeFlight = import(WEB_ASSET_BASE + 'vendor/cytoscape/cytoscape.bundle.mjs').catch((error) => {
          cytoscapeFlight = null
          throw error
        })
      }
      return cytoscapeFlight
    }

    /**
     * CodeMirror 6（vendored 单文件 ESM，`web/vendor/codemirror/`）。
     * 和 pdf.js 同样的取法：运行时 `import()` 本地文件，不联网、不引运行期依赖。
     * 加载失败就退回纯 textarea（只读兜底不升级成可写，见 C16 记录）。
     */
    let cmModuleFlight = null
    function loadCodeMirror() {
      if (cmModuleFlight === null) {
        cmModuleFlight = import(WEB_ASSET_BASE + 'vendor/codemirror/codemirror.bundle.mjs?v=d1ee0b93').catch((error) => {
          cmModuleFlight = null
          throw error
        })
      }
      return cmModuleFlight
    }
    let renderModuleFlight = null
    function loadRenderer() {
      if (renderModuleFlight === null) {
        renderModuleFlight = import(WEB_ASSET_BASE + 'render.js').catch((error) => {
          // A failed import must not leave the flight rejected forever; the next
          // render retries.
          renderModuleFlight = null
          throw error
        })
      }
      return renderModuleFlight
    }

    /** Shared by the Markdown reader and CodeMirror; no Host or note-data dependency. */
    function ImagePreview({ image, onClose, t }) {
      const dialogRef = React.useRef(null)
      const [original, setOriginal] = React.useState(false)
      React.useEffect(() => {
        const dialog = dialogRef.current
        dialog.showModal()
        return () => { if (dialog.open) dialog.close() }
      }, [])
      return h('dialog', {
        ref: dialogRef, className: 'sn-image-dialog', 'aria-label': t('viewImage'), onClose,
        onClick: (event) => { if (event.target === dialogRef.current) dialogRef.current.close() },
      },
      h('div', { className: 'sn-row' },
        h('button', { type: 'button', className: 'sn-btn', 'aria-pressed': original,
          onClick: () => setOriginal(!original) }, t(original ? 'fitImage' : 'originalImage')),
        h('button', { type: 'button', className: 'sn-btn', autoFocus: true,
          onClick: () => dialogRef.current.close() }, t('closeImage'))),
      h('div', { className: 'sn-image-stage', 'data-original': original },
        h('img', { src: image.src, alt: image.alt })))
    }

    function ImageSurface(props) {
      const { t } = useStudyText()
      const host = React.useRef(null)
      const [image, setImage] = React.useState(null)
      // HTML is generated by the existing Markdown renderer, not note-supplied HTML.
      React.useEffect(() => {
        for (const img of host.current.querySelectorAll('img')) {
          img.tabIndex = 0
          img.setAttribute('role', 'button')
          img.setAttribute('aria-haspopup', 'dialog')
          img.setAttribute('aria-label', img.alt || t('viewImage'))
          img.title = t('viewImage')
        }
      }, [props.dangerouslySetInnerHTML?.__html, t])
      const targetImage = (event) => {
        const img = event.target?.closest?.('img')
        return img && event.currentTarget.contains(img) && img.naturalWidth > 0 ? img : null
      }
      const open = (event) => {
        const img = targetImage(event)
        if (!img) return
        event.preventDefault()
        event.stopPropagation()
        img.focus({ preventScroll: true })
        setImage({ src: img.currentSrc || img.src, alt: img.alt })
      }
      return h(React.Fragment, null,
        h('div', { ...props, ref: host,
          // Intercept before CodeMirror puts the caret in the image's source paragraph.
          onMouseDownCapture: (event) => {
            if (event.button === 0 && targetImage(event)) { event.preventDefault(); event.stopPropagation() }
          },
          onClickCapture: open,
          onKeyDownCapture: (event) => { if (event.key === 'Enter' || event.key === ' ') open(event) },
        }),
        image ? h(ImagePreview, { image, t, onClose: () => setImage(null) }) : null)
    }

    /**
     * Render one note body as Markdown (callouts, wiki links, KaTeX, code).
     *
     * Until the module lands, or if it cannot be loaded, the raw text is shown —
     * a blank note would be worse than an unformatted one.
     */
    function MarkdownBody(props) {
      const markdown = typeof props.markdown === 'string' ? props.markdown : ''
      const [html, setHtml] = React.useState('')
      const [failed, setFailed] = React.useState(false)

      React.useEffect(() => {
        let alive = true
        if (markdown.trim() === '') {
          setHtml('')
          setFailed(false)
          return () => {
            alive = false
          }
        }
        loadRenderer()
          .then((module) => {
            if (!alive) return
            setHtml(module.renderMarkdown(markdown))
            setFailed(false)
          })
          .catch(() => {
            if (!alive) return
            setFailed(true)
          })
        return () => {
          alive = false
        }
      }, [markdown])

      if (html === '') {
        // 渲染模块失败时只能看原文：不给任何切换入口，只把原因说清。
        return h(
          'div',
          {
            className: 'sn-note-body sn-note-measure',
            'data-md': failed ? 'failed' : 'pending',
            style: { whiteSpace: 'pre-wrap', lineHeight: 1.8, fontSize: 13.5 },
          },
          markdown,
        )
      }
      // `![[…]]` 里的图片名只当文件名用：宿主 side 拼 material 路径，客户端把
      // 当前 note 的来源 material 交给它；没有来源就退化为「图丢了」一行字。
      const materialId = typeof props.materialId === 'string' ? props.materialId : ''
      // 统一成交互口径（用户 2026-11-08）：**单指点按＝进编辑**（默认，能改 [[…]] 文字），
      // **双指点按（触控板轻点＝contextmenu）＝跳转**。这就是苹果系统的「次要点击」肌肉记忆，
      // 不再靠 ⌥ 这种要记的修饰键。
      // 链接交互（2026-11-08 用户定）：**单击＝跳转**（可靠、不需要修饰键），
      // **双击＝进这一块的编辑**（改 [[…]] 文字）。双指点按在 Electron 里会弹系统
      // 「Copy」菜单，拦不住，所以不用它。
      const onClick = (event) => {
        const anchor = event.target?.closest?.('.wiki-link')
        if (!anchor) return
        const target = String(anchor.getAttribute('data-wiki') ?? '')
        // ⌘（Mac）/ Ctrl（其他）= 跳转；不按键 = 先给光标，把这块变源码并定位到 [[。
        // 单击链接 = 跳转（用户 2026-11-08 定：编辑不该抢在跳转前面）。
        // 要改链接文字：点块内**别的地方**进编辑，整块源码里就能改 [[…]]。
        event.preventDefault()
        event.stopPropagation()
        if (typeof props.onWiki === 'function') props.onWiki(target)
      }
      const onDoubleClick = (event) => {
        const anchor = event.target?.closest?.('.wiki-link')
        if (!anchor) return
        event.preventDefault()
        event.stopPropagation()
        const target = String(anchor.getAttribute('data-wiki') ?? '')
        if (typeof props.onEditRequest === 'function') props.onEditRequest(target)
      }
      const onError = (event) => {
        const img = event.target
        if (!img || img.getAttribute?.('data-embed-image') === null) return
        // 破图换成一行说明，不留空白。
        const name = img.getAttribute('data-embed-image') ?? ''
        const line = document.createElement('span')
        line.className = 'sn-muted'
        line.setAttribute('data-embed-missing', name)
        line.textContent = `图丢了：${name}`
        img.replaceWith(line)
      }
      if (materialId !== '') {
        // 图片地址在渲染后才补：这里从 outerHTML 里找 data-embed-image 逐个赋值。
        const withSrc = html.replace(/<img class="wiki-image" data-embed-image="([^"]*)"/g, (whole, name) => {
          const clean = String(name).replace(/^.*[\\/]/, '')
          if (clean === '' || clean.includes('..')) return whole
          // 真正的图片路由是 `/study-notes/assets/<资料id>/<文件名>`（assets.js 自己声明的
          // ASSET_PREFIX）。原来拼的 `/material/<id>/image/<name>` 根本不存在 → 404 →
          // 每张图都变成「图丢了」（2026-11-09 实测两条路由：assets 200 / material 404）。
          return `<img class="wiki-image" data-embed-image="${name}" src="/study-notes/assets/${encodeURIComponent(materialId)}/${encodeURIComponent(clean)}"`
        })
        return h(ImageSurface, {
          className: 'sn-note-body sn-md sn-note-measure',
          'data-md': 'ready',
          onClick,
          onErrorCapture: onError,
          // `renderMarkdown` is html:false — every tag here was produced by the
          // renderer from escaped text, never copied from the note.
          dangerouslySetInnerHTML: { __html: withSrc },
        })
      }
      return h(ImageSurface, {
        className: 'sn-note-body sn-md sn-note-measure',
        'data-md': 'ready',
        onClick,
        onDoubleClick,
        dangerouslySetInnerHTML: { __html: html },
      })
    }

    /* ══════════════════════════════════════════════════════════════════════
     * PDF 原版 — pdf.js on a canvas (t108)
     * ══════════════════════════════════════════════════════════════════════ */

    /** Vendor paths are the only source of the engine and its worker. */
    const PDFJS_MAIN = WEB_ASSET_BASE + 'vendor/pdfjs/pdf.min.mjs'
    const PDFJS_CMAPS = WEB_ASSET_BASE + 'vendor/pdfjs/cmaps/'
    const PDFJS_STANDARD_FONTS = WEB_ASSET_BASE + 'vendor/pdfjs/standard_fonts/'
    const PDFJS_WORKER = WEB_ASSET_BASE + 'vendor/pdfjs/pdf.worker.min.mjs'
    /** Placeholder scale while opening without measured page geometry. */
    const PDF_FIRST_SCALE = 1.2
    /**
     * 单页位图最大边。4096 is the cap because most GPUs (and the compositor)
     * get slow or refuse to upload a texture wider than that, and a 4×-zoomed
     * A4 page at dpr 2 already asks for ~5000px. Past the cap we keep the CSS
     * size honest and let the browser scale the bitmap instead of allocating a
     * texture the machine cannot draw.
     */
    const PDF_BITMAP_MAX_EDGE = 4096
    const PDF_MIN_SCALE = 0.4
    const PDF_MAX_SCALE = 4
    // PDF.js viewer's defaultZoomDelay: keep the existing bitmap during a
    // gesture, then rasterise once. web/app_options.js (Mozilla PDF.js).
    const PDF_ZOOM_DRAW_DELAY = 400
    const PDF_NEAR_PAGE_RADIUS = 2
    // Spend this budget on distant prefetch only after protecting visible and immediately adjacent pages.
    const PDF_BITMAP_CACHE_PIXELS = PDF_BITMAP_MAX_EDGE ** 2

    function pdfFitScale(viewportWidth, pageWidth) {
      const room = Math.max(240, viewportWidth - 24)
      return Math.min(PDF_MAX_SCALE, Math.max(PDF_MIN_SCALE, Number((room / pageWidth).toFixed(3))))
    }

    function pdfBitmapSize(width, height, dpr) {
      const rawWidth = width * dpr
      const rawHeight = height * dpr
      const ratio = Math.min(1, PDF_BITMAP_MAX_EDGE / Math.max(rawWidth, rawHeight))
      return {
        width: Math.max(1, Math.floor(rawWidth * ratio)),
        height: Math.max(1, Math.floor(rawHeight * ratio)),
        factor: dpr * ratio,
      }
    }

    function pdfAdjacentPages(first, last, direction, pages) {
      const neighbors = direction < 0 ? [first - 1, last + 1] : [last + 1, first - 1]
      return neighbors.filter(number => number > 0 && number <= pages)
    }

    function pdfRasterWindow({ pages, top, bottom, edges, direction, cachedPages = 0 }) {
      const height = bottom - top
      const firstAfter = edge => {
        let first = 1, last = pages + 1
        while (first < last) {
          const middle = Math.floor((first + last) / 2)
          if (edges(middle).bottom <= edge) first = middle + 1
          else last = middle
        }
        return first
      }
      const range = (start, end) => {
        const found = []
        for (let number = firstAfter(start); number <= pages && edges(number).top < end; number += 1) {
          found.push(number)
        }
        return found
      }
      const visible = range(top, bottom)
      const upcoming = direction < 0 ? range(top - height, top).reverse() : range(bottom, bottom + height)
      if (visible.length === 0) return { visible, ahead: [] }
      const first = visible[0], last = visible.at(-1)
      const nearby = pdfAdjacentPages(first, last, direction, pages)
      const following = upcoming.filter(number => number < first || number > last)
      const ahead = [...new Set([...nearby, ...following])]
      // Use spare bitmap capacity further in the primary scroll direction.
      const step = direction < 0 ? -1 : 1
      const edge = step < 0 ? first : last
      let number = (following.at(-1) ?? edge + step) + step
      while (visible.length + ahead.length < cachedPages && number >= 1 && number <= pages) {
        ahead.push(number)
        number += step
      }
      return { visible, ahead }
    }

    function createPdfRasterQueue(frame, idle, maxPixels = PDF_BITMAP_CACHE_PIXELS) {
      const jobs = new Map(), bitmaps = new Map()
      let visible = [], ahead = [], active = null, wake = null, pixels = 0

      function drop(number) {
        const bitmap = bitmaps.get(number)
        if (!bitmap) return
        bitmaps.delete(number)
        pixels -= bitmap.pixels
        bitmap.release()
      }

      function trim() {
        if (visible.length === 0) {
          for (const number of bitmaps.keys()) drop(number)
          return
        }
        const first = Math.min(...visible), last = Math.max(...visible)
        // A just-rendered neighbor can exceed the usual budget on its own
        // together with the current page. Keep the two local turns reusable.
        const protectedPages = new Set([...visible, first - 1, last + 1])
        const distance = number => Math.max(first - number, number - last, 0)
        const candidates = [...bitmaps.keys()].filter(number => !protectedPages.has(number))
        // Map iteration breaks equal-distance ties by age.
        candidates.sort((left, right) => distance(right) - distance(left))
        for (const number of candidates) {
          if (pixels <= maxPixels) break
          drop(number)
        }
      }

      function kick() {
        if (active || wake) return
        const foreground = visible.find(number => jobs.has(number))
        const number = foreground ?? ahead.find(number => jobs.has(number))
        if (number === undefined) return
        wake = (foreground === undefined ? idle : frame)(() => {
          wake = null
          const job = jobs.get(number)
          if (!job) {
            kick()
            return
          }
          jobs.delete(number)
          active = job
          const done = () => {
            if (active !== job) return
            active = null
            kick()
          }
          void job.run().then(done, done)
        })
      }

      return {
        setWindow(nextVisible, nextAhead) {
          visible = nextVisible
          ahead = nextAhead
          wake?.()
          wake = null
          trim()
          kick()
        },
        enqueue(number, run) {
          const job = { run }
          jobs.set(number, job)
          // All page effects in this commit are registered before the frame.
          wake?.()
          wake = null
          kick()
          return () => {
            if (jobs.get(number) === job) jobs.delete(number)
            if (active === job) {
              active = null
              kick()
            }
          }
        },
        remember(number, size, release) {
          pixels -= bitmaps.get(number)?.pixels ?? 0
          bitmaps.delete(number)
          bitmaps.set(number, { pixels: size, release })
          pixels += size
          trim()
        },
      }
    }

    function pdfImageDecoderOverride() {
      if (globalThis.location?.protocol !== 'dsh-app:' || typeof globalThis.ImageDecoder !== 'function') return undefined
      // PDF.js 4.10 disabled the Chromium decoder due to bugs since fixed (mozilla/pdf.js#20961).
      // Keep its defaults below the Chromium 152 runtime verified with DSH.
      return pdfChromiumVersion() >= 152 ? true : undefined
    }

    function pdfChromiumVersion() {
      return Number(/\bChrome\/(\d+)/.exec(globalThis.navigator?.userAgent ?? '')?.[1] ?? 0)
    }

    let pdfModuleFlight = null
    function loadPdfjs() {
      if (pdfModuleFlight === null) {
        pdfModuleFlight = import(PDFJS_MAIN)
          .then((module) => {
            module.GlobalWorkerOptions.workerSrc = PDFJS_WORKER
            return module
          })
          .catch((error) => {
            pdfModuleFlight = null
            throw error
          })
      }
      return pdfModuleFlight
    }

    function releasePdfImage(image) {
      if (!image) return
      image.remove()
      URL.revokeObjectURL(image.src)
    }

    async function pdfPageImage(canvas, isCurrent) {
      // Blink runs lossless WebP encoding off the main thread. PNG encoding
      // can wait seconds for idle time while a long chat window is restored.
      const blob = await new Promise(resolve => {
        if (pdfChromiumVersion() >= 152) canvas.toBlob(resolve, 'image/webp', 1)
        else canvas.toBlob(resolve, 'image/png')
      })
      canvas.width = canvas.height = 0
      if (!isCurrent()) return null
      if (blob === null) throw new Error('PDF page image encoding failed')
      const image = document.createElement('img')
      image.alt = ''
      image.draggable = false
      image.src = URL.createObjectURL(blob)
      try {
        await image.decode()
      } catch (error) {
        releasePdfImage(image)
        throw error
      }
      return image
    }

    /** The frame keeps its dimensions while a new page image is prepared. */
    function PdfPage(props) {
      const bitmapHostRef = React.useRef(null)
      const lastPaint = React.useRef(null)
      const textRef = React.useRef(null)
      const excerptRef = React.useRef(null)
      const searchMarkRef = React.useRef(null)
      const [textLayerVersion, setTextLayerVersion] = React.useState(0)
      const [failed, setFailed] = React.useState('')
      const [evicted, setEvicted] = React.useState(false)
      const renderEnabled = props.enabled && (!evicted || props.foreground)
      React.useEffect(() => {
        const host = bitmapHostRef.current
        if (host === null) return undefined
        if (!props.retain) {
          releasePdfImage(host.firstElementChild)
          lastPaint.current = null
          return undefined
        }
        if (!renderEnabled || props.doc === null) return undefined
        const painted = lastPaint.current
        if (host.firstElementChild && painted?.doc === props.doc && painted.scale === props.scale && painted.dpr === props.dpr) {
          return undefined
        }
        let alive = true
        /** 上一次还没画完的 renderTask；pdf.js 不许同一块 canvas 并发渲染，
            不取消它就会抛 "Cannot use the same canvas during multiple render() operations"
            —— 下滑时滚动/缩放/换屏都会触发重渲染，最容易撞（2026-11-08 实测「第 N 页渲染失败」）。 */
        let renderTask = null
        const paint = async () => props.doc.getPage(props.number)
          .then((view) => {
            if (!alive) return null
            const viewport = view.getViewport({ scale: props.scale })
            // Retina：位图 = CSS 尺寸 × dpr，4096 封顶（见 PdfViewer 顶部注释）。
            const dpr = props.dpr
            const { width, height, factor } = pdfBitmapSize(viewport.width, viewport.height, dpr)
            const buffer = document.createElement('canvas')
            buffer.width = width
            buffer.height = height
            const context = buffer.getContext('2d')
            renderTask = view.render({ canvasContext: context, viewport, transform: [factor, 0, 0, factor, 0, 0] })
            return renderTask.promise.then(async () => {
              if (!alive) return
              // A static page participates in ordinary image painting. A live
              // canvas texture can remain empty across a window surface resize.
              const image = await pdfPageImage(buffer, () => alive)
              if (!image) return
              if (!alive) {
                releasePdfImage(image)
                return
              }
              const previous = host.firstElementChild
              image.setAttribute('data-pdf-bitmap', String(props.number))
              image.style.display = 'block'
              image.style.width = image.style.height = '100%'
              host.style.width = `${viewport.width / props.scale}px`
              host.style.height = `${viewport.height / props.scale}px`
              host.replaceChildren(image)
              releasePdfImage(previous)
              lastPaint.current = { doc: props.doc, scale: props.scale, dpr }
              setEvicted(false)
              props.rasterQueue.remember(props.number, width * height, () => {
                if (host.firstElementChild !== image) return
                releasePdfImage(image)
                lastPaint.current = null
                setEvicted(true)
              })
            })
          })
          .catch((error) => {
            // 被我们主动取消的那次不是失败，不显示红字。
            const cancelled = error?.name === 'RenderingCancelledException' || renderTask?.cancelled === true
            if (alive && !cancelled) setFailed(String(error?.message ?? error))
          })
        const stopQueued = props.rasterQueue.enqueue(props.number, paint)
        return () => {
          alive = false
          stopQueued()
          if (renderTask !== null && renderTask.cancelled !== true) {
            try {
              renderTask.cancel()
            } catch {
              /* 已经结束的 task 取消会抛，忽略 */
            }
          }
        }
      }, [props.doc, props.number, props.scale, props.dpr, renderEnabled, props.retain, props.rasterQueue])
      React.useEffect(() => {
        const host = bitmapHostRef.current
        if (host === null) return undefined
        return () => releasePdfImage(host.firstElementChild)
      }, [])
      // The page image stays readable even if text extraction fails.
      React.useEffect(() => {
        if (!props.enabled) setEvicted(false)
      }, [props.enabled])
      React.useEffect(() => {
        const host = textRef.current
        if (!props.selectable || props.doc === null || host === null || failed !== '') return undefined
        // PDF.js alternates between appending each text run and measuring the
        // next on a document canvas. Attach the complete layer once so those
        // measurements cannot repeatedly flush styles for the live chat.
        const container = document.createElement('div')
        container.className = 'sn-pdf-text'
        container.dataset.pdfTextLayer = String(props.number)
        let alive = true
        let layer = null
        let finished = false
        Promise.all([loadPdfjs(), props.doc.getPage(props.number)])
          .then(([module, view]) => {
            if (!alive) return
            const viewport = view.getViewport({ scale: 1 })
            container.style.setProperty('--scale-factor', viewport.scale)
            layer = new module.TextLayer({
              textContentSource: view.streamTextContent({ includeMarkedContent: true, disableNormalization: true }),
              container,
              viewport,
            })
            return layer.render()
          })
          .then(() => {
            if (!alive) return
            const boundary = document.createElement('div')
            boundary.dataset.pdfSelectionBoundary = ''
            boundary.hidden = true
            boundary.setAttribute('aria-hidden', 'true')
            container.append(boundary)
            container.dataset.pdfTextReady = 'true'
            host.replaceChildren(container)
            setTextLayerVersion((version) => version + 1)
          })
          .catch(() => { /* The bitmap remains readable if text extraction fails. */ })
          .finally(() => { finished = true })
        return () => {
          alive = false
          if (!finished) layer?.cancel()
          host.replaceChildren()
        }
      }, [props.doc, props.number, props.selectable, failed])
      React.useEffect(() => {
        const layer = textRef.current?.firstElementChild
        const overlay = excerptRef.current
        if (!props.excerpt || !props.visible || !layer?.dataset.pdfTextReady || !overlay) return undefined
        let alive = true
        import(WEB_ASSET_BASE + 'pdf-excerpt.js')
          .then(({ paintPdfExcerpt }) => {
            if (!alive) return
            const mark = paintPdfExcerpt(layer, overlay, props.excerpt.text)
            if (mark !== null) props.onExcerptLocated(mark)
          })
          .catch(() => { if (alive) overlay.replaceChildren() })
        return () => {
          alive = false
          overlay.replaceChildren()
        }
      }, [props.excerpt, props.visible, props.selectable, props.onExcerptLocated, textLayerVersion])
      React.useEffect(() => {
        const overlay = searchMarkRef.current, layer = textRef.current?.firstElementChild
        if (!props.search || !props.visible || !layer?.dataset.pdfTextReady || !overlay) return undefined
        let alive = true
        import(WEB_ASSET_BASE + 'search-highlight.js').then(({ paintSearchHit }) => {
          if (!alive) return
          const mark = paintSearchHit(layer, overlay, props.search)
          props.onSearchLocated?.(mark !== null)
          if (mark) props.onExcerptLocated(mark)
        }).catch(() => { if (alive) props.onSearchLocated?.(false) })
        return () => { alive = false; overlay.replaceChildren() }
      }, [props.search, props.visible, props.selectable, props.onSearchLocated, props.onExcerptLocated, textLayerVersion])
      return h(
        'div',
        { 'data-pdf-page-frame': String(props.number), style: { margin: '0 auto 10px', width: 'fit-content', position: 'relative' } },
        h('div', { ref: bitmapHostRef,
          style: { width: props.pageSize.width, height: props.pageSize.height } }),
        failed !== '' ? h('div', { 'data-pdf-page-error': String(props.number),
          style: { position: 'absolute', top: 0, left: 0, padding: 12 } },
        `第 ${props.number} 页渲染失败：${failed}`) : null,
        props.search ? h('div', { ref: searchMarkRef, className: 'sn-search-highlight', 'aria-hidden': true }) : null,
        props.excerpt ? h('div', { ref: excerptRef, className: 'sn-pdf-excerpt', 'aria-hidden': true }) : null,
        props.selectable ? h('div', { ref: textRef }) : null,
      )
    }

    function pdfPageSelection(wrap, selection) {
      if (!wrap || !selection || selection.rangeCount !== 1 || selection.isCollapsed) return null
      const range = selection.getRangeAt(0)
      const textLayer = (node) => (node.nodeType === 1 ? node : node.parentElement)?.closest('[data-pdf-text-layer]')
      const first = textLayer(range.startContainer)
      const last = textLayer(range.endContainer)
      if (!wrap.contains(first) && !wrap.contains(last)) return null
      if (first !== last) return { crossPage: true }
      const text = selection.toString().trim()
      return text === '' ? null : { text, page: Number(first.dataset.pdfTextLayer) }
    }

    function placePdfSelectionBar(wrap, bar, selection, pointer) {
      bar.hidden = true
      const viewport = wrap.getBoundingClientRect()
      // Same eight-pixel clearance as the HTML reader's floating selection bar.
      const left = Math.max(0, viewport.left) + 8
      const right = Math.min(window.innerWidth, viewport.right) - 8
      const top = Math.max(0, viewport.top) + 8
      const bottom = Math.min(window.innerHeight, viewport.bottom) - 8
      const range = selection.getRangeAt(0)
      const backwards = selection.focusNode === range.startContainer && selection.focusOffset === range.startOffset
      const rects = Array.from(range.getClientRects())
      const endpoint = backwards ? rects[0] : rects.at(-1)
      if (!endpoint || endpoint.bottom < top || endpoint.top > bottom || endpoint.right < left || endpoint.left > right) return
      bar.hidden = false
      const width = bar.offsetWidth, height = bar.offsetHeight
      if (right - left < width || bottom - top < height) { bar.hidden = true; return }
      const x = Number.isFinite(pointer?.clientX) ? pointer.clientX : endpoint.left
      const y = Number.isFinite(pointer?.clientY) ? pointer.clientY : endpoint.top
      const below = Number.isFinite(pointer?.clientY) ? pointer.clientY : endpoint.bottom
      const origin = bar.offsetParent.getBoundingClientRect()
      bar.style.left = `${Math.round(Math.max(left, Math.min(x, right - width)) - origin.left)}px`
      const preferred = y - height - 8 >= top ? y - height - 8 : below + 8
      bar.style.top = `${Math.round(Math.max(top, Math.min(preferred, bottom - height)) - origin.top)}px`
    }

    function PdfViewer(props) {
      const { t } = useStudyText()
      const url = typeof props.url === 'string' ? props.url : ''
      const startPage = Number.isFinite(Number(props.page)) && Number(props.page) > 0 ? Number(props.page) : 1
      const wrapRef = React.useRef(null)
      const pageRefs = React.useRef(new Map())
      const [pdfDoc, setPdfDoc] = React.useState(null)
      const [page, setPage] = React.useState(startPage)
      const [pageDraft, setPageDraft] = React.useState(null)
      React.useEffect(() => {
        if (props.visible !== false) props.onPosition?.(page)
      }, [page, props.visible, props.onPosition])
      const [pages, setPages] = React.useState(0)
      const [scale, setScale] = React.useState(PDF_FIRST_SCALE)
      const [pdfRasterScale, setPdfRasterScale] = React.useState(PDF_FIRST_SCALE)
      React.useEffect(() => {
        if (scale === pdfRasterScale) return undefined
        const timer = window.setTimeout(() => setPdfRasterScale(scale), PDF_ZOOM_DRAW_DELAY)
        return () => window.clearTimeout(timer)
      }, [scale, pdfRasterScale])
      const [fitOnOpen, setFitOnOpen] = React.useState(true)
      const [error, setError] = React.useState('')
      const [pdfRetry, setPdfRetry] = React.useState(0)
      const retryPage = React.useRef(null)
      const [busy, setBusy] = React.useState(true)
      const firstPage = React.useRef(startPage)
      // A4 in PDF points is only a fallback if page geometry cannot be read.
      const [pageSize, setPageSize] = React.useState({ width: 595, height: 842 })
      const [rasterWindow, setRasterWindow] = React.useState(null)
      const scrollDirection = React.useRef({ top: 0, direction: 1 })
      const [rasterQueue] = React.useState(() => {
        const frame = callback => {
          const id = window.requestAnimationFrame(callback)
          return () => window.cancelAnimationFrame(id)
        }
        const idle = callback => {
          if (typeof window.requestIdleCallback !== 'function') return frame(callback)
          const id = window.requestIdleCallback(callback)
          return () => window.cancelIdleCallback(id)
        }
        return createPdfRasterQueue(frame, idle)
      })
      /** 滚动（默认）还是翻页；切换时保持当前页。 */
      const [mode, setMode] = React.useState('scroll')
      const [dprTick, setDprTick] = React.useState(0)
      const dpr = Math.min(Math.max(window.devicePixelRatio || 1, 1), 3)
      const pdfSelectionBar = React.useRef(null)
      const navigatedScrollTop = React.useRef(null)
      const pageNavigation = React.useRef(null)
      const centeredNavigation = React.useRef(null)
      const scrollToPdfTarget = React.useCallback((element, center = false) => {
        const wrap = wrapRef.current
        if (wrap === null) return
        const viewport = wrap.getBoundingClientRect()
        const target = element.getBoundingClientRect()
        const centerOffset = center ? (wrap.clientHeight - target.height) / 2 : 0
        wrap.scrollTop += target.top - viewport.top - wrap.clientTop - centerOffset
        navigatedScrollTop.current = wrap.scrollTop
        if (center) {
          if (target.left < viewport.left) wrap.scrollLeft += target.left - viewport.left
          else if (target.right > viewport.right) wrap.scrollLeft += target.right - viewport.right
        }
      }, [])
      const pdfModePosition = React.useRef(null)
      const togglePdfMode = () => {
        const wrap = wrapRef.current
        const element = pageRefs.current.get(page)
        if (wrap && element) {
          pdfModePosition.current = { page, left: wrap.scrollLeft,
            offset: Math.max(0, wrap.getBoundingClientRect().top + wrap.clientTop - element.getBoundingClientRect().top) }
        }
        setMode(current => current === 'scroll' ? 'paged' : 'scroll')
      }
      React.useLayoutEffect(() => {
        const position = pdfModePosition.current
        const wrap = wrapRef.current
        const element = position && pageRefs.current.get(position.page)
        if (!position || !wrap || !element) return
        // Stable page slots keep their measured canvas sizes. Restore before
        // paint, after hidden pages have entered/left the scroll layout.
        scrollToPdfTarget(element)
        wrap.scrollTop += position.offset
        wrap.scrollLeft = position.left
        navigatedScrollTop.current = wrap.scrollTop
        pdfModePosition.current = null
      }, [mode, scrollToPdfTarget])
      const onExcerptLocated = React.useCallback((mark) => {
        if (centeredNavigation.current === props.navigationId) return
        centeredNavigation.current = props.navigationId
        setPage(startPage)
        scrollToPdfTarget(mark, true)
      }, [props.navigationId, scrollToPdfTarget, startPage])
      React.useEffect(() => {
        const bar = pdfSelectionBar.current
        if (!bar || props.visible === false) return undefined
        const events = new AbortController()
        const options = { signal: events.signal }
        let dragging = false
        let boundary = null
        const resetBoundary = () => {
          if (boundary !== null) boundary.hidden = true
          boundary = null
        }
        const endDrag = () => {
          dragging = false
          resetBoundary()
        }
        const hideBar = () => { bar.hidden = true }
        const syncSelection = (pointer) => {
          const selection = window.getSelection()
          const wrap = wrapRef.current
          const selected = pdfPageSelection(wrap, selection)
          hideBar()
          if (selected !== null && !dragging) {
            bar.querySelector('button').hidden = Boolean(selected.crossPage)
            bar.querySelector('[role="status"]').hidden = !selected.crossPage
            placePdfSelectionBar(wrap, bar, selection, pointer)
          }
          if (!dragging) return
          // Like PDF.js's TextLayerBuilder, keep the blank hit area next to
          // the moving endpoint so a gutter doesn't jump to another column.
          const span = selection?.focusNode?.nodeType === 3 ? selection.focusNode.parentElement : null
          const layer = span?.closest('[data-pdf-text-layer]')
          if (!wrap?.contains(layer) || span.tagName !== 'SPAN') return
          const next = layer.querySelector('[data-pdf-selection-boundary]')
          if (!next) return
          if (boundary !== next) resetBoundary()
          boundary = next
          const range = selection.getRangeAt(0)
          const backwards = selection.focusNode === range.startContainer && selection.focusOffset === range.startOffset
          const after = backwards ? span : span.nextSibling
          if (after !== boundary) span.parentNode.insertBefore(boundary, after)
          boundary.hidden = false
        }
        document.addEventListener('pointerdown', (event) => {
          if (bar.contains(event.target)) return
          hideBar()
          endDrag()
          dragging = event.button === 0 && event.pointerType === 'mouse' &&
            wrapRef.current?.contains(event.target) && Boolean(event.target.closest?.('[data-pdf-text-layer] span'))
        }, options)
        document.addEventListener('pointerup', (event) => {
          const wasDragging = dragging
          endDrag()
          if (wasDragging) syncSelection(event)
        }, options)
        document.addEventListener('pointercancel', () => { endDrag(); hideBar() }, options)
        document.addEventListener('selectionchange', syncSelection, options)
        document.addEventListener('keydown', (event) => {
          if (event.key === 'Escape' && !bar.hidden) { window.getSelection()?.removeAllRanges(); hideBar() }
        }, options)
        // Geometry becomes stale during scroll/pinch, resize or tab switching.
        // Dismiss without per-wheel React state updates or page layout work.
        window.addEventListener('scroll', hideBar, { ...options, capture: true, passive: true })
        wrapRef.current?.addEventListener('wheel', hideBar, { ...options, passive: true })
        window.addEventListener('resize', hideBar, options)
        window.addEventListener('blur', () => { endDrag(); hideBar() }, options)
        return () => {
          hideBar()
          endDrag()
          events.abort()
        }
      }, [props.visible, url, mode, error])
      const addSelection = () => {
        const selection = window.getSelection()
        const selected = pdfPageSelection(wrapRef.current, selection)
        if (selected === null || selected.crossPage) return
        props.onSelect(selected)
        pdfSelectionBar.current.hidden = true
        selection.removeAllRanges()
      }

      // 1) 引擎 + 文档
      React.useEffect(() => {
        if (url === '') return undefined
        let alive = true
        let loadingTask
        const source = new AbortController()
        const stop = () => {
          alive = false
          source.abort()
          const task = loadingTask
          loadingTask = null
          void task?.destroy().catch(() => {})
        }
        const reportFailure = failure => {
          if (!alive) return
          stop()
          setPdfDoc(null)
          setError(String(failure?.message ?? failure))
          setBusy(false)
        }
        setError('')
        setBusy(true)
        setPdfDoc(null)
        setPages(0)
        loadPdfjs()
          .then(async (module) => {
            if (!alive) return
            let input = { url }
            if (pdfRetry === 0 && globalThis.location?.protocol === 'dsh-app:') {
              const { loadPdfSource } = await import(WEB_ASSET_BASE + 'pdf-source.js')
              if (!alive) return
              input = await loadPdfSource(module, url, { signal: source.signal, onRangeError: reportFailure })
              if (!alive) return
            }
            loadingTask = module.getDocument({
              ...input,
              isImageDecoderSupported: pdfImageDecoderOverride(),
              // 中文 PDF 必须给 cMap/标准字体，否则字形映射缺失 → 乱码（2026-11-08 实测）
              cMapUrl: PDFJS_CMAPS,
              cMapPacked: true,
              standardFontDataUrl: PDFJS_STANDARD_FONTS,
            })
            const loaded = await loadingTask.promise
            if (!alive) return
            // Reserve full-sized slots before any raster work. A mixed-size
            // document refines each slot once its page geometry is known.
            const samplePage = Math.min(retryPage.current ?? firstPage.current, loaded.numPages)
            const sample = await loaded.getPage(samplePage).catch(() => null)
            if (!alive) return
            if (sample) {
              const { width, height } = sample.getViewport({ scale: 1 })
              setPageSize({ width, height })
            }
            setPdfDoc(loaded)
            setPages(Number(loaded.numPages) || 0)
            setBusy(false)
          })
          .catch(reportFailure)
        return stop
      }, [url, pdfRetry])

      // 换屏（dpr 变）→ 位图重画，不残留在旧分辨率上。
      React.useEffect(() => {
        if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined
        const query = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`)
        const onChange = () => setDprTick((tick) => tick + 1)
        if (typeof query.addEventListener === 'function') query.addEventListener('change', onChange)
        else if (typeof query.addListener === 'function') query.addListener(onChange)
        return () => {
          if (typeof query.removeEventListener === 'function') query.removeEventListener('change', onChange)
          else if (typeof query.removeListener === 'function') query.removeListener(onChange)
        }
      }, [dprTick])

      // Fit once on first display, before positioning and drawing any page.
      const fitInitialPdf = React.useCallback(() => {
        const width = wrapRef.current?.clientWidth
        if (!fitOnOpen || !pdfDoc || props.visible === false || !width) return
        const fitted = pdfFitScale(width, pageSize.width)
        setScale(fitted)
        setPdfRasterScale(fitted)
        setFitOnOpen(false)
      }, [fitOnOpen, pdfDoc, props.visible, pageSize.width])
      React.useLayoutEffect(fitInitialPdf, [fitInitialPdf])

      const readRasterWindow = React.useCallback(() => {
        const wrap = wrapRef.current
        if (fitOnOpen || mode !== 'scroll' || !pages || pageRefs.current.size !== pages || !wrap?.clientHeight || props.visible === false) return
        const top = wrap.getBoundingClientRect().top + wrap.clientTop
        const bitmap = pdfBitmapSize(pageSize.width * pdfRasterScale, pageSize.height * pdfRasterScale, dpr)
        const windowPages = pdfRasterWindow({ pages, top, bottom: top + wrap.clientHeight,
          edges: number => pageRefs.current.get(number).getBoundingClientRect(),
          direction: scrollDirection.current.direction,
          cachedPages: Math.floor(PDF_BITMAP_CACHE_PIXELS / (bitmap.width * bitmap.height)) })
        setRasterWindow(previous => previous?.visible.join() === windowPages.visible.join() &&
          previous.ahead.join() === windowPages.ahead.join() ? previous : windowPages)
      }, [fitOnOpen, pages, mode, props.visible, pageSize, pdfRasterScale, dpr])

      // 滚动 → 页码：找第一个“底边还在视口下方”的页。
      const syncPageFromScroll = () => {
        if (mode !== 'scroll') return
        const wrap = wrapRef.current
        if (wrap === null) return
        const top = wrap.scrollTop
        const tracking = scrollDirection.current
        if (top !== navigatedScrollTop.current && top !== tracking.top) tracking.direction = top < tracking.top ? -1 : 1
        tracking.top = top
        readRasterWindow()
        // Centering a quote near the top may expose the preceding page.
        // The explicit navigation owns the page indicator until manual scroll.
        if (top === navigatedScrollTop.current) return
        navigatedScrollTop.current = null
        const edge = wrap.getBoundingClientRect().top + wrap.clientTop + 24
        let best = 1, last = pages
        while (best < last) {
          const middle = Math.ceil((best + last) / 2)
          if (pageRefs.current.get(middle)?.getBoundingClientRect().top <= edge) best = middle
          else last = middle - 1
        }
        setPage((current) => (current === best ? current : best))
      }

      // Page slots reserve space before drawing. Move to the target first so
      // visible pages at the old scroll position never outrank the destination.
      React.useLayoutEffect(() => {
        if (fitOnOpen || pdfDoc === null || pages === 0 || !props.visible || pageNavigation.current === props.navigationId) return undefined
        const wanted = Math.min(retryPage.current ?? startPage, pages)
        const element = pageRefs.current.get(wanted)
        if (!element) return
        if (wanted !== page) scrollDirection.current.direction = wanted < page ? -1 : 1
        setPage(wanted)
        if (mode === 'scroll') scrollToPdfTarget(element)
        pageNavigation.current = props.navigationId
        retryPage.current = null
      }, [fitOnOpen, pdfDoc, pages, page, mode, startPage, props.navigationId, props.visible, scrollToPdfTarget])

      const goToPage = (next) => {
        const target = Math.min(pages > 0 ? pages : next, Math.max(1, next))
        if (target !== page) scrollDirection.current.direction = target < page ? -1 : 1
        setPage(target)
        if (mode === 'scroll') {
          const element = pageRefs.current.get(target)
          if (element) scrollToPdfTarget(element)
        }
      }
      const commitPdfPage = () => {
        setPageDraft(null)
        if (pageDraft === null || !/^\d+$/.test(pageDraft)) return
        const next = Number(pageDraft)
        if (Number.isSafeInteger(next) && next > 0) goToPage(next)
      }

      const pdfZoomAnchor = React.useRef(null)
      const pdfPinch = React.useRef(null)
      const [pdfZooming, setPdfZooming] = React.useState(false)
      const stopPdfPinch = () => {
        const gesture = pdfPinch.current
        if (!gesture) return
        window.cancelAnimationFrame(gesture.frame)
        window.clearTimeout(gesture.timer)
        pdfPinch.current = null
      }
      const capturePdfZoomAnchor = (pointer) => {
        const wrap = wrapRef.current
        if (wrap) {
          const viewport = wrap.getBoundingClientRect()
          const x = pointer?.clientX ?? viewport.left + wrap.clientLeft + wrap.clientWidth / 2
          const y = pointer?.clientY ?? viewport.top + wrap.clientTop + wrap.clientHeight / 2
          let number = page
          for (const [candidate, slot] of pageRefs.current) {
            if (!slot || slot.hidden) continue
            const rect = slot.querySelector('[data-pdf-page-frame]')?.getBoundingClientRect()
            if (rect && y >= rect.top && y <= rect.top + rect.height) { number = candidate; break }
          }
          const rect = pageRefs.current.get(number)?.querySelector('[data-pdf-page-frame]')?.getBoundingClientRect()
          if (rect?.width && rect.height) pdfZoomAnchor.current = { number,
            x: (x - rect.left) / rect.width, y: (y - rect.top) / rect.height,
            viewportX: x - viewport.left, viewportY: y - viewport.top }
        }
      }
      const changePdfScale = (value, pointer) => {
        const next = Math.min(PDF_MAX_SCALE, Math.max(PDF_MIN_SCALE, Number(value.toFixed(4))))
        capturePdfZoomAnchor(pointer)
        stopPdfPinch()
        setPdfZooming(false)
        setScale(next)
      }
      React.useLayoutEffect(() => {
        if (pdfZooming) return
        const anchor = pdfZoomAnchor.current
        const wrap = wrapRef.current
        const paper = wrap?.querySelector('.sn-pdf-pages')
        if (paper) {
          paper.style.transform = ''
          paper.style.transformOrigin = ''
          paper.style.willChange = ''
        }
        const label = wrap?.parentElement.querySelector('[data-pdf-zoom-label]')
        if (label) label.textContent = `${Math.round(scale * 100)}%`
        // Hidden material tabs have zero geometry; restore their anchor when shown.
        if (props.visible === false) return
        const frame = anchor && pageRefs.current.get(anchor.number)?.querySelector('[data-pdf-page-frame]')
        if (!anchor || !wrap || !frame) return
        const rect = frame.getBoundingClientRect(), viewport = wrap.getBoundingClientRect()
        wrap.scrollLeft += rect.left + anchor.x * rect.width - viewport.left - anchor.viewportX
        wrap.scrollTop += rect.top + anchor.y * rect.height - viewport.top - anchor.viewportY
        navigatedScrollTop.current = wrap.scrollTop
        pdfZoomAnchor.current = null
      }, [scale, pdfZooming, props.visible])
      const finishPdfPinch = () => {
        const gesture = pdfPinch.current
        if (!gesture) return
        const next = gesture.scale
        stopPdfPinch()
        // Commit layout and resolution together; useLayoutEffect removes the
        // preview and restores the captured page point before the next paint.
        setScale(next)
        setPdfRasterScale(next)
        setPdfZooming(false)
      }
      const onWheel = (event) => {
        if (event.ctrlKey !== true) return
        event.preventDefault()
        let gesture = pdfPinch.current
        if (!gesture) {
          const paper = wrapRef.current?.querySelector('.sn-pdf-pages')
          if (!paper) return
          capturePdfZoomAnchor(event)
          const rect = paper.getBoundingClientRect()
          paper.style.transformOrigin = `${(event.clientX - rect.left) / scale}px ${(event.clientY - rect.top) / scale}px`
          paper.style.willChange = 'transform'
          gesture = { paper, base: scale, scale, frame: null, timer: null }
          pdfPinch.current = gesture
          setPdfZooming(true)
        }
        // A ref accumulates ALL wheel deltas, including events arriving before
        // React commits. The old closure repeatedly used the same stale scale.
        gesture.scale = Math.min(PDF_MAX_SCALE, Math.max(PDF_MIN_SCALE,
          gesture.scale * Math.exp(-event.deltaY * 0.01)))
        if (gesture.frame === null) gesture.frame = window.requestAnimationFrame(() => {
          gesture.frame = null
          gesture.paper.style.transform = `scale(${gesture.scale / gesture.base})`
          const label = wrapRef.current?.parentElement.querySelector('[data-pdf-zoom-label]')
          if (label) label.textContent = `${Math.round(gesture.scale * 100)}%`
        })
        window.clearTimeout(gesture.timer)
        gesture.timer = window.setTimeout(finishPdfPinch, PDF_ZOOM_DRAW_DELAY)
      }
      React.useEffect(() => () => stopPdfPinch(), [])
      React.useEffect(() => {
        if (props.visible === false) finishPdfPinch()
      }, [props.visible])
      React.useEffect(() => {
        const wrap = wrapRef.current
        if (!wrap) return undefined
        wrap.addEventListener('wheel', onWheel, { passive: false })
        return () => wrap.removeEventListener('wheel', onWheel)
      }, [onWheel, error])

      const fitWidth = () => {
        const wrap = wrapRef.current
        if (wrap === null || pdfDoc === null) return
        pdfDoc.getPage(1).then((view) => {
          const base = view.getViewport({ scale: 1 })
          changePdfScale(pdfFitScale(wrap.clientWidth, base.width))
        })
      }

      React.useLayoutEffect(() => { readRasterWindow() }, [readRasterWindow, page, scale])
      React.useEffect(() => {
        const wrap = wrapRef.current
        if (typeof ResizeObserver !== 'function' || !wrap || !pdfDoc || props.visible === false) return undefined
        const observer = new ResizeObserver(fitOnOpen ? fitInitialPdf : readRasterWindow)
        observer.observe(wrap)
        const paper = wrap.querySelector('.sn-pdf-pages')
        if (paper) observer.observe(paper)
        return () => observer.disconnect()
      }, [pdfDoc, props.visible, fitOnOpen, fitInitialPdf, readRasterWindow])
      const visiblePages = props.visible === false ? [] : mode === 'scroll' && rasterWindow?.visible.length ? rasterWindow.visible : [page]
      const foreground = visiblePages.includes(page) && visiblePages[0] !== page
        ? [page, ...visiblePages.filter(number => number !== page)]
        : visiblePages
      const aheadPages = props.visible === false ? [] : mode === 'paged'
        ? pdfAdjacentPages(page, page, scrollDirection.current.direction, pages)
        : rasterWindow?.ahead ?? []
      const rasterSettled = scale === pdfRasterScale && !pdfZooming && !fitOnOpen
      React.useLayoutEffect(() => {
        rasterQueue.setWindow(foreground, aheadPages)
      }, [rasterQueue, foreground.join(), aheadPages.join()])
      React.useLayoutEffect(() => () => rasterQueue.setWindow([], []), [rasterQueue])

      if (error !== '') {
        return h(
          'div',
          { className: 'sn-pdf-fail', 'data-pdf-error': 'true', style: { padding: 12, display: 'grid', gap: 8, font: 'inherit' } },
          h('div', null, `原版打不开：${error}`),
          h(
            'button',
            {
              type: 'button',
              className: 'sn-mini',
              'data-pdf-retry': 'true',
              onClick: () => {
                retryPage.current = page
                pageNavigation.current = null
                setPdfRetry(value => value + 1)
              },
              style: { ...miniBtn, justifySelf: 'start' },
            },
            t('retry'),
          ),
        )
      }

      const numbers = []
      for (let n = 1; n <= pages; n += 1) numbers.push(n)

      return h(
        'div',
        { className: 'sn-pdf', onPointerDown: finishPdfPinch, style: { position: 'relative', display: 'flex', flexDirection: 'column', minHeight: 0, height: '100%' } },
        h('div', { className: 'sn-pdf-ctl' },
          h('div', { className: 'sn-page-nav' },
            h('button', { type: 'button', 'data-pdf-mode': mode, onClick: togglePdfMode,
              title: t(mode === 'scroll' ? 'readerToSingle' : 'readerToContinuous'), 'aria-pressed': mode === 'paged' },
              readerIcon(mode === 'scroll' ? 'M5 2h14v3H5zM5 9h14v6H5zM5 19h14v3H5z' : 'M5 3h14v18H5z'),
              t(mode === 'scroll' ? 'readerContinuous' : 'readerSingle')),
            mode === 'paged' ? h('button', { type: 'button', 'data-pdf-prev': 'true',
              title: t('readerPrev'), 'aria-label': t('readerPrev'), disabled: page <= 1,
              onClick: () => goToPage(page - 1) }, readerIcon('M15 5l-7 7 7 7')) : null,
            h('span', { className: 'sn-page-number' },
              h('input', {
                type: 'number',
                min: 1,
                max: pages > 0 ? pages : undefined,
                disabled: pages === 0,
                inputMode: 'numeric',
                value: pageDraft ?? page,
                'aria-label': t('readerPage'),
                'data-pdf-page': 'true',
                onChange: (event) => setPageDraft(event.currentTarget.value),
                onBlur: commitPdfPage,
                onKeyDown: (event) => {
                  if (event.nativeEvent?.isComposing) return
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    commitPdfPage()
                  } else if (event.key === 'Escape') {
                    event.preventDefault()
                    setPageDraft(null)
                  }
                },
              }),
              h('span', { className: 'sn-muted' }, `/ ${pages > 0 ? pages : '?'}`),
            ),
            mode === 'paged' ? h('button', { type: 'button', 'data-pdf-next': 'true',
              title: t('readerNext'), 'aria-label': t('readerNext'), disabled: page >= pages,
              onClick: () => goToPage(page + 1) }, readerIcon('M9 5l7 7-7 7')) : null,
          ),
          h('div', { className: 'sn-zoom' },
            h('button', { type: 'button', 'data-pdf-zoom-out': 'true',
              title: t('readerZoomOut'), 'aria-label': t('readerZoomOut'), disabled: busy || scale <= PDF_MIN_SCALE,
              onClick: () => changePdfScale(Number((scale - 0.2).toFixed(2))) }, readerIcon('M5 12h14')),
            h('span', { className: 'sn-muted', 'data-pdf-zoom-label': true }, `${Math.round(scale * 100)}%`),
            h('button', { type: 'button', 'data-pdf-zoom-in': 'true',
              title: t('readerZoomIn'), 'aria-label': t('readerZoomIn'), disabled: busy || scale >= PDF_MAX_SCALE,
              onClick: () => changePdfScale(Number((scale + 0.2).toFixed(2))) }, readerIcon('M5 12h14M12 5v14')),
            h('button', { type: 'button', 'data-pdf-fit': 'true', disabled: busy, onClick: fitWidth }, t('readerFit')),
          ),
        ),
        h(
          'div',
          { ref: wrapRef, className: 'sn-pdf-scroll', onScroll: syncPageFromScroll, 'data-pdf-scroll': 'true', style: { flex: '1 1 auto', overflow: 'auto', minHeight: 0 } },
          busy ? h('div', { className: 'sn-reader-loading', role: 'status' }, t('readerLoading')) : null,
          h('div', { className: 'sn-pdf-pages', style: { zoom: scale } }, numbers.map((number) =>
            h(
              'div',
              {
                key: number,
                hidden: mode === 'paged' && number !== page,
                ref: (element) => {
                  if (element === null) pageRefs.current.delete(number)
                  else pageRefs.current.set(number, element)
                },
                'data-pdf-slot': String(number),
              },
              h(PdfPage, {
                doc: pdfDoc, number, scale: pdfRasterScale, dpr, pageSize,
                rasterQueue, retain: props.visible !== false, foreground: visiblePages.includes(number),
                enabled: rasterSettled && (visiblePages.includes(number) || aheadPages.includes(number)),
                selectable: props.visible !== false && (visiblePages.includes(number) || Math.abs(number - page) <= PDF_NEAR_PAGE_RADIUS),
                visible: props.visible && (mode === 'scroll' || number === page), excerpt: number === startPage ? props.excerpt : null, onExcerptLocated,
                search: number === startPage ? props.search : null, onSearchLocated: props.onSearchLocated,
              }),
            ),
          )),
        ),
        h('div', {
          ref: pdfSelectionBar, hidden: true, 'data-pdf-selection-bar': true,
          role: 'toolbar', 'aria-label': t('pdfAddSelection'),
          style: { position: 'absolute', zIndex: 50, padding: '6px 8px', borderRadius: 11,
            background: 'var(--sn-ink)', color: 'var(--sn-bg)', fontSize: 12.5,
            boxShadow: '0 8px 26px rgb(0 0 0 / 22%)', maxWidth: 'calc(100% - 16px)' },
        },
        h('button', {
          type: 'button', 'data-pdf-add-selection': 'true',
          onPointerDown: (event) => event.preventDefault(), onClick: addSelection,
          style: { ...miniBtn, color: 'inherit', whiteSpace: 'nowrap' },
        }, t('pdfAddSelection')),
        h('span', { role: 'status', hidden: true }, t('pdfSinglePage'))),
      )
    }

    const miniBtn = {
      border: '1px solid var(--sn-line, var(--sn-line))',
      background: 'transparent',
      color: 'inherit',
      borderRadius: 6,
      padding: '2px 8px',
      font: 'inherit',
      cursor: 'pointer',
    }

    /* ══════════════════════════════════════════════════════════════════════
     * 块级就地编辑（t138）—— 照 Obsidian：整篇默认渲染，点哪块只让那块露源码
     * ══════════════════════════════════════════════════════════════════════ */

    /**
     * 单编辑器（C16 · 方案 A）：整篇一个 CodeMirror，不再按块切。
     *
     * 为什么换：块级编辑把空行当分隔符，用户敲的空行会被归一掉；且光标只能在块内。
     * 换成单编辑器后空行原样保留、光标可落任意位置，`[[…]]` 的解析仍然走
     * `parseWikiTarget`（两个引擎共用，换引擎不重写语义）。
     *
     * 本阶段（A）不做块级渲染：公式/标题在编辑态显示源码；渲染态仍是 MarkdownBody。
     */
    /**
     * C16 方案 B（行内版）：Live Preview。
     *
     * **为什么不用整块替换**：`Decoration.replace({block:true})` 会让 CodeMirror 的
     * measure 崩（`Cannot read properties of undefined (reading 'measureVisibleLineHeights')`）。
     * 行内只替换**小片段**（标题的 `#`、粗体的 `**`、`[[…]]` 本身），不整块吃掉行结构，
     * 测量不受影响。这一点先在 headless Chrome 灰页里跑通（0 错误、链接 widget 正常）才移植进来。
     *
     * 光标所在行保持源码。表格用同一种跨行装饰预览，编辑时恢复整张表的源码。
     */
    function previewInlineExtensions(cm, options) {
      const { onWiki, renderMath, renderTables, materialId } = options

      /**
       * 公式 widget：行内 `$…$` 用 inline，独立成行的 `$$…$$` 用 block。
       * 渲染失败时**显示原始 LaTeX**（不吞掉），和整篇渲染的兜底一致。
       */
      /**
       * 图片 widget：`![[fig-058.png]]` → 真的 <img>。
       * 地址走插件唯一的资产路由 `/study-notes/assets/<资料id>/<文件>`（实测 200）。
       * 加载失败就在原位写「图丢了：名字」，不留空白（和整篇渲染的兜底一致）。
       */
      class ImageWidget extends cm.WidgetType {
        constructor(name) {
          super()
          this.name = name
        }

        eq(other) {
          return other.name === this.name
        }

        toDOM() {
          const holder = document.createElement('span')
          holder.className = 'sn-cm-image'
          const clean = String(this.name).replace(/^.*[\/]/, '')
          if (clean === '' || clean.includes('..') || materialId === '') {
            holder.className = 'sn-cm-image sn-muted'
            holder.textContent = `图丢了：${this.name}`
            return holder
          }
          const img = document.createElement('img')
          img.className = 'wiki-image'
          img.alt = clean
          img.tabIndex = 0
          img.setAttribute('role', 'button')
          img.setAttribute('aria-haspopup', 'dialog')
          img.setAttribute('aria-label', clean)
          img.src = `/study-notes/assets/${encodeURIComponent(materialId)}/${encodeURIComponent(clean)}`
          img.addEventListener('error', () => {
            const line = document.createElement('span')
            line.className = 'sn-muted'
            line.textContent = `图丢了：${clean}`
            holder.replaceChildren(line)
          })
          holder.appendChild(img)
          return holder
        }

        ignoreEvent() {
          return true
        }
      }

      class MathWidget extends cm.WidgetType {
        constructor(latex, display) {
          super()
          this.latex = latex
          this.display = display
        }

        eq(other) {
          return other.latex === this.latex && other.display === this.display
        }

        toDOM() {
          const host = document.createElement(this.display ? 'div' : 'span')
          host.className = this.display ? 'sn-cm-math-block' : 'sn-cm-math-inline'
          const result = renderMath(this.latex, this.display)
          if (result.ok === true) {
            host.innerHTML = result.html
          } else {
            host.textContent = this.display ? `$$${this.latex}$$` : `$${this.latex}$`
            host.title = String(result.message ?? '')
          }
          return host
        }

        ignoreEvent() {
          return false
        }
      }

      class WikiLinkWidget extends cm.WidgetType {
        constructor(label, target) {
          super()
          this.label = label
          this.target = target
        }

        eq(other) {
          return other.label === this.label && other.target === this.target
        }

        toDOM() {
          const anchor = document.createElement('a')
          anchor.className = 'wiki-link'
          anchor.href = '#'
          anchor.textContent = this.label
          anchor.setAttribute('data-wiki', this.target)
          anchor.addEventListener('mousedown', (event) => event.preventDefault())
          anchor.addEventListener('click', (event) => {
            event.preventDefault()
            event.stopPropagation()
            onWiki(this.target)
          })
          return anchor
        }

        ignoreEvent() {
          return false
        }
      }

      class TableWidget extends cm.WidgetType {
        constructor(html, from) {
          super()
          this.html = html
          this.from = from
        }

        eq(other) {
          return other.html === this.html && other.from === this.from
        }

        toDOM(view) {
          const table = document.createElement('div')
          table.className = 'sn-cm-table sn-md'
          table.innerHTML = this.html
          for (const image of table.querySelectorAll('img[data-embed-image]')) {
            image.replaceWith(new ImageWidget(image.getAttribute('data-embed-image')).toDOM())
          }
          // Keep the preview in place until click can locate the intended row.
          table.addEventListener('mousedown', event => {
            if (event.button === 0 && event.target.closest('table')) event.preventDefault()
          })
          table.addEventListener('click', event => {
            const link = event.target.closest('a')
            if (link) {
              if (link.hasAttribute('data-wiki')) {
                event.preventDefault()
                onWiki(link.getAttribute('data-wiki'))
              }
              return
            }
            const rowIndex = event.target.closest('tr')?.rowIndex ?? 0
            const first = view.state.doc.lineAt(this.from).number
            // A Markdown table has an extra alignment row after the header.
            const row = view.state.doc.line(first + (rowIndex === 0 ? 0 : rowIndex + 1))
            view.dispatch({ selection: { anchor: row.from } })
            view.focus()
          })
          return table
        }
      }

      // 必须用 **StateField**：CodeMirror 不允许 ViewPlugin 提供的装饰替换换行，
      // 而独立成行的公式（$$…$$）本来就是一个跨行替换 → 用 ViewPlugin 会直接抛
      // 「Decorations that replace line breaks may not be specified via plugins」。
      const build = (state, tables) => {
            const doc = state.doc
            // 只把**光标所在行**留成源码（原来按段落，但很多笔记是一整段/一整行，
            // 按段落判会把整篇都算成「正在编辑」，结果点了之后全显示源码）。
            const activeLines = new Set()
            for (const range of focused ? state.selection.ranges : []) {
              const from = doc.lineAt(range.from).number
              const to = doc.lineAt(range.to).number
              for (let number = from; number <= to; number += 1) activeLines.add(number)
            }

            const ranges = []
            const consumed = new Set()

            for (const { fromLine, toLine, html } of tables) {
              let editing = false
              for (let number = fromLine + 1; number <= toLine; number += 1) {
                consumed.add(number)
                if (activeLines.has(number)) editing = true
              }
              if (editing) continue
              const from = doc.line(fromLine + 1).from
              ranges.push(cm.Decoration.replace({ widget: new TableWidget(html, from) })
                .range(from, doc.line(toLine).to))
            }

            // 先处理「独立成行的公式」：$$ 单独占一行时，把整段（含定界符）换成公式 widget。
            // 这是**行内替换**（不设 block:true），跨行也安全——整块替换才会崩 measure。
            for (let number = 1; number <= doc.lines; number += 1) {
              if (consumed.has(number)) continue
              const line = doc.line(number)
              const text = line.text.trim()
              if (!text.startsWith('$$')) continue
              // 单行写法 $$E=mc^2$$
              if (text.length > 4 && text.endsWith('$$')) {
                if (activeLines.has(number)) continue
                const latex = text.slice(2, -2).trim()
                if (latex !== '') {
                  ranges.push(cm.Decoration.replace({ widget: new MathWidget(latex, true) }).range(line.from, line.to))
                  consumed.add(number)
                }
                continue
              }
              if (text !== '$$') continue
              let close = -1
              for (let cursor = number + 1; cursor <= doc.lines; cursor += 1) {
                if (doc.line(cursor).text.trim() === '$$') {
                  close = cursor
                  break
                }
              }
              if (close < 0) continue
              // Pair delimiters before checking focus. A caret in the middle
              // reveals this entire equation, never part of the following one.
              let editing = false
              for (let cursor = number; cursor <= close; cursor += 1) {
                consumed.add(cursor)
                if (activeLines.has(cursor)) editing = true
              }
              const latex = doc.sliceString(doc.line(number).to, doc.line(close).from).trim()
              if (!editing && latex !== '') {
                ranges.push(cm.Decoration.replace({ widget: new MathWidget(latex, true) })
                  .range(line.from, doc.line(close).to))
              }
              number = close
            }

            for (let number = 1; number <= doc.lines; number += 1) {
              const line = doc.line(number)
              if (activeLines.has(number) || consumed.has(number)) continue
              const text = line.text
              if (text.trim() === '') continue

              // 标题：# 号隐藏，整行加样式
              const heading = /^(#{1,6})\s/.exec(text)
              if (heading !== null) {
                ranges.push(cm.Decoration.replace({}).range(line.from, line.from + heading[0].length))
                ranges.push(cm.Decoration.line({ class: `sn-h${heading[1].length}` }).range(line.from))
              }

              // **粗体** / *斜体* / `行内代码` 的标记隐藏（只隐藏标记，文字留着）
              for (const match of text.matchAll(/\*\*([^*]+)\*\*/g)) {
                const start = line.from + match.index
                ranges.push(cm.Decoration.replace({}).range(start, start + 2))
                ranges.push(cm.Decoration.replace({}).range(start + match[0].length - 2, start + match[0].length))
              }
              for (const match of text.matchAll(/(?<!\*)\*([^*\n]+)\*(?!\*)/g)) {
                const start = line.from + match.index
                ranges.push(cm.Decoration.replace({}).range(start, start + 1))
                ranges.push(cm.Decoration.replace({}).range(start + match[0].length - 1, start + match[0].length))
              }

              // 行内公式 $…$（跳过 $$ 定界符本身）
              for (const match of text.matchAll(/(?<!\$)\$([^$\n]+)\$(?!\$)/g)) {
                const start = line.from + match.index
                ranges.push(cm.Decoration.replace({ widget: new MathWidget(match[1], false) })
                  .range(start, start + match[0].length))
              }

              // [[链接]] / [[目标|显示文字]] → 行内链接 widget
              // 图片 `![[fig-058.png]]` → <img>（带扩展名才算图，和渲染层同一套判定）
              for (const match of text.matchAll(/!\[\[([^\]|]+?)\.(png|jpe?g|gif|webp|svg|bmp)\]\]/gi)) {
                const start = line.from + match.index
                ranges.push(cm.Decoration.replace({ widget: new ImageWidget(`${match[1]}.${match[2]}`) })
                  .range(start, start + match[0].length))
              }

              // `![[图.png]]` 不是链接：排除前置感叹号，否则图片会被当链接装饰掉。
              for (const match of text.matchAll(/(?<!!)\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g)) {
                const start = line.from + match.index
                const label = match[2] ?? match[1]
                ranges.push(cm.Decoration.replace({
                  widget: new WikiLinkWidget(label, match[1]),
                }).range(start, start + match[0].length))
              }
            }

        ranges.sort((a, b) => a.from - b.from || a.to - b.to)
        return cm.Decoration.set(ranges, true)
      }

      let focused = false
      const field = cm.StateField.define({
        create: (state) => {
          const tables = renderTables(state.doc.toString())
          return { tables, decorations: build(state, tables) }
        },
        update: (value, transaction) => {
          if (!transaction.docChanged && !transaction.selection) return value
          const tables = transaction.docChanged ? renderTables(transaction.newDoc.toString(), value.tables) : value.tables
          return { tables, decorations: build(transaction.state, tables) }
        },
        provide: (self) => cm.EditorView.decorations.from(self, value => value.decorations),
      })

      const refreshPreviewFocus = (_event, view) => {
        queueMicrotask(() => {
          if (!view.dom.isConnected) return
          const editing = view.root.activeElement === view.contentDOM
          if (focused === editing) return
          focused = editing
          view.dispatch({ selection: view.state.selection })
        })
      }
      return [field, cm.EditorView.domEventHandlers({ focusin: refreshPreviewFocus, focusout: refreshPreviewFocus })]
    }

    /**
     * 编辑器常驻（C16 方案 B 的稳定形态）。
     *
     * 以前每次点击都新建、失焦就销毁 EditorView，结果 CodeMirror 的
     * IntersectionObserver 会在**已销毁的视图**上触发 measure →
     * 「Cannot read properties of undefined (reading 'measureVisibleLineHeights')」
     * / 「...reading 'coordsAtPos'」。改成：**整个笔记只创建一个视图**，
     * 失焦只保存、不销毁；只有切换笔记或关标签才销毁。
     */
    function relationGraphEdges(payload, nodes) {
      const ids = new Map(nodes.filter((node) => node.kind === 'note').map((node) => [node.noteId, node.id]))
      return [...(payload?.edges ?? []), ...(payload?.hiddenEdges ?? [])]
        .filter((edge) => ids.has(edge.from) && ids.has(edge.to))
        .map((edge) => ({ ...edge, from: ids.get(edge.from), to: ids.get(edge.to) }))
    }

    const GRAPH_LABELED_EDGES = new Set(['prerequisite', 'derivation', 'related'])
    const GRAPH_MOVE = { duration: 320, easing: 'ease-in-out' }
    const GRAPH_FADE = { duration: 120, easing: 'ease-in-out' }

    function graphMotionAnchors(surface) {
      const clip = surface.closest('.sn-scroll')?.getBoundingClientRect() ?? surface.getBoundingClientRect()
      const anchors = new Map()
      for (const element of surface.querySelectorAll('[data-graph-motion-note]')) {
        const rect = element.getBoundingClientRect()
        if (rect.width === 0 || rect.height === 0 || rect.bottom < clip.top || rect.top > clip.bottom ||
          rect.right < clip.left || rect.left > clip.right) continue
        anchors.set(element.dataset.graphMotionNote, {
          x: rect.left + rect.width / 2, y: rect.top + rect.height / 2,
        })
      }
      return anchors
    }

    const GRAPH_FIT_PADDING = 32

    function graphFocusCount(nodeCount, noteCount, t) {
      return h('span', { role: 'status', 'data-graph-focus-count': 'true' }, t('focused', nodeCount, noteCount))
    }

    /** Preset 只在数据变化时布置。视口变化时只同步画布透明度与 HTML 标签。 */
    function CytoscapeGraph(props) {
      const { t } = props
      const overlayTextRef = React.useRef(null)
      const hostRef = React.useRef(null)
      const overlayRef = React.useRef(null)
      const cyRef = React.useRef(null)
      const rebuildRef = React.useRef(null)
      const fitRef = React.useRef(null)
      const latest = React.useRef(props)
      latest.current = props
      const [error, setError] = React.useState('')
      const [scale, setScale] = React.useState(null)
      const [focusCount, setFocusCount] = React.useState(null)
      const dataKey = JSON.stringify([props.scopeKey, props.nodes, props.edges.map(({ from, to, relation, kind }) => [from, to, relation, kind])])

      React.useEffect(() => {
        let alive = true
        Promise.all([
          loadCytoscape(), loadRenderer().catch(() => null),
          import(WEB_ASSET_BASE + 'relation-graph-layout.js'),
        ])
          .then(([module, renderer, { relationGraphLayout, graphDetail, regionTitlePlacement, regionShape, CARD }]) => {
            if (!alive || hostRef.current === null) return
            const cytoscape = module.cytoscape ?? module.default
            // Cytoscape 画在 canvas 上，**CSS 变量在那里无效**（会当非法颜色丢掉）。
            // 所以先把主题变量解析成具体色值再交给它。
            // 主题变量定义在面板容器上，不一定在 documentElement 上；从画布容器取，
            // 取不到再退回根。取错会导致卡片退成默认白底、而标题是主题的白字 → 白配白。
            const scope = hostRef.current?.parentElement ?? hostRef.current ?? document.documentElement
            const computed = window.getComputedStyle(scope)
            const token = (name, fallback) => {
              const value = String(computed.getPropertyValue(name) ?? '').trim()
              return value === '' ? fallback : value
            }
            /**
             * 兜底：令牌取不到时**按实际背景亮度**决定前景色。
             * 之前卡片退成白底、文字又是主题里的白字 → 白配白看不见
             * （2026-11-09 用户截图）。这里不再猜主题，直接量。
             */
            const luminanceOf = (color) => {
              const match = /rgba?\(([^)]+)\)/.exec(String(color))
              if (match === null) return null
              const [r, g, b, a] = match[1].split(',').map((part) => Number(part.trim()))
              if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) return null
              if (Number.isFinite(a) && a === 0) return null
              return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255
            }
            const surfaceTone = (() => {
              let node = scope
              for (let depth = 0; depth < 6 && node !== null; depth += 1) {
                const value = luminanceOf(window.getComputedStyle(node).backgroundColor)
                if (value !== null) return value
                node = node.parentElement
              }
              return 1
            })()
            const darkSurface = surfaceTone < 0.5
            const C = {
              card: token('--sn-card', darkSurface ? 'rgb(36,35,31)' : 'white'),
              line: token('--sn-line', darkSurface ? 'rgb(60,58,53)' : 'gainsboro'),
              ink: token('--sn-ink', darkSurface ? 'rgb(242,240,236)' : 'rgb(29,33,41)'),
              ink2: token('--sn-ink2', darkSurface ? 'rgb(185,180,170)' : 'rgb(91,100,114)'),
              regionBg: token('--sn-region-bg', darkSurface ? 'rgba(150,165,190,0.22)' : 'rgba(120,140,170,0.18)'),
              regionLine: token('--sn-region-line', darkSurface ? 'rgb(87,84,76)' : 'silver'),
              brand: token('--sn-brand', 'steelblue'),
              prerequisite: token('--sn-edge-prerequisite', 'steelblue'),
              derivation: token('--sn-edge-derivation', 'peru'),
              related: token('--sn-edge-related', 'gray'),
            }
            /**
             * 强制对比：不管令牌从哪来，卡片底和文字必须一亮一暗。
             * 之前两边可能取到不同主题的值（白底 + 白字），靠「令牌缺失才兜底」
             * 修不掉；这里直接按亮度差判定并纠正（2026-11-09「还是没变」）。
             */
            const toneOf = (color) => {
              const text = String(color ?? '').trim()
              const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(text)
              if (hex !== null) {
                const value = hex[1].length === 3
                  ? hex[1].split('').map((ch) => ch + ch).join('')
                  : hex[1]
                const r = parseInt(value.slice(0, 2), 16)
                const g = parseInt(value.slice(2, 4), 16)
                const b = parseInt(value.slice(4, 6), 16)
                return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255
              }
              return luminanceOf(text)
            }
            // 卡片底色必须和**画布底色**同调：两边可能取到不同来源
            // （画布走 --sn-graph-bg、卡片走 --sn-card），不同调就出现
            // 「白画布上摆一堆黑卡片」（2026-11-09 截图）。
            const canvasColor = window.getComputedStyle(scope).backgroundColor
            const canvasTone = toneOf(canvasColor)
            const cardToneRaw = toneOf(C.card)
            /** 解析 rgb/rgba/#hex 成 {r,g,b}，解析失败返回 null。 */
            const rgbOf = (color) => {
              const text = String(color ?? '').trim()
              const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(text)
              if (hex !== null) {
                const value = hex[1].length === 3 ? hex[1].split('').map((ch) => ch + ch).join('') : hex[1]
                return {
                  r: parseInt(value.slice(0, 2), 16),
                  g: parseInt(value.slice(2, 4), 16),
                  b: parseInt(value.slice(4, 6), 16),
                }
              }
              const match = /rgba?\(([^)]+)\)/.exec(text)
              if (match === null) return null
              const parts = match[1].split(',').map((part) => Number(part.trim()))
              if (parts.length < 3 || parts.some((part) => !Number.isFinite(part))) return null
              return { r: parts[0], g: parts[1], b: parts[2] }
            }
            const mix = (base, accent, weight) => {
              const a = rgbOf(base)
              const b = rgbOf(accent)
              if (a === null || b === null) return base
              const at = (x, y) => Math.round(x * (1 - weight) + y * weight)
              return `rgb(${at(a.r, b.r)},${at(a.g, b.g)},${at(a.b, b.b)})`
            }
            if (canvasTone !== null && (cardToneRaw === null || Math.abs(canvasTone - cardToneRaw) > 0.3)) {
              // 不再用纯画布色（会变成黑/白块），叠一点主题色做「淡色卡片」
              C.card = mix(canvasColor, C.brand, 0.1)
              C.line = mix(canvasColor, C.brand, 0.32)
            } else {
              C.card = mix(C.card, C.brand, 0.06)
              C.line = mix(C.card, C.brand, 0.28)
            }
            const cardTone = toneOf(C.card)
            const inkTone = toneOf(C.ink)
            if (cardTone !== null && inkTone !== null && Math.abs(cardTone - inkTone) < 0.35) {
              C.ink = cardTone < 0.5 ? 'rgb(242,240,236)' : 'rgb(29,33,41)'
              C.ink2 = cardTone < 0.5 ? 'rgb(185,180,170)' : 'rgb(91,100,114)'
            }
            // DSH can supply dark-theme edge tokens over the light graph paper.
            // Keep their hues while bringing them to the existing ink contrast floor.
            const surface = canvasTone ?? surfaceTone
            const ink = toneOf(C.ink)
            for (const relation of GRAPH_LABELED_EDGES) {
              const tone = toneOf(C[relation])
              if (tone === null || ink === null) continue
              const target = surface + (ink < surface ? -0.35 : 0.35)
              if ((ink < surface && tone > target && ink < target) || (ink > surface && tone < target && ink > target)) {
                C[relation] = mix(C[relation], C.ink, (target - tone) / (ink - tone))
              }
            }
            /**
             * 学科配色（2026-11-16，两轮用户反馈后定稿）。
             *
             * 1) 色相来源：**Okabe–Ito 色盲友好色卡**前 8 个（橙/天蓝/绿/蓝/朱红/粉/黄/紫）。
             *    它的亮度本身就不齐（45%–62%），远看靠"明暗+色相"双通道区分，不只有色相。
             * 2) 学科超过 8 个：按黄金角 137.508° 继续生成色相，亮度在 42/52/62 之间轮换，
             *    所以第 9、第 10 个学科也不会和前面撞。
             * 3) 每个学科派生三档：区域填充（很淡）、区域虚线/卡片边框（饱和）、区域名（深色文字）。
             *    明暗主题各自取不同亮度，保证字看得清。
             */
            const graphDark = (canvasTone ?? surfaceTone) < 0.5
            const subjectColor = (() => {
              // [色相, 饱和度, 亮度] —— Okabe–Ito
              const BASE = [
                [41, 100, 45], [199, 77, 60], [166, 100, 32], [201, 100, 36],
                [27, 100, 45], [330, 56, 58], [55, 85, 48], [290, 45, 45],
              ]
              const GOLDEN = 137.508
              const map = new Map()
              const lens = [42, 52, 62]
              const baseOf = (root) => {
                const key = rootOfTag(root)
                if (!map.has(key)) {
                  const index = map.size
                  if (index < BASE.length) {
                    map.set(key, BASE[index])
                  } else {
                    const extra = index - BASE.length
                    map.set(key, [Math.round((index * GOLDEN) % 360), 62, lens[extra % lens.length]])
                  }
                }
                return map.get(key)
              }
              const hslToRgb = (hue, sat, light) => {
                const h = (((hue % 360) + 360) % 360) / 360
                const s0 = sat / 100
                const l = Math.max(0, Math.min(100, light)) / 100
                const k = (n) => (n + h * 12) % 12
                const a = s0 * Math.min(l, 1 - l)
                const f = (n) => Math.round(255 * (l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)))))
                return `rgb(${f(0)},${f(8)},${f(4)})`
              }
              return (root, role = 'border', depth = 1) => {
                const [baseHue, sat, light] = baseOf(root)
                const dark = graphDark
                // 同一学科（同一个顶级 tag）共用一个色相；每深一层只微调：
                // 色相 +7°/层（肉眼看得出但不会变成另一种颜色），亮度阶梯 ±5%。
                const step = Math.max(0, Number(depth) - 1)
                const h = baseHue + step * 7
                const table = dark
                  ? { fill: [sat * 0.5, 24 + step * 3], border: [Math.max(sat, 55), 62 - step * 4], text: [Math.max(sat, 55), 76] }
                  : { fill: [sat * 0.42, 91 - step * 3], border: [Math.max(sat, 60), Math.min(light, 46) + step * 4], text: [Math.max(sat, 60), 34 + step * 4] }
                const [s1, l1] = table[role] ?? table.border
                return hslToRgb(h, s1, l1)
              }
            })()
            const rootOfTag = (tag) => String(tag ?? '').split('/')[0]
            // 先按名字排序播种，保证颜色只取决于学科集合，不随请求顺序变化
            ;[...new Set((latest.current.nodes ?? []).map((node) => rootOfTag(node.regionTag)))].sort()
              .forEach((root) => subjectColor(root))
            const cy = cytoscape({
              container: hostRef.current,
              elements: [],
              style: [
                // Auto order puts all edges under every node, including the
                // tinted regions. Honour z-index so weak edges stay legible.
                { selector: 'node, edge', style: { 'z-index-compare': 'manual' } },
                { selector: 'node[!isRegion]', style: {
                  width: CARD.width, height: CARD.height, shape: 'round-rectangle', 'corner-radius': 10,
                  'background-color': C.card, 'border-color': C.line, 'border-width': 1,
                  'overlay-opacity': 0, 'z-index': 2,
                } },
                { selector: 'node[?outsideScope]', style: {
                  'border-style': 'dashed', 'border-color': C.ink2, 'border-width': 2, 'background-opacity': 0.55,
                } },
                { selector: 'node[isRegion]', style: {
                  width: 'data(width)', height: 'data(height)', shape: 'data(shape)',
                  'shape-polygon-points': 'data(polygon)', 'corner-radius': 16,
                  'background-color': 'data(fill)', 'background-opacity': 0.72,
                  'border-color': C.regionLine, 'border-opacity': 0.8, 'border-width': 1.4,
                  'border-style': 'dashed', 'border-dash-pattern': [5, 4],
                  'overlay-opacity': 0, events: 'no', 'z-index': 'data(z)',
                } },
                { selector: 'node[?hasChildren]', style: {
                  'background-opacity': 0.42, 'border-opacity': 0.58, 'border-dash-pattern': [8, 6],
                } },
                { selector: 'edge', style: {
                  width: 1.15, 'line-color': C.related, 'line-style': 'dashed',
                  'line-dash-pattern': [4, 4], 'line-opacity': 0.76, 'curve-style': 'bezier',
                  'overlay-opacity': 0, events: 'no', 'z-index': 1,
                } },
                { selector: 'edge[relation = "derivation"]', style: { 'line-color': C.derivation, 'line-style': 'solid' } },
                { selector: 'edge[relation = "prerequisite"]', style: {
                  width: 1.8, 'line-opacity': 1, 'line-style': 'solid', 'line-color': C.prerequisite,
                  'target-arrow-color': C.prerequisite, 'target-arrow-shape': 'triangle', 'arrow-scale': 1.2,
                } },
                { selector: 'node[!isRegion]:selected', style: { 'border-color': C.brand, 'border-width': 2 } },
              ],
              layout: { name: 'preset' },
              minZoom: 0.1,
              maxZoom: 3,
              wheelSensitivity: 0.25,
              boxSelectionEnabled: false,
              autoungrabify: true,
            })
            cyRef.current = cy
            const overlay = overlayRef.current
            let titles = []
            let labels = []
            let relations = []
            let frame = 0
            let lastZoom
            let scopeKey
            let textFade
            let stopMove = () => {}
            const clearance = (a, b) => Math.max(a.left - b.right, b.left - a.right, a.top - b.bottom, b.top - a.bottom)
            const intersects = (a, b) => clearance(a, b) < 0
            const lerp = (a, b, t) => a + (b - a) * t
            const position = (element, x, y, width, height) => {
              element.style.left = `${x}px`
              element.style.top = `${y}px`
              element.style.width = `${width}px`
              element.style.height = `${height}px`
            }

            function syncOverlay() {
              if (frame !== 0) window.cancelAnimationFrame(frame)
              frame = 0
              const zoom = cy.zoom()
              const { x: panX, y: panY } = cy.pan()
              const px = (x) => x * zoom + panX
              const py = (y) => y * zoom + panY
              const detail = graphDetail(zoom)
              if (zoom !== lastZoom) {
                setScale(Math.round(zoom * 100))
                lastZoom = zoom
                cy.batch(() => {
                  cy.nodes('[!isRegion]').style('opacity', detail.cards)
                  // Keep a faint border in the overview, when normal cards are hidden.
                  cy.nodes('[?outsideScope]').style('opacity', Math.max(detail.cards, 0.55) * 0.65)
                  cy.edges().style('opacity', detail.cards)
                })
              }

              const occupied = []
              for (const { element, region, widthInEm, node } of labels) {
                const { bounds, hasChildren, depth } = region
                const { x, y: modelY } = node.position()
                const dx = x - (bounds.left + bounds.right) / 2
                const dy = modelY - (bounds.top + bounds.bottom) / 2
                const opacity = depth === 1 && hasChildren ? detail.parent : 1
                element.style.opacity = String(opacity)
                element.hidden = opacity === 0
                if (element.hidden) continue
                const title = regionTitlePlacement(region, detail)
                const font = Math.min(depth === 1 ? detail.topFont : detail.childFont, title.fontRoom * zoom)
                const pad = CARD.padding * zoom
                const width = (title.right - title.left) * zoom - 2 * pad
                const left = px(dx + title.left) + pad
                const y = py(dy + title.y)
                element.style.fontSize = `${font}px`
                // Center alignment and left alignment interpolate via the position
                // of the text itself, so there is no snap when crossing a tier.
                const textWidth = Math.min(width, widthInEm * font)
                const textLeft = left + (width - textWidth) * (1 - title.alignment) / 2
                position(element, textLeft, y - font / 2, textWidth, font)
                occupied.push({ left: textLeft, right: textLeft + textWidth, top: y - font / 2, bottom: y + font / 2 })
              }

              const labelCount = occupied.length
              for (const { element, node, outsideScope } of titles) {
                const model = node.position()
                const width = CARD.width * zoom
                const height = CARD.height * zoom
                const x = px(model.x) - width / 2
                const y = py(model.y) - height / 2
                const box = { left: x, right: x + width, top: y, bottom: y + height }
                // On the way out of the centre a region name may pass over a
                // card. Fade its title in after the region label has moved away.
                let opacity = outsideScope ? detail.cards * 0.65 : detail.cards
                for (let i = 0; opacity > 0 && i < labelCount; i += 1) {
                  const label = occupied[i]
                  opacity *= Math.max(0, Math.min(1, clearance(label, box) / (CARD.padding * zoom)))
                }
                element.style.opacity = String(opacity)
                element.style.fontSize = `${CARD.font * zoom}px`
                element.style.lineHeight = String(CARD.lineHeight)
                element.style.padding = `${CARD.padding * zoom}px`
                position(element, x, y, width, height)
                if (detail.cards > 0) occupied.push(box)
              }

              for (const { element, edge, widthInEm } of relations) {
                element.style.opacity = '0'
                if (detail.edges === 0) continue
                const midpoint = edge.midpoint()
                if (!midpoint || !Number.isFinite(midpoint.x) || !Number.isFinite(midpoint.y)) continue
                const from = edge.source().position()
                const to = edge.target().position()
                const length = Math.hypot(to.x - from.x, to.y - from.y) || 1
                const font = CARD.font * zoom
                element.style.fontSize = `${font}px`
                const width = (widthInEm + 0.9) * font
                const height = 1.5 * font
                // Try both sides of the line. Keep the link visible when there
                // is no safe place for its word in a dense cluster.
                const outsideCardRow = CARD.height * zoom / 2 + font
                for (const offset of [font, -font, 2 * font, -2 * font, outsideCardRow, -outsideCardRow]) {
                  const x = px(midpoint.x) - (to.y - from.y) / length * offset - width / 2
                  const y = py(midpoint.y) + (to.x - from.x) / length * offset - height / 2
                  const box = { left: x, right: x + width, top: y, bottom: y + height }
                  if (occupied.some((other) => intersects(box, other))) continue
                  element.style.left = `${x}px`
                  element.style.top = `${y}px`
                  element.style.opacity = String(detail.edges)
                  occupied.push(box)
                  break
                }
              }
            }

            function queueOverlay() {
              if (frame === 0) frame = window.requestAnimationFrame(syncOverlay)
            }

            function addLabel(className, text, markdown = false, tagName = 'div') {
              const element = document.createElement(tagName)
              element.className = className
              if (tagName === 'div') element.setAttribute('aria-hidden', 'true')
              const content = document.createElement('span')
              if (markdown) content.className = 'sn-cy-title-text'
              if (markdown && renderer) content.innerHTML = renderer.renderMarkdown(text)
              else content.textContent = text
              element.appendChild(content)
              overlay.appendChild(element)
              return element
            }

            function measureLabel(element) {
              // Single-line labels have stable em widths; read once per build,
              // rather than forcing layout for every label on each pan frame.
              element.style.fontSize = '15px'
              return element.firstChild.getBoundingClientRect().width / 15
            }

            const fit = () => {
              const room = { width: cy.width() - 2 * GRAPH_FIT_PADDING, height: cy.height() - 2 * GRAPH_FIT_PADDING }
              if (room.width <= 0 || room.height <= 0 || cy.nodes().empty()) return
              const box = cy.nodes().boundingBox()
              cy.minZoom(Math.min(0.1, room.width / box.w, room.height / box.h))
              cy.fit(undefined, GRAPH_FIT_PADDING)
            }
            fitRef.current = fit
            const rebuild = () => {
              if (!latest.current.active || hostRef.current.clientWidth === 0) return
              cy.resize()
              const { nodes, edges, scopeKey: nextScopeKey, takeMotion } = latest.current
              const motion = takeMotion()
              textFade?.cancel()
              stopMove()
              const scopeChanged = scopeKey !== undefined && scopeKey !== nextScopeKey
              scopeKey = nextScopeKey
              const oldPositions = new Map()
              if (scopeChanged) {
                for (const node of cy.nodes()) oldPositions.set(node.id(), node.renderedPosition())
              }
              const animate = (motion !== null || scopeChanged) && !window.matchMedia('(prefers-reduced-motion: reduce)').matches
              setFocusCount(null)
              const ratio = cy.width() / cy.height()
              const mapWidth = Math.max(CARD.width, cy.width() - 2 * GRAPH_FIT_PADDING)
              const { positions, regions } = relationGraphLayout(
                nodes, edges, Number.isFinite(ratio) && ratio > 0 ? ratio : 1, mapWidth, { scoped: scopeKey !== '[]' },
              )
              overlay.replaceChildren()
              lastZoom = undefined
              const elements = []
              labels = regions.map((region) => {
                const { left, right, top, bottom } = region.bounds
                const width = right - left
                const height = bottom - top
                elements.push({ data: {
                  id: `tag:${region.tag}`, isRegion: true, width, height, ...regionShape(region),
                  hasChildren: region.hasChildren, z: -1 / region.depth,
                  // 区域填充按学科色相（淡）；不再是 6 个固定淡色循环。
                  fill: subjectColor(region.tag, 'fill', region.depth),
                }, position: { x: (left + right) / 2, y: (top + bottom) / 2 }, selectable: false })
                const element = addLabel('sn-cy-region', region.label, false, 'button')
                element.type = 'button'
                element.title = latest.current.t('focus', region.label)
                element.setAttribute('aria-label', element.title)
                element.addEventListener('click', () => {
                  const memberCount = nodes.filter((node) =>
                    !node.outsideScope && (node.regionTag === region.tag || node.regionTag.startsWith(region.tag + '/'))).length
                  setFocusCount(memberCount)
                  cy.fit(cy.getElementById(`tag:${region.tag}`), GRAPH_FIT_PADDING)
                })
                // 区域名/卡片标题永远用正常墨色：学科色只用于框和底。
                // （2026-11-16 截图：黄学科的字在黄底上几乎看不见）
                element.style.color = C.ink
                element.style.fontWeight = region.depth === 1 ? '700' : '600'
                return { element, region, id: `tag:${region.tag}`, widthInEm: measureLabel(element) }
              })
              titles = nodes.map((node) => {
                const model = positions.get(node.id)
                elements.push({ data: {
                  id: node.id, noteId: node.noteId, outsideScope: node.outsideScope,
                  root: rootOfTag(node.regionTag),
                  rootDepth: String(node.regionTag ?? '').split('/').filter(Boolean).length,
                }, position: model })
                const element = addLabel('sn-cy-title', String(node.label ?? ''), true)
                element.style.color = C.ink
                element.dataset.graphMotionNote = node.noteId
                return { element, id: node.id, outsideScope: node.outsideScope }
              })
              const drawn = new Map()
              for (const { from, to, relation, kind } of edges) {
                if (from === to || !positions.has(from) || !positions.has(to)) continue
                const type = relation ?? kind ?? 'related'
                const id = `e:${from}->${to}:${type}`
                if (drawn.has(id)) continue
                // from/to are the Host contract. Cytoscape's adapter is the only conversion.
                drawn.set(id, type)
                elements.push({ data: { id, source: from, target: to, relation: type } })
              }
              const ids = new Set(elements.map(({ data }) => data.id))
              cy.batch(() => {
                cy.elements().filter((element) => !ids.has(element.id())).remove()
                // Add nodes before edges. Keep existing canvas elements and their
                // identities throughout the position transition.
                const added = []
                for (const entry of elements) {
                  const element = cy.getElementById(entry.data.id)
                  if (element.empty()) {
                    added.push(entry)
                  } else if (entry.position !== undefined) {
                    element.data(entry.data)
                    element.position(entry.position)
                  }
                }
                cy.add(added)
              })
              // 每张卡片/每个区域按所属学科上色：卡片淡底+同色相边框，
              // 区域虚线换色相。文字颜色不动，保证对比度。
              cy.batch(() => {
                cy.nodes('[!isRegion]').forEach((node) => {
                  const root = node.data('root')
                  if (root === undefined || root === '') return
                  const tone = subjectColor(root, 'border', node.data('rootDepth') ?? 1)
                  node.style({
                    'background-color': mix(C.card, tone, 0.10),
                    'border-color': tone,
                    'border-width': 2,
                  })
                })
                cy.nodes('[isRegion]').forEach((node) => {
                  const tag = String(node.id()).replace(/^tag:/, '')
                  node.style({ 'border-color': subjectColor(tag, 'border', String(tag).split('/').length) })
                })
              })
              for (const label of [...titles, ...labels]) label.node = cy.getElementById(label.id)
              relations = []
              for (const [id, type] of drawn) {
                if (!GRAPH_LABELED_EDGES.has(type)) continue
                const element = addLabel('sn-cy-relation', latest.current.t(type))
                element.style.color = C[type]
                relations.push({ edge: cy.getElementById(id), type, element, widthInEm: measureLabel(element) })
              }
              fit()
              syncOverlay()
              if (animate) {
                const host = hostRef.current.getBoundingClientRect()
                const zoom = cy.zoom()
                const pan = cy.pan()
                const moves = []
                const arrivingIds = new Set()
                cy.batch(() => {
                  for (const node of cy.nodes()) {
                    const noteId = node.data('noteId')
                    const anchor = motion?.anchors.get(noteId)
                    const screen = anchor
                      ? { x: anchor.x - host.left, y: anchor.y - host.top }
                      : oldPositions.get(node.id())
                    if (!screen) continue
                    const target = { ...node.position() }
                    const start = { x: (screen.x - pan.x) / zoom, y: (screen.y - pan.y) / zoom }
                    if (anchor && !node.data('outsideScope')) arrivingIds.add(node.id())
                    node.position(start)
                    moves.push({ node, start, target })
                  }
                })
                textFade = overlay.animate([{ opacity: 0 }, { opacity: 1 }], GRAPH_FADE)
                motion?.animations.push(textFade)
                if (moves.length > 0) {
                  const started = performance.now()
                  const arriving = cy.nodes().filter((node) => arrivingIds.has(node.id()))
                  // Both renderers read the same positions in the same frame.
                  // At overview zoom, arriving cards fade down to the current LOD.
                  let moveFrame = 0
                  overlay.dataset.graphMoving = 'true'
                  stopMove = () => {
                    window.cancelAnimationFrame(moveFrame)
                    delete overlay.dataset.graphMoving
                    stopMove = () => {}
                  }
                  motion?.animations.push({ cancel: stopMove })
                  const move = (now) => {
                    const t = Math.min(1, Math.max(0, (now - started) / GRAPH_MOVE.duration))
                    const eased = (1 - Math.cos(Math.PI * t)) / 2
                    const detail = graphDetail(cy.zoom())
                    if (cy.zoom() !== lastZoom) syncOverlay()
                    cy.batch(() => {
                      for (const { node, start, target } of moves) {
                        node.position({ x: lerp(start.x, target.x, eased), y: lerp(start.y, target.y, eased) })
                      }
                      arriving.style('opacity', lerp(1, detail.cards, eased))
                    })
                    syncOverlay()
                    if (t < 1) moveFrame = window.requestAnimationFrame(move)
                    else stopMove()
                  }
                  move(started)
                }
              }
              syncOverlay()
            }
            overlayTextRef.current = () => {
              for (const { element, region } of labels) {
                element.title = latest.current.t('focus', region.label)
                element.setAttribute('aria-label', element.title)
              }
              for (const entry of relations) {
                entry.element.firstChild.textContent = latest.current.t(entry.type)
                entry.widthInEm = measureLabel(entry.element)
              }
              queueOverlay()
            }
            rebuildRef.current = { rebuild, stop: () => stopMove() }
            cy.on('tap', 'node[noteId]', (event) => {
              if (graphDetail(cy.zoom()).cards === 0 && event.target.data('outsideScope') !== true) return
              const noteId = event.target.data('noteId')
              if (typeof noteId === 'string' && noteId !== '') latest.current.onOpenNote(noteId)
            })
            cy.on('viewport resize', queueOverlay)
            cy.on('render', syncOverlay)
            cy.on('destroy', () => {
              stopMove()
              textFade?.cancel()
              if (frame !== 0) window.cancelAnimationFrame(frame)
            })
            rebuild()
            if (typeof ResizeObserver === 'function') {
              const observer = new ResizeObserver(([entry]) => {
                if (entry.contentRect.width === 0 || entry.contentRect.height === 0 || !latest.current.active) return
                if (scopeKey === undefined) rebuild()
                else cy.resize()
              })
              observer.observe(hostRef.current)
              cy.on('destroy', () => observer.disconnect())
            }
          })
          .catch((problem) => {
            if (alive) setError(String(problem?.message ?? problem))
          })
        return () => {
          alive = false
          cyRef.current?.destroy()
          cyRef.current = null
          rebuildRef.current = null
          overlayTextRef.current = null
          fitRef.current = null
          overlayRef.current?.replaceChildren()
        }
      }, [])

      React.useLayoutEffect(() => {
        if (props.active) rebuildRef.current?.rebuild()
        else rebuildRef.current?.stop()
      }, [dataKey, props.active])

      React.useEffect(() => { overlayTextRef.current?.() }, [t])

      const zoomBy = (factor) => {
        const cy = cyRef.current
        if (cy === null) return
        cy.zoom({ level: cy.zoom() * factor, renderedPosition: { x: cy.width() / 2, y: cy.height() / 2 } })
      }
      return h(
        'div', { 'data-graph-engine': 'cytoscape' },
        h('div', { className: 'sn-row sn-graph-controls' },
          h('button', { type: 'button', className: 'sn-viewbtn', 'aria-label': t('zoomOut'), onClick: () => zoomBy(1 / 1.25) }, '−'),
          h('span', { className: 'sn-muted', style: { fontSize: 11.5 } }, scale === null ? '…' : `${scale}%`),
          h('button', { type: 'button', className: 'sn-viewbtn', 'aria-label': t('zoomIn'), onClick: () => zoomBy(1.25) }, '+'),
          h('button', { type: 'button', className: 'sn-viewbtn', onClick: () => {
            setFocusCount(null)
            fitRef.current?.()
          } }, t('reset')),
          focusCount === null ? null : graphFocusCount(focusCount, focusCount, t),
          props.nodes.some((node) => node.outsideScope)
            ? h('span', { className: 'sn-muted' }, t('outsideStyle'))
            : null,
        ),
        h('div', { className: 'sn-cy-wrap' },
          error === '' ? null : h('div', { className: 'sn-error' }, t('engineError', error)),
          h('div', { ref: hostRef, className: 'sn-cy' }),
          h('div', { ref: overlayRef, className: 'sn-cy-overlay', 'data-cy-overlay': 'true', 'data-graph-text': 'true' }),
        ),
      )
    }

    function CodeEditor(props) {
      const host = React.useRef(null)
      const view = React.useRef(null)
      const latestRef = React.useRef(props)
      latestRef.current = props
      const [error, setError] = React.useState('')
      // 编辑器先把正文同步到当前草稿。失焦时立即同步，点保存才写入服务端。
      const saveTimerRef = React.useRef(null)
      const flushSave = () => {
        if (saveTimerRef.current !== null) {
          clearTimeout(saveTimerRef.current)
          saveTimerRef.current = null
        }
        const text = view.current === null ? latestRef.current.value : view.current.state.doc.toString()
        if (text !== latestRef.current.value) latestRef.current.onChange(text)
      }

      const scheduleSave = () => {
        if (saveTimerRef.current !== null) clearTimeout(saveTimerRef.current)
        saveTimerRef.current = setTimeout(flushSave, 700)
      }

      React.useEffect(() => {
        let alive = true
        Promise.all([loadCodeMirror(), loadRenderer()])
          .then(([cm, renderer]) => {
            if (!alive || host.current === null) return
            const state = cm.EditorState.create({
              doc: latestRef.current.value ?? '',
              extensions: [
                cm.basicSetup,
                cm.markdown(),
                cm.EditorView.lineWrapping,
                ...(typeof cm.WidgetType === 'function' && typeof cm.StateField === 'function' && typeof cm.Decoration?.replace === 'function'
                  ? previewInlineExtensions(cm, {
                      onWiki: (target) => latestRef.current.onWiki(target),
                      materialId: latestRef.current.materialId ?? '',
                      renderMath: renderer.renderMathHtml,
                      renderTables: renderer.renderMarkdownTables,
                    })
                  : []),
                // 只同步改动过的正文，不因选区或预览变化触发。
                cm.EditorView.updateListener.of((update) => {
                  if (update.docChanged) scheduleSave()
                }),
                cm.EditorView.domEventHandlers({
                  blur: () => {
                    // 失焦先同步本地草稿，保留编辑器和撤消栈。
                    flushSave()
                    return false
                  },
                  // 点链接 = 跳转（和 Obsidian 的实时预览一致，不要求修饰键）。
                  // 这段在重构 CodeEditor 时丢过一回，表现就是「链接点不动」。
                  click: (event, instance) => {
                    if (event.button !== 0) return false
                    const pos = instance.posAtCoords({ x: event.clientX, y: event.clientY })
                    if (pos === null) return false
                    const line = instance.state.doc.lineAt(pos)
                    const pattern = /!?\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g
                    let match = pattern.exec(line.text)
                    while (match !== null) {
                      const from = line.from + match.index
                      const to = from + match[0].length
                      if (pos >= from && pos <= to) {
                        if (match[0].startsWith('!') === true) return false // 图片/嵌入不跳
                        event.preventDefault()
                        latestRef.current.onWiki(String(match[1]))
                        return true
                      }
                      match = pattern.exec(line.text)
                    }
                    return false
                  },
                }),
              ],
            })
            try {
              const instance = new cm.EditorView({ state, parent: host.current })
              view.current = instance
              if (props.caretAt) {
                const pos = instance.posAtCoords({ x: props.caretAt.x, y: props.caretAt.y })
                if (pos !== null) instance.dispatch({ selection: { anchor: pos } })
              }
            } catch (problem) {
              if (alive) setError(String(problem?.message ?? problem))
            }
          })
          .catch((problem) => {
            if (alive) setError(String(problem?.message ?? problem))
          })
        return () => {
          alive = false
          if (saveTimerRef.current !== null) {
            clearTimeout(saveTimerRef.current)
            saveTimerRef.current = null
          }
          const instance = view.current
          view.current = null
          if (instance === null) return
          try {
            instance.destroy()
          } catch {
            /* 已被拆掉 */
          }
        }
        // 每张笔记单独挂载，保留当前笔记自己的撤消栈和图片来源。
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [])

      // 同一篇笔记从外部更新时，不覆盖当前正在输入的正文。
      React.useEffect(() => {
        const instance = view.current
        if (instance === null) return
        const current = instance.state.doc.toString()
        const next = typeof props.value === 'string' ? props.value : ''
        if (current === next) return
        if (instance.hasFocus === true) return
        instance.dispatch({
          changes: { from: 0, to: instance.state.doc.length, insert: next },
        })
      }, [props.value])

      return h(
        ImageSurface,
        { className: 'sn-cm sn-note-measure', 'data-cm-editor': 'true' },
        error === ''
          ? null
          : h('div', { className: 'sn-error' }, `编辑器加载失败，先用纯文本编辑：${error}`),
        error === ''
          ? null
          : h('textarea', {
              className: 'sn-textarea',
              defaultValue: props.value,
              onBlur: (event) => props.onChange(event.target.value),
            }),
        h('div', {
          ref: (element) => {
            host.current = element
          },
        }),
      )
    }

    /**
     * 笔记正文 = 常驻编辑器（Live Preview）。
     *
     * 不再有「渲染态 / 编辑态」两套 DOM 来回切：整篇就是一个 CodeMirror，
     * 光标外的段落由装饰器渲染成正文，光标所在行是源码。失焦保存。
     */
    function BodyEditor(props) {
      return h(CodeEditor, {
        value: props.value,
        // 图片 widget 要用资料 id 拼 `/study-notes/assets/<id>/<文件>`
        materialId: props.materialId ?? '',
        onWiki: props.onWiki,
        onChange: props.onChange,
      })
    }

    /**
     * 行内 Markdown：卡片标题里可能是 `$|V_G|$` 这类公式，纯文本会露出美元符。
     * 复用同一个渲染模块（不引第二套），把 <p> 外壳去掉塞进 span。
     */
    function InlineMarkdown(props) {
      const text = typeof props.text === 'string' ? props.text : ''
      const [html, setHtml] = React.useState('')
      React.useEffect(() => {
        let alive = true
        if (text.trim() === '') {
          setHtml('')
          return () => {
            alive = false
          }
        }
        loadRenderer()
          .then((module) => {
            if (!alive) return
            const rendered = module.renderMarkdown(text)
            // 只留内联部分：去掉最外层 <p>...</p>
            setHtml(rendered.replace(/^<p>/, '').replace(/<\/p>\s*$/, ''))
          })
          .catch(() => {
            if (alive) setHtml(text)
          })
        return () => {
          alive = false
        }
      }, [text])
      return h('span', {
        className: props.className,
        dangerouslySetInnerHTML: { __html: html === '' ? text : html },
      })
    }

    /* ══════════════════════════════════════════════════════════════════════
     * PPTX 原样版式（t132）：按摄取层给的 shapes[].box 比例绝对定位画出来
     * ══════════════════════════════════════════════════════════════════════ */

    /** 所有几何尺寸都以 960px 设计稿为基准，用幻灯片自己的宽度等比换算。 */
    const PPTX_BASE_WIDTH = 960
    const PPTX_MIN_FONT_PX = 10

    function pptxFontSize(sizePt) {
      const pt = Number(sizePt)
      if (!Number.isFinite(pt) || pt <= 0) return 0
      // 1pt ≈ 1.333px；幻灯片宽度按 960 设计宽折算。
      return Math.max(PPTX_MIN_FONT_PX, Math.round(pt * 1.333))
    }

    function pptxLength(px) {
      return `${px * 100 / PPTX_BASE_WIDTH}cqi`
    }

    // 两个列表都按幻灯片内的 XML 顺序生成。图片部件名不是 URL；
    // 只在一一对应时使用本页已提取的图，缺图仍占原来的位置。
    function pptxShapes(page) {
      const shapes = Array.isArray(page?.shapes) ? page.shapes : []
      const images = page?.images
      if (!Array.isArray(images) || images.length !== shapes.filter(shape => shape.kind === 'picture').length) return shapes
      let index = 0
      return shapes.map(shape => {
        if (shape.kind !== 'picture') return shape
        const figure = images[index++]
        return shape.image && figure?.ok && figure.url ? { ...shape, figure } : shape
      })
    }

    // A missing layout placeholder can be reported as a zero-height box at
    // (0,0). Absolute positioning would stack every inherited text run there.
    function needsSlideFlow(shapes) {
      return shapes.some(({ box, kind, paragraphs }) =>
        (kind === 'picture' || paragraphs?.length) && (box?.approx || !(box?.w > 0 && box?.h > 0)))
    }

    /** 一个 shape：先按 role 决定字号/粗细，再按 level 缩进。 */
    function PptxShape(props) {
      const shape = props.shape ?? {}
      const box = shape.box ?? {}
      const style = props.flow ? {} : {
        position: 'absolute',
        left: `${(box.x ?? 0) * 100}%`,
        top: `${(box.y ?? 0) * 100}%`,
        width: `${(box.w ?? 0) * 100}%`,
        height: `${(box.h ?? 0) * 100}%`,
        // 文字允许溢出：PPT 里字被切比丑更糟。
        overflow: 'visible',
      }
      if (shape.kind === 'picture') {
        const figure = shape.figure
        if (!figure) return h('div', { className: 'missing', style }, props.missingLabel)
        return h('img', {
          src: figure.url, alt: figure.caption ?? '',
          'data-pptx-image': 'true',
          style: { ...style, objectFit: 'contain' },
        })
      }
      const paragraphs = Array.isArray(shape.paragraphs) ? shape.paragraphs : []
      const isTitle = shape.role === 'title'
      const isSub = shape.role === 'subTitle'
      if (paragraphs.length === 0) {
        if (props.flow) return null
        // 纯色/无文字形状：浅底方块，说明“这里有个形状”。
        return h('div', { 'data-pptx-box': 'true', style: { ...style, background: 'var(--sn-brand-soft)', opacity: 0.5, borderRadius: 4 } })
      }
      return h(
        'div',
        { 'data-pptx-shape': shape.role ?? 'body', style: { ...style, display: 'flex', flexDirection: 'column', gap: pptxLength(2) } },
        paragraphs.map((paragraph, index) => {
          const level = Number(paragraph?.level ?? 0)
          const runs = Array.isArray(paragraph?.runs) ? paragraph.runs : []
          const first = runs[0] ?? {}
          const px = pptxFontSize(first.sizePt) || (isTitle ? 28 : isSub ? 20 : 15)
          return h(
            'div',
            {
              key: index, 'data-search-block': true,
              style: {
                fontSize: props.flow ? undefined : pptxLength(px),
                lineHeight: props.flow ? 1.6 : 1.25,
                fontWeight: isTitle || first.bold === true ? 700 : 400,
                paddingLeft: pptxLength((isTitle ? 0 : 12) + level * 16),
                whiteSpace: 'pre-wrap',
                wordBreak: 'break-word',
              },
            },
            runs.length === 0 ? '' : runs.map((run, i) => h('span', { key: i, style: { fontWeight: run.bold === true ? 700 : undefined } }, String(run.text ?? ''))),
          )
        }),
      )
    }

    /** 一页原样：固定宽高比容器，里面绝对定位每个 shape。 */
    function PptxPage(props) {
      const { t } = useStudyText()
      const [page, setPage] = React.useState(undefined)
      React.useEffect(() => {
        let alive = true
        getJson(`/study-notes/material/${encodeURIComponent(props.materialId)}?page=${props.number}`)
          .then(payload => {
            if (!alive) return
            setPage(payload.page ?? payload.pages?.find(entry => Number(entry.index) === props.number) ?? null)
          })
          .catch(() => { if (alive) setPage(null) })
        return () => { alive = false }
      }, [props.materialId, props.number])
      const shapes = pptxShapes(page)
      const flow = needsSlideFlow(shapes)
      const aspect = Number(page?.size?.aspect) > 0 ? Number(page.size.aspect) : 16 / 9
      const pptxSearchRoot = React.useRef(null)
      const pptxSearchOverlay = React.useRef(null)
      React.useEffect(() => {
        const root = pptxSearchRoot.current, overlay = pptxSearchOverlay.current
        if (!root || !overlay || !props.search || !props.visible) return undefined
        let alive = true, resize
        import(WEB_ASSET_BASE + 'search-highlight.js').then(({ paintSearchHit }) => {
          if (!alive) return
          const paint = () => {
            const mark = paintSearchHit(root, overlay, props.search)
            props.onSearchLocated?.(mark !== null)
            return mark
          }
          paint()?.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' })
          resize = new ResizeObserver(paint); resize.observe(root)
        }).catch(() => { if (alive) props.onSearchLocated?.(false) })
        return () => { alive = false; resize?.disconnect(); overlay.replaceChildren() }
      }, [props.search, page, props.visible, props.onSearchLocated])

      const slide = page === undefined
        ? h('div', { className: 'sn-reader-loading', role: 'status' }, t('readerLoading'))
        : shapes.length === 0
        ? h('div', { 'data-pptx-empty': 'true', className: 'sn-pptx-empty' },
            h('div', null, t('slideNoLayout')),
            h('button', { type: 'button', className: 'sn-mini', 'data-pptx-fallback': 'true',
              onClick: () => props.onReflow?.() }, t('slideReadText')))
        : h('div', {
            ref: pptxSearchRoot, 'data-pptx-page': String(props.number),
            className: flow ? 'sn-pptx-sheet sn-pptx-flow' : 'sn-pptx-sheet',
            style: { maxWidth: `${PPTX_BASE_WIDTH}px`, aspectRatio: flow ? undefined : String(aspect) },
          },
          h('div', { ref: pptxSearchOverlay, className: 'sn-search-highlight', 'aria-hidden': true, style: { zIndex: 1 } }),
          shapes.map((shape, index) => h(PptxShape, { key: index, shape, flow, missingLabel: t('slideMissingImage') })))
      return h('div', { className: 'sn-pptx-stage' }, slide)
    }

    /* ══════════════════════════════════════════════════════════════════════
     * Reading tab — a frame around the Host-served reader page
     * ══════════════════════════════════════════════════════════════════════ */

    /** Where the reading tab was left: `{materialId, page}` (2026-11-08). */

    /** 「最近打开的笔记」：最多 8 条 id，最近的在前（2026-11-08 用户要 A+B）。 */
    const RECENT_NOTES_KEY = 'study-notes.notes.recent'
    const RECENT_NOTES_MAX = 8

    function readRecentNotes() {
      try {
        const raw = window.localStorage.getItem(RECENT_NOTES_KEY)
        const value = JSON.parse(raw ?? '[]')
        return Array.isArray(value) ? value.filter((id) => typeof id === 'string').slice(0, RECENT_NOTES_MAX) : []
      } catch {
        return []
      }
    }

    function pushRecentNote(noteId) {
      if (typeof noteId !== 'string' || noteId === '') return
      const next = [noteId, ...readRecentNotes().filter((id) => id !== noteId)].slice(0, RECENT_NOTES_MAX)
      try {
        window.localStorage.setItem(RECENT_NOTES_KEY, JSON.stringify(next))
      } catch {
        /* 私密模式写不进去就算了，不影响使用 */
      }
    }

    /**
     * The tab body is an iframe of our own page, so the gestures (text
     * selection, Alt+drag marquee) run **inside its own document** — the Host
     * page cannot see iframe events (README §5.6). The parent only receives
     * `postMessage` and renders the chip.
     */
    /**
     * 学习模式开关（t63）：按**本会话**存，关掉时注入为空（普通对话零影响）。
     *
     * 这里只做「开/关 + 学科 + 一行读数」，数字全部来自 Host 的
     * `/study-notes/study-mode`（字数 / 是否截断 / 截断到第几行），界面不自己算。
     */
    function StudyModeBar(props) {
      const { t } = useStudyText()
      const sessionId = typeof props.sessionId === 'string' ? props.sessionId : ''
      const [state, setState] = React.useState(null)
      const [busy, setBusy] = React.useState(false)
      const [error, setError] = React.useState('')

      const load = React.useCallback(async () => {
        if (sessionId === '') return
        try {
          const data = await getJson(`/study-notes/study-mode?session=${encodeURIComponent(sessionId)}`)
          setState(data)
          setError('')
        } catch (failure) {
          setError(String(failure?.message ?? failure))
        }
      }, [sessionId])

      React.useEffect(() => {
        load()
      }, [load])

      const save = async (patch) => {
        if (sessionId === '' || busy) return
        setBusy(true)
        try {
          const data = await sendJson('/study-notes/study-mode', 'PUT', { sessionId, ...patch })
          setState((current) => ({ ...(current ?? {}), ...data }))
          setError('')
        } catch (failure) {
          setError(String(failure?.message ?? failure))
        } finally {
          setBusy(false)
        }
      }

      if (sessionId === '') return null
      const studyMode = state?.mode ?? { enabled: false, subject: 'general' }
      const subjects = Array.isArray(state?.subjects) ? state.subjects : []
      const injection = state?.injection ?? null
      const status = injection === null ? t('studyPending')
        : !studyMode.enabled ? t('studyOff')
        : injection.truncated ? t('studyTruncated', injection.chars, injection.cutAt, injection.cutLine)
        : t('studyChars', injection.chars)

      return h('div', { className: 'sn-study-bar' },
        h('button', {
          type: 'button', className: 'sn-study-switch', disabled: busy || (!state && !error),
          'aria-pressed': studyMode.enabled, title: t('studyThisSession'),
          onClick: () => save({ enabled: !studyMode.enabled }),
        }, t('studyMode')),
        h('label', null, t('studySubject'),
          h('select', {
            value: studyMode.subject,
            disabled: busy || subjects.length === 0,
            onChange: event => save({ subject: event.target.value }),
          }, subjects.map(subject => h('option', { key: subject.id, value: subject.id }, subject.label))),
        ),
        h('span', { className: 'sn-muted', role: 'status' }, status),
        error ? h('span', { className: 'sn-error', role: 'alert' }, error) : null,
      )
    }

    function MaterialSearch({ materialId, onNavigate, locationFailed }) {
      const { t } = useStudyText()
      const [materialQuery, setMaterialQuery] = React.useState('')
      const [materialResult, setMaterialResult] = React.useState(null)
      const queryInput = React.useRef(null)
      const materialRequest = React.useRef(0)
      React.useEffect(() => () => { materialRequest.current += 1 }, [])
      const editQuery = value => {
        materialRequest.current += 1
        setMaterialQuery(value)
        setMaterialResult(null)
        onNavigate(null)
      }
      const move = delta => {
        if (materialResult?.status !== 'ready' || !materialResult.hits.length) return
        const index = (materialResult.index + delta + materialResult.hits.length) % materialResult.hits.length
        setMaterialResult({ ...materialResult, index })
        onNavigate({ ...materialResult.hits[index], query: materialResult.query })
      }
      const search = async event => {
        event.preventDefault()
        const query = materialQuery.trim()
        if (materialResult?.status === 'loading') return
        if (materialResult?.status === 'ready' && materialResult.query === query) { move(1); return }
        const request = ++materialRequest.current
        if (!query) { setMaterialResult(null); return }
        setMaterialResult({ status: 'loading' })
        try {
          const result = await getJson(`/study-notes/material/${encodeURIComponent(materialId)}?search=${encodeURIComponent(query)}`)
          if (request !== materialRequest.current) return
          if (result.ok !== true || result.materialId !== materialId) throw new Error('Invalid material search response')
          setMaterialResult({ ...result, query, status: 'ready', index: 0 })
          if (result.hits.length) onNavigate({ ...result.hits[0], query })
        } catch {
          if (request === materialRequest.current) setMaterialResult({ status: 'error' })
        }
      }
      const status = materialResult?.status
      const hits = status === 'ready' ? materialResult.hits : []
      const current = hits[materialResult?.index]
      const message = status === 'loading' ? t('materialSearching')
        : status === 'error' ? t('materialSearchFailed')
        : status === 'ready' && materialResult.textAvailable === false ? t('materialNoText')
        : locationFailed && current ? t('materialSearchUnlocated') : ''
      const count = status === 'ready' ? `${hits.length ? materialResult.index + 1 : 0} / ${hits.length}` : ''
      return h('section', { className: 'sn-material-search', 'data-material-search': materialId, 'aria-label': t('materialSearch') },
        h('form', { onSubmit: search },
          h('button', { type: 'submit', disabled: !materialQuery.trim() || status === 'loading', title: t('materialSearchGo'),
            'aria-label': t('materialSearchGo') }, readerIcon('M17 10a7 7 0 1 1-14 0a7 7 0 1 1 14 0M15 15l6 6')),
          h('input', { ref: queryInput, type: 'search', className: 'sn-input', value: materialQuery, placeholder: t('materialSearch'),
            'aria-label': t('materialSearch'), title: t('materialSearchCase'), onChange: event => editQuery(event.target.value),
            onKeyDown: event => { if (event.key === 'Enter' && event.shiftKey) { event.preventDefault(); move(-1) } } }),
          h('span', { role: 'status', className: 'sn-search-count sn-muted', 'data-search-current': current ? materialResult.index : undefined,
            title: hits.length ? t('materialSearchCount', materialResult.index + 1, hits.length) : status === 'ready' ? t('materialSearchEmpty') : t('materialSearchCase'),
            'aria-label': hits.length ? t('materialSearchCount', materialResult.index + 1, hits.length) : status === 'ready' ? t('materialSearchEmpty') : undefined }, count),
          h('button', { type: 'button', 'data-search-previous': true, disabled: !hits.length, onClick: () => move(-1), title: t('materialSearchPrevious'), 'aria-label': t('materialSearchPrevious') }, readerIcon('M5 15l7-7 7 7')),
          h('button', { type: 'button', 'data-search-next': true, disabled: !hits.length, onClick: () => move(1), title: t('materialSearchNext'), 'aria-label': t('materialSearchNext') }, readerIcon('M5 9l7 7 7-7')),
          materialQuery ? h('button', { type: 'button', title: t('clear'), 'aria-label': t('clear'),
            onClick: () => { editQuery(''); queryInput.current?.focus() } }, readerIcon('M6 6l12 12M6 18L18 6')) : null),
        message ? h('div', { role: 'status', className: 'sn-search-message sn-muted' }, message) : null)
    }

    function readerIcon(d) {
      return h('svg', { viewBox: '0 0 24 24', width: 16, height: 16, fill: 'none', stroke: 'currentColor',
        strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true }, h('path', { d }))
    }

    let readerMetadataFlight = null
    async function loadReaderMaterial(id) {
      readerMetadataFlight ??= getJson('/study-notes/material').finally(() => { readerMetadataFlight = null })
      const list = await readerMetadataFlight
      const material = list.materials?.find(row => row.id === id)
      // 列表已有格式。PPTX 只请求当前页，重排视图由 iframe 自己取正文。
      if (material?.format) return { material }
      return getJson(`/study-notes/material/${encodeURIComponent(id)}`)
    }

    function ReaderTab(props) {
      const sessionId = props.scope?.sessionId
      const frameRef = React.useRef(null)
      const boundMaterial = props.tab?.meta?.materialId ?? null
      const boundPage = props.tab?.meta?.page ?? null
      const navigationId = props.tab?.meta?.navigationId ?? 0
      const initialTarget = () => ({
        materialId: boundMaterial,
        requestedPage: boundPage,
        page: boundPage ?? readerTabs.readPosition(window.localStorage, sessionId, boundMaterial)?.page ?? null,
        revision: navigationId,
        excerpt: props.tab?.meta?.excerpt ?? null,
        search: null, searchLocated: null,
      })
      const [target, setTarget] = React.useState(initialTarget)
      const searchNavigation = React.useRef(0)
      const navigateSearch = hit => {
        if (hit === null) { setTarget(current => ({ ...current, search: null, searchLocated: null })); return }
        if (!Number.isInteger(hit.page) || hit.page < 1 || !Number.isInteger(hit.occurrence) || hit.occurrence < 0) return
        setTarget(current => ({ ...current, page: hit.page, excerpt: null, search: hit, searchLocated: null,
          revision: `search:${++searchNavigation.current}` }))
      }
      React.useEffect(() => { setTarget(initialTarget()) }, [boundMaterial, boundPage, navigationId, sessionId])
      const rememberPage = React.useCallback((page) => {
        readerTabs.savePosition(window.localStorage, sessionId, boundMaterial, { page })
      }, [sessionId, boundMaterial])
      // The frame address is built from three things: the book to show (which
      // only changes on this tab's navigation), and the **session id** —
      // the page reads its token usage for exactly that session, so switching
      // sessions must reload the frame rather than leave a stale number.
      const params = new URLSearchParams()
      if (target.materialId) params.set('material', target.materialId)
      // Only an explicit navigation overrides the reflow reader's saved scroll position.
      if (target.requestedPage) params.set('page', String(target.requestedPage))
      if (sessionId) params.set('session', sessionId)
      const serialized = params.toString()
      const reflowSrc = `${READER_PATH}${serialized === '' ? '' : `?${serialized}`}`

      // Only a PPTX without usable layout data needs the text-reader fallback.
      const [pptxTextView, setPptxTextView] = React.useState(false)
      const [material, setMaterial] = React.useState(null)

      React.useEffect(() => {
        const id = target.materialId
        if (!id) {
          setMaterial(null)
          setPptxTextView(false)
          return
        }
        let alive = true
        loadReaderMaterial(id)
          .then((payload) => {
            if (!alive) return
            const kind = String(payload?.material?.format ?? '').toLowerCase()
            setMaterial({ id, format: kind, title: payload?.material?.title ?? '' })
            setPptxTextView(false)
          })
          .catch(() => {
            if (!alive) return
            // Unknown format must not strand the reader on a blank frame.
            setMaterial({ id, format: '', title: '' })
            setPptxTextView(false)
          })
        return () => {
          alive = false
        }
      }, [target.materialId])

      const loadingMaterial = target.materialId !== null && material?.id !== target.materialId
      const format = material?.id === target.materialId ? material?.format : ''
      const isPdf = format === 'pdf'
      const isPptx = format === 'pptx'
      const excerpt = target.excerpt?.sessionId === sessionId ? target.excerpt : null
      const onSearchLocated = React.useCallback(ok => {
        setTarget(current => current.search === target.search && current.searchLocated !== ok
          ? { ...current, searchLocated: ok } : current)
      }, [target.search])
      const sendSearchToFrame = React.useCallback(() => {
        frameRef.current?.contentWindow?.postMessage({ source: 'study-notes-host', type: 'search',
          materialId: boundMaterial, sessionId, hit: target.search, revision: target.revision }, window.location.origin)
      }, [boundMaterial, sessionId, target.search, target.revision])
      React.useEffect(() => { if (props.visible !== false) sendSearchToFrame() }, [sendSearchToFrame, pptxTextView, props.visible])
      const originalSrc =
        target.materialId && isPdf
          ? `/study-notes/material/${encodeURIComponent(target.materialId)}/file`
          : ''

      React.useEffect(() => {
        if (props.visible === true) store.setActive('reader')
      }, [props.visible])

      // Publish the context this tab received: it is the one that can reach
      // `sessions` / `conversation` (the plugin ctx and the dock's injection
      // scope both throw "cannot get property without inject").
      React.useEffect(() => {
        store.registerServiceCtx(props.ctx)
      }, [props.ctx])

      React.useEffect(() => {
        // A monotonic id, not a random one: the client half must stay
        // deterministic, and ui-contract.test.js asserts this file contains no
        // randomness at all.
        frameSeq += 1
        const id = `${TAB.reader}:${frameSeq}`
        store.registerFrame(id, (payload) => {
          const frame = frameRef.current
          if (frame !== null && frame.contentWindow) frame.contentWindow.postMessage(payload, window.location.origin)
        })
        return () => store.registerFrame(id, null)
      }, [])

      React.useEffect(() => {
        /**
         * The framed reader posts excerpts into the composer queue. Check the
         * sender to keep events isolated between concurrently open readers.
         */
        function onMessage(event) {
          if (event.origin !== window.location.origin) return
          // Only this tab's own iframe may speak for this tab. Without this
          // guard every mounted reader tab reacted to every other tab's
          // selection (two reader tabs → the same draft written twice, and the
          // reply landing in the wrong frame).
          if (event.source !== frameRef.current?.contentWindow) return
          const data = event.data
          if (!data || data.source !== 'study-notes-reader') return
          if (data.type === 'search-result') {
            setTarget(current => data.materialId === boundMaterial && data.revision === current.revision
              ? { ...current, searchLocated: data.ok === true } : current)
            return
          }
          if (data.type === 'open-material') {
            if (props.visible !== false) openReader(sessionId, { materialId: data.materialId, title: data.title })
            return
          }
          if (data.type === 'clear') {
            // Only the page's *selection* went away. The accumulated segments
            // stay: see segmentsAfterSelectionClear (t77 「芯片消失」 bug).
            segmentsAfterSelectionClear(store.getSnapshot().reader.segments)
            return
          }
          if (data.type !== 'segment') return
          const entry = {
            text: typeof data.text === 'string' ? data.text : '',
            title: typeof data.title === 'string' ? data.title : '',
            materialId: typeof data.materialId === 'string' ? data.materialId : null,
            page: data.page == null ? null : Number(data.page),
            pageEnd: data.pageEnd == null ? null : Number(data.pageEnd),
            paraStart: Number.isFinite(Number(data.paraStart)) ? Number(data.paraStart) : null,
            paraEnd: Number.isFinite(Number(data.paraEnd)) ? Number(data.paraEnd) : null,
            blocks: Number(data.blocks ?? 1),
            images: Number(data.images ?? 0),
            refs: Array.isArray(data.refs) ? data.refs : [],
          }
          if (entry.text.trim() === '' && entry.images === 0) return
          // Accumulate — a second selection is a **new** chip, not a
          // replacement. There is no cap: the page only needs the running count
          // (it shows 「当前 N 段」 when the list gets long).
          const added = store.addReaderSegment(entry)
          try {
            event.source?.postMessage(
              {
                source: 'study-notes-host',
                type: 'segment-result',
                ok: true,
                count: added.count,
              },
              window.location.origin,
            )
          } catch (error) {
            console.error('[study-notes] could not answer the reader frame', error)
          }
        }
        window.addEventListener('message', onMessage)
        return () => window.removeEventListener('message', onMessage)
      }, [props.ctx, sessionId, props.visible, boundMaterial])

      return h(
        'div',
        { className: 'sn-root sn-reader' },
        h(Styles),
        h(StudyModeBar, { sessionId }),
        isPptx && !pptxTextView
          ? h(PptxPage, {
              key: `pptx-${target.materialId}-${target.page ?? 1}`,
              number: Number(target.page) || 1, materialId: target.materialId,
              search: target.search, onSearchLocated, visible: props.visible !== false,
              onReflow: () => setPptxTextView(true),
            })
          : isPdf
          ? h(PdfViewer, {
              key: originalSrc,
              url: originalSrc,
              page: target.page ?? 1,
              excerpt, search: target.search, onSearchLocated,
              navigationId: target.revision,
              onPosition: rememberPage,
              visible: props.visible !== false,
              onSelect: ({ text, page }) => store.addReaderSegment({
                text, title: material.title, materialId: target.materialId, page, pageEnd: page,
                paraStart: null, paraEnd: null, blocks: 1, images: 0, refs: [],
              }),
            })
          : loadingMaterial ? null : h('iframe', {
          key: navigationId,
          onLoad: sendSearchToFrame,
          ref: frameRef,
          src: reflowSrc,
          title: '学习笔记 · 阅读',
          // Same origin keeps `postMessage` checkable in both directions and
          // leaves every DOM API (Selection, pointer events,
          // caretRangeFromPoint, getClientRects) available inside the frame.
          // No top-navigation, no popups, no downloads.
          sandbox: 'allow-same-origin allow-scripts',
          style: { width: '100%', height: '100%', border: '0', display: 'block', background: 'transparent', flex: '1 1 auto', minHeight: 0 },
        }),
        boundMaterial ? h(MaterialSearch, { key: JSON.stringify([sessionId, boundMaterial]), materialId: boundMaterial, onNavigate: navigateSearch, locationFailed: target.searchLocated === false }) : null,
      )
    }

    /* ══════════════════════════════════════════════════════════════════════
     * Notes tab — list, editor, figures, quizzes, templates
     * ══════════════════════════════════════════════════════════════════════ */

    // #region dimension-label
    /**
     * 图谱维度按钮的文案（t105）：**「维度词：数据给的名字」**。
     *
     * 维度词只有四个固定界面词（知识点 / 资料 / 章节 / 顺序），作用是让「资料」和
     * 「章节」两个按钮不再都显示成书名（同一个名字出现两次，看不出区别）。
     * **名字仍来自数据**（Host 的 `dimensionLabels`），这里只是前缀，不是数据来源。
     */
    const DIMENSION_PREFIX = { tag: '知识点', material: '资料', chapter: '章节', order: '顺序' }

    /** @param {string} entry @param {any} labels @returns {string} */
    function dimensionButtonLabel(entry, labels) {
      const prefix = DIMENSION_PREFIX[entry]
      const name = labels?.[entry]?.text ?? '未分组'
      return prefix === undefined ? name : `${prefix}：${name}`
    }
    // #endregion dimension-label

    function NotesTab(props) {
      const { t } = useStudyText()
      useDefaultTabTitle(props, props.tab?.id === TAB.notes ? t('notes') : null)
      const sessionId = props.scope?.sessionId
      const state = React.useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
      // 这个标签页绑定了某张笔记（openTab 时写进 meta）就直接打开它，可多开。
      const [selectedId, setSelectedId] = React.useState(() => {
        const bound = props.tab?.meta?.noteId
        return typeof bound === 'string' && bound !== '' ? bound : null
      })
      const [detail, setDetail] = React.useState(null)
      const detailPanel = React.useRef(null)
      const noteRequest = React.useRef(0)
      const [draft, setDraft] = React.useState({ title: '', body: '', tags: '' })
      const [busy, setBusy] = React.useState(false)
      const [error, setError] = React.useState('')
      const [flash, setFlash] = React.useState('')
      const [pickedIds, setPickedIds] = React.useState([])
      /** 'hide' (default) / 'all' / 'only' — where archived notes show up. */
      const [archiveMode, setArchiveMode] = React.useState('hide')
      // 「全部笔记 / 最近打开」——与归档下拉同一行，不另开区块（2026-11-08）。
      const [viewMode, setViewMode] = React.useState('all')
      // 手风琴：按 tag 根分组，同时只展开一组；默认全折叠（2026-11-08 用户选定）。
      const [openRoot, setOpenRoot] = React.useState(null)
      const [recentIds, setRecentIds] = React.useState(() => readRecentNotes())
      /** The one destructive action waiting for its second click. */
      const [pendingAction, setPendingAction] = React.useState(null)

      React.useEffect(() => {
        if (props.visible === true) store.setActive('graph')
      }, [props.visible])

      // The list reads a **server page**: typing a query asks the Host, and the
      // numbers on screen are the Host's (`total / returned / truncated`). No
      // 500-row local copy is consulted, so a note past the 500th row is still
      // findable from the panel.
      const [page, setPage] = React.useState(null)
      const [pagePending, setPagePending] = React.useState(false)
      const searchText = state.search.text
      React.useEffect(() => {
        let cancelled = false
        setPagePending(true)
        // A short debounce: one request per pause, not one per keystroke.
        const timer = setTimeout(() => {
          getJson(searchNotesUrl({ query: searchText, limit: 100 }))
            .then((data) => {
              if (cancelled) return
              setPage(data)
              setError('')
            })
            .catch((problem) => {
              if (!cancelled) setError(String(problem.message ?? problem))
            })
            .finally(() => {
              if (!cancelled) setPagePending(false)
            })
        }, searchText.trim() === '' ? 0 : 220)
        return () => {
          cancelled = true
          clearTimeout(timer)
        }
      }, [searchText, state.notesVersion])

      const notes = Array.isArray(page?.notes) ? page.notes : []
      // The archive marker is a tag, so that one filter stays local (disclosed
      // in the header line); everything else — matching, counting — is the Host's.
      const visibleIds = new Set(
        filterArchived(
          notes,
          archiveMode,
        ).map((note) => note.id),
      )

      /**
       * Add or remove the archive tag. One PUT — the same route the editor uses
       * for tags — so the change is persisted and reversible.
       *
       * @param {{ id: string, title: string, tags?: string[] }} note
       * @param {boolean} archived
       */
      const setArchived = React.useCallback(async (note, archived) => {
        const tags = (Array.isArray(note.tags) ? note.tags : []).filter((tag) => tag !== ARCHIVE_TAG)
        if (archived) tags.push(ARCHIVE_TAG)
        setBusy(true)
        try {
          await sendJson(`/study-notes/note/${encodeURIComponent(note.id)}`, 'PUT', {
            tags,
          })
          setFlash(archived ? `已归档「${note.title}」· 在「只有归档」里可以恢复` : `已恢复「${note.title}」`)
          setPendingAction(null)
          store.bumpNotes()
        } catch (problem) {
          setError(String(problem.message ?? problem))
        } finally {
          setBusy(false)
        }
      }, [])

      /** The irreversible one: only reachable from the archive list. */
      const purge = React.useCallback(async (note) => {
        setBusy(true)
        try {
          await sendJson(`/study-notes/note/${encodeURIComponent(note.id)}`, 'DELETE')
          setFlash(`已彻底删除「${note.title}」· 这一张不能恢复`)
          setPendingAction(null)
          if (selectedId === note.id) setSelectedId(null)
          store.bumpNotes()
        } catch (problem) {
          setError(String(problem.message ?? problem))
        } finally {
          setBusy(false)
        }
      }, [selectedId])

      /**
       * 「选一个」: write the chosen group tag back and drop the note's other group
       * tags, through the same PUT the editor uses. The user picks — the panel
       * only carries the click.
       */
      const pickOneTag = React.useCallback(async (noteId, tag, candidates) => {
        const note = (state.notesIndex ?? []).find((entry) => entry.id === noteId)
        if (note === undefined) return
        setTagBusy(true)
        try {
          const others = new Set(candidates.filter((entry) => entry !== tag))
          const tags = (Array.isArray(note.tags) ? note.tags : []).filter((entry) => !others.has(entry))
          await sendJson(`/study-notes/note/${encodeURIComponent(noteId)}`, 'PUT', {
            tags: [...new Set([...tags, tag])],
          })
          setFlash(`已把「${note.title}」归到「${tag}」`)
          store.bumpNotes()
        } catch (problem) {
          setError(String(problem.message ?? problem))
        } finally {
          setTagBusy(false)
        }
      }, [state.notesIndex])

      const applyNoteDetail = React.useCallback((data, submitted) => {
        setDetail(data)
        setDraft((current) => {
          const { title, body, tags } = data.note
          const next = { title, body, tags: (tags ?? []).join('、') }
          // 只回填提交后未改动的字段。保留服务端对标签等内容的规范化。
          if (submitted) {
            for (const key of Object.keys(next)) {
              if (current[key] !== submitted[key]) next[key] = current[key]
            }
          }
          return next
        })
      }, [])

      const openNote = React.useCallback(
        async (noteId) => {
          const request = ++noteRequest.current
          setFlash('')
          setSelectedId(noteId)
          pushRecentNote(noteId)
          try {
            const data = await getJson(`/study-notes/note/${encodeURIComponent(noteId)}?format=json`)
            if (noteRequest.current !== request) return
            applyNoteDetail(data)
            setError('')
          } catch (problem) {
            if (noteRequest.current !== request) return
            setError(String(problem.message ?? problem))
            setDetail(null)
          }
        },
        [applyNoteDetail],
      )

      const currentNote = detail?.note
      const currentNoteId = currentNote?.id === selectedId ? selectedId : null
      const dirty = Boolean(currentNote && (draft.title !== currentNote.title || draft.body !== currentNote.body
        || draft.tags !== (currentNote.tags ?? []).join('、')))
      const noteSync = React.useRef(null)
      noteSync.current = { noteId: currentNoteId, rev: currentNote?.rev, dirty, busy }
      React.useEffect(() => {
        if (!props.visible || !sessionId || !currentNoteId) return undefined
        const viewId = Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-')
        const publish = (noteId) => sendJson('/study-notes/note-context', 'POST', { sessionId, viewId, noteId })
        let stopped = false
        let timer
        let pending
        const canRefresh = (rev) => {
          const current = noteSync.current
          const focused = document.activeElement
          const editing = detailPanel.current?.contains(focused)
            && focused?.matches('input, textarea, [contenteditable="true"]')
          return !stopped && current.noteId === currentNoteId && rev > current.rev
            && !current.dirty && !current.busy && !editing
        }
        const poll = () => {
          pending = (async () => {
            try {
              const { rev } = await publish(currentNoteId)
              if (!canRefresh(rev)) return
              const data = await getJson(`/study-notes/note/${encodeURIComponent(currentNoteId)}?format=json&refresh=1`)
              if (!canRefresh(data.note.rev)) return
              applyNoteDetail(data)
              store.bumpNotes()
            } catch {
              // A transient request failure leaves the current draft intact.
            } finally {
              if (!stopped) timer = window.setTimeout(poll, 2000)
            }
          })()
        }
        poll()
        return () => {
          stopped = true
          window.clearTimeout(timer)
          // Clear after the last publication so an in-flight request cannot
          // make a closed panel current again.
          pending.then(() => publish(null)).catch(() => {})
        }
      }, [props.visible, sessionId, currentNoteId, applyNoteDetail])

      // 图谱可以要求「打开某张笔记」，但**每个请求只处理一次**。
      // 以前按 selectedId 判重：用户按「← 返回列表」把 selectedId 清成 null 后，
      // 这个 effect 又重跑一次、把同一张笔记弹回来 —— 就是「按了返回又弹回同一张」
      // （2026-11-09 用户实测）。改用「处理过的请求」记录，新开/关闭标签也不会误触发。
      const handledFocusRef = React.useRef(null)
      React.useEffect(() => {
        const focus = state.notesFocus
        if (typeof focus !== 'string' || focus === '') return
        if (handledFocusRef.current === focus) return
        handledFocusRef.current = focus
        openNote(focus)
        // 请求已消费：清掉全局标记，避免新开/复用的标签再吃一遍过期请求
        // （2026-11-09：关掉窗口后再开新窗口，会莫名停在那张旧笔记上）。
        store.requestNote(null)
      }, [state.notesFocus, openNote, store])

      // 「返回列表」时把当前请求标记为已处理，避免被同一条请求再打开。
      const backToList = React.useCallback(() => {
        noteRequest.current += 1
        setFlash('')
        handledFocusRef.current = typeof state.notesFocus === 'string' ? state.notesFocus : null
        setSelectedId(null)
        setDetail(null)
      }, [state.notesFocus])

      // openTab 打到已存在的 notes 标签时，宿主只聚焦 + navigate（native 侧
      // definition.multiple 不是 true，同 kind 永远落回同一个标签，2026-11-08
      // 实机实锤：openTab 成功返回但一个不新建的 DOM 都没多）。navigate 会把新
      // meta 推进 props.tab.meta——所以绑定的 noteId 变了要主动打开那张，否则
      // 正文 [[别的笔记]] 点了像没反应。
      const boundNoteId = props.tab?.meta?.noteId
      // `req` 是打开请求的序号：同一张笔记再点一次（meta.noteId 没变）也要重新打开。
      // 只比 noteId 的话，第二次点击会被判成「没变化」而不响应（2026-11-09 实测）。
      const boundReq = props.tab?.meta?.req
      const sidebarRequestId = typeof boundReq === 'string' && boundReq.startsWith('open-note:')
        ? boundReq.slice('open-note:'.length)
        : null
      const lastBoundRef = React.useRef(null)
      React.useEffect(() => {
        if (typeof boundNoteId !== 'string' || boundNoteId === '') return
        const token = `${boundNoteId}#${String(boundReq ?? '')}`
        if (lastBoundRef.current === token) return
        lastBoundRef.current = token
        if (sidebarRequestId) {
          if (currentNoteId === boundNoteId) return
          if (dirty || busy) {
            sendJson('/study-notes/sidebar-command', 'POST', {
              sessionId, id: sidebarRequestId, noteId: boundNoteId, blocked: true,
            }).catch(() => {})
            return
          }
        }
        openNote(boundNoteId)
      }, [boundNoteId, boundReq, sidebarRequestId, currentNoteId, dirty, busy, openNote, sessionId])

      React.useEffect(() => {
        if (!props.visible || !sidebarRequestId || !currentNoteId || currentNoteId !== boundNoteId) return
        sendJson('/study-notes/sidebar-command', 'POST', {
          sessionId, id: sidebarRequestId, noteId: currentNoteId,
        }).catch(() => {})
      }, [props.visible, sidebarRequestId, currentNoteId, boundNoteId, sessionId])

      // 标签标题跟着内容走：打开了哪张笔记，标签名就是哪张（宿主复用标签时
      // 不会替我们改标题，navigate 只 patch meta，2026-11-08 读宿主源码确认）。
      React.useEffect(() => {
        const sidebar = props.ctx?.betterSidebar
        const tabId = props.tab?.id
        if (typeof sidebar?.updateTab !== 'function' || typeof tabId !== 'string' || tabId === '') return
        const title = detail?.note?.title
        sidebar.updateTab(tabId, { title: typeof title === 'string' && title !== '' ? title : t('notes') }, sessionId)
      }, [detail?.note?.title, props.tab?.id, props.ctx, sessionId, t])

      // 笔记正文的 [[…]]：笔记名开新标签、P.x 切到资料页。必须定义在 NotesTab
      // 作用域（state / setError / openNote / sessionId 都在这里）——原先内联在
      // NoteDetail 里，那三个名字都不在它的作用域，一点击就是
      // ReferenceError: state is not defined（2026-11-08 真机 console 实锤）。
      const onWikiBody = React.useCallback(
        async (target) => {
          const raw = String(target ?? '').trim()
          if (raw === '') return
          const parsed = parseWikiTarget(raw)
          if (parsed.kind === 'page') {
            setError(await openNoteSource(sessionId, detail?.note, parsed, raw, t('reader')))
            return
          }
          const openHit = (list) => {
            const hit = (list ?? []).find((entry) => entry.title === raw)
            if (hit === undefined) {
              setError(`还没有这张：${raw}`)
              return
            }
            setError('')
            const sidebar = props.ctx?.betterSidebar
            if (typeof sidebar?.openTab === 'function') {
              try {
                openSidebarNote(sidebar, sessionId, hit.id, hit.title)
                return
              } catch {
                /* 落到本页切换 */
              }
            }
            openNote(hit.id)
          }
          // 不走本地 notesIndex（t69 契约：笔记页不碰那份 500 条上限的索引，
          // 上限之外的笔记也要能跳到）——问 Host 要查询页，再在里面找逐字同名的那张。
          getJson(searchNotesUrl({ query: raw, limit: 100 }))
            .then((data) => openHit(Array.isArray(data?.notes) ? data.notes : []))
            .catch(() => openHit([]))
        },
        [detail, sessionId, openNote, props.ctx, t],
      )

      async function save() {
        const note = detail?.note
        if (note === undefined || busy) return
        const request = noteRequest.current
        setBusy(true)
        setError('')
        try {
          const patch = { rev: note.rev }
          if (draft.title !== note.title) patch.title = draft.title
          if (draft.tags !== (note.tags ?? []).join('、')) {
            patch.tags = draft.tags.split(/[、,，\s]+/).map((tag) => tag.trim()).filter(Boolean)
          }
          if (draft.body !== note.body) patch.body = draft.body
          const { note: saved } = await sendJson(`/study-notes/note/${encodeURIComponent(note.id)}`, 'PUT', patch)
          // PUT 返回最新正文与版本。沿用详情里的来源标题、页码等，只更新可编辑字段。
          if (request === noteRequest.current) {
            const { title, tags, body, rev } = saved
            applyNoteDetail({ ...detail, note: { ...note, title, tags, body, rev } }, draft)
            setFlash(t('noteSaved'))
          }
          store.bumpNotes()
        } catch (problem) {
          if (request === noteRequest.current) setError(String(problem.message ?? problem))
        } finally {
          setBusy(false)
        }
      }

      function togglePicked(note) {
        const next = pickedIds.includes(note.id)
          ? pickedIds.filter((id) => id !== note.id)
          : [...pickedIds, note.id]
        setPickedIds(next)
        const picked = notes.filter((entry) => next.includes(entry.id))
        store.setGraphSelection(next, picked)
        if (next.length === 0) {
          sendJson('/study-notes/graph-selection', 'DELETE').catch(() => {})
        } else {
          sendJson('/study-notes/graph-selection', 'POST', {
            noteIds: next,
            notes: picked.map((entry) => ({ id: entry.id, title: entry.title, page: entry.source?.page ?? null })),
          }).catch(() => {})
        }
      }

      function sendPicked() {
        const picked = notes.filter((entry) => pickedIds.includes(entry.id))
        if (picked.length === 0) return
        const draft = writeDraft(props.ctx, sessionId, graphPrompt({
          noteIds: picked.map((entry) => entry.id),
          titles: picked.map((entry) => entry.title),
          count: picked.length,
        }))
        setFlash(
          draft.ok === true
            ? `已把 ${picked.length} 张笔记写进输入框`
            : `没能写进输入框（${draft.detail ?? draft.reason}）：勾选仍有效，可逐张「打开」查看`,
        )
      }

      // 详情页独立成视图：打开笔记后列表与筛选让位（用户 2026-11-08）。
      const detailView = detail === null ? null : h(NoteDetail, {
        key: detail.note.id, detail, draft, setDraft, onWikiBody,
        onOpenPart: async (part) => setError(await openNoteSource(
          sessionId, detail.note, part, `P.${part.page}`, t('reader'),
        )),
      })

      if (detailView !== null) {
        return h(
          'div',
          { ref: detailPanel, className: 'sn-root', style: { height: '100%', display: 'flex', flexDirection: 'column', minHeight: 0 } },
          h(Styles),
          h(
            'div',
            { className: 'sn-toolbar sn-note-toolbar' },
            h('div', { className: 'sn-row' },
              h('button', { type: 'button', className: 'sn-btn sn-note-back', onClick: backToList }, t('backToNotes')),
              flash && !dirty && !error ? h('span', { role: 'status', className: 'sn-muted' }, flash) : null,
              h('button', { type: 'button', className: 'sn-btn', 'data-note-save': '',
                disabled: busy || !dirty, onClick: save }, t('saveNote')),
            ),
            error ? h('div', { role: 'alert', className: 'sn-error' }, error) : null,
          ),
          h('div', { className: 'sn-scroll', style: { flex: '1 1 auto' } }, h('div', { className: 'sn-note-paper' }, detailView)),
        )
      }

      // 可见笔记 → 按 tag 根分组（`凝聚态/电子状态` → `凝聚态`），无 tag 进「未分组」。
      const visibleNotes = filterArchived(
        notes.filter((note) => visibleIds.has(note.id)),
        archiveMode,
      )
      const noteGroups = (() => {
        const groups = new Map()
        for (const note of visibleNotes) {
          const tag = (note.tags ?? []).find((entry) => typeof entry === 'string' && entry !== ARCHIVE_TAG) ?? ''
          const root = tag === '' ? '未分组' : String(tag).split('/')[0]
          if (!groups.has(root)) groups.set(root, [])
          groups.get(root).push(note)
        }
        return [...groups.entries()]
          .map(([root, items]) => ({ root, items }))
          .sort((a, b) => b.items.length - a.items.length || a.root.localeCompare(b.root))
      })()

      return h(
        'div',
        { className: 'sn-root', style: { height: '100%', display: 'flex', flexDirection: 'column', minHeight: 0 } },
        h(Styles),
        h(
          'div',
          { className: 'sn-toolbar' },
          h(
            'div',
            { className: 'sn-row' },
            h('strong', { style: { fontSize: 13 } }, '笔记'),
            h('span', { className: 'sn-muted' }, `${notes.length} 张`),
            h('span', { style: { marginLeft: 'auto' } }),
            h('button', { type: 'button', className: 'sn-btn', onClick: () => store.refreshNotes(), disabled: busy }, '刷新'),
          ),
          h(
            'div',
            { className: 'sn-muted', style: { marginTop: 4 } },
            '勾选多张 → 图谱选区（芯片「选中：N 张笔记」）；点标题 → 编辑这张',
          ),
        ),
        h(
          'div',
          { className: 'sn-scroll', style: { flex: '1 1 auto' } },
          h(
            'div',
            { className: 'sn-pad' },
            error !== '' ? h('div', { className: 'sn-error' }, error) : null,
            flash !== '' ? h('div', { className: 'sn-muted', style: { marginBottom: 6 } }, flash) : null,

            // 视图 + 归档放**同一行**（用户 2026-11-08：已有控件就复用，不另开一块）。
            h(
              'div',
              { className: 'sn-row', style: { gap: 6, marginBottom: 6, flexWrap: 'wrap' } },
              h(
                'select',
                {
                  className: 'sn-input',
                  'aria-label': '看哪些笔记',
                  value: viewMode,
                  onChange: (event) => setViewMode(event.target.value),
                  style: { maxWidth: 150 },
                },
                h('option', { value: 'all' }, '全部笔记'),
                h('option', { value: 'recent' }, '最近打开'),
              ),
              h(
                'select',
                {
                  className: 'sn-input',
                  'aria-label': '归档筛选',
                  value: archiveMode,
                  onChange: (event) => setArchiveMode(event.target.value),
                  style: { maxWidth: 170 },
                },
                h('option', { value: 'hide' }, '不含归档（默认）'),
                h('option', { value: 'all' }, '全部（含归档）'),
                h('option', { value: 'only' }, '只有归档'),
              ),
            ),
            // Second click required before anything destructive happens, and
            // the sentence says which kind it is (recoverable vs not).
            pendingAction === null
              ? null
              : h(
                  'div',
                  { className: 'sn-row', style: { marginBottom: 6, gap: 8, flexWrap: 'wrap' } },
                  h(
                    'span',
                    { className: 'sn-muted' },
                    pendingAction.kind === 'delete'
                      ? `删除「${pendingAction.title}」会先移进归档（可从归档恢复），继续吗？`
                      : `彻底删除「${pendingAction.title}」及其复习评分不可恢复，确定吗？`,
                  ),
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'sn-btn',
                      disabled: busy,
                      onClick: () => {
                        const note = notes.find((entry) => entry.id === pendingAction.id)
                        if (note === undefined) return setPendingAction(null)
                        if (pendingAction.kind === 'delete') return setArchived(note, true)
                        return purge(note)
                      },
                    },
                    pendingAction.kind === 'delete' ? '确认删除（进归档）' : '确认彻底删除',
                  ),
                  h('button', { type: 'button', className: 'sn-viewbtn', onClick: () => setPendingAction(null) }, '取消'),
                ),
            h(SearchRow, {
              search: state.search,
              onSearch: store.setSearchText,
              onClear: store.clearSearch,
              shown: notes.length,
              server: page,
              pending: pagePending,
              describe: state.search.text.trim() === '' ? '' : `「${state.search.text.trim()}」`,
              // Truncation is the Host's own flag, not a local ceiling.
              truncated: page?.truncated === true,
            }),
            // 分组条：点一组才展开它的笔记（手风琴，同时只开一组）。
            viewMode === 'recent' ? null : h(
              'div',
              { 'data-note-groups': 'true', style: { display: 'grid', gap: 3, marginBottom: 6 } },
              noteGroups.map(({ root, items }) =>
                h(
                  'button',
                  {
                    key: root,
                    type: 'button',
                    className: 'sn-viewbtn',
                    'data-note-group': root,
                    'data-on': String(openRoot === root),
                    onClick: () => setOpenRoot((current) => (current === root ? null : root)),
                    style: { display: 'flex', gap: 6, justifyContent: 'space-between' },
                  },
                  h('span', null, `${openRoot === root ? '▾' : '▸'} ${root}`),
                  h('span', { className: 'sn-muted', style: { fontSize: 11.5 } }, `${items.length} 张`),
                ),
              ),
            ),
            h(
              'ul',
              { className: 'sn-list' },
              (viewMode === 'recent'
                ? recentIds.map((id) => notes.find((entry) => entry.id === id) ?? { id, title: id, tags: [] })
                : openRoot === null ? [] : noteGroups.find((group) => group.root === openRoot)?.items ?? []).map((note) =>
                h(
                  'li',
                  { key: note.id, style: { display: 'flex', gap: 6, alignItems: 'baseline' } },
                  h('input', {
                    type: 'checkbox',
                    className: 'sn-check',
                    checked: pickedIds.includes(note.id),
                    onChange: () => togglePicked(note),
                    'aria-label': `选择 ${note.title}`,
                  }),
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'sn-item',
                      'data-on': String(note.id === selectedId),
                      onClick: () => openNote(note.id),
                    },
                    // 标题里可能有 `$\tau$` 这类公式：走行内渲染，别把美元符露出来。
                    h('span', { style: { flex: '1 1 auto', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
                      h(InlineMarkdown, { text: String(note.title) })),
                    h(
                      'span',
                      { className: 'sn-muted', style: { flex: '0 0 auto' } },
                      [
                        note.source?.page ? `P.${note.source.page}` : '',
                        note.images?.length ? `${note.images.length} 图` : '',
                      ]
                        .filter(Boolean)
                        .join(' · '),
                    ),
                  ),
                  // Every row can be archived; delete is the soft step (archives
                  // it, always recoverable), and the irreversible purge only
                  // exists inside the archive list.
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'sn-viewbtn',
                      disabled: busy,
                      style: { whiteSpace: 'nowrap' },
                      onClick: () => setArchived(note, !isArchived(note)),
                    },
                    isArchived(note) ? '恢复' : '归档',
                  ),
                  isArchived(note)
                    ? h(
                        'button',
                        {
                          type: 'button',
                          className: 'sn-viewbtn',
                          disabled: busy,
                          style: { whiteSpace: 'nowrap' },
                          onClick: () => setPendingAction({ kind: 'purge', id: note.id, title: note.title }),
                        },
                        '彻底删除',
                      )
                    : h(
                        'button',
                        {
                          type: 'button',
                          className: 'sn-viewbtn',
                          disabled: busy,
                          style: { whiteSpace: 'nowrap' },
                          onClick: () => setPendingAction({ kind: 'delete', id: note.id, title: note.title }),
                        },
                        '删除',
                      ),
                ),
              ),
            ),

            pickedIds.length > 0
              ? h(
                  'div',
                  { className: 'sn-row', style: { marginTop: 8 } },
                  h('span', { className: 'sn-muted' }, `已勾选 ${pickedIds.length} 张`),
                  h('button', { type: 'button', className: 'sn-btn', onClick: sendPicked }, '写进输入框'),
                )
              : null,

            detail === null
              ? h('div', { className: 'sn-muted', style: { marginTop: 18 } }, '从上面挑一张笔记，就能在这里直接改。')
              : detailView,
          ),
        ),
      )
    }

    function NoteSources({ sources, onOpenPart }) {
      const linked = sources.filter((source) => source.materialId && source.page)
      if (!linked.length) return null
      return h('div', { className: 'sn-row sn-muted', 'data-note-sources': '' },
        linked.map((source, index) => h('button', {
          key: index, type: 'button', className: 'sn-source-page',
          'data-note-part-page': source.page, 'data-note-source-page': source.page,
          onClick: () => onOpenPart({ ...source, para: null }),
        }, `${source.materialTitle || source.materialId} · P.${source.page}`)),
      )
    }

    function NoteDetail(props) {
      const { detail, draft, setDraft } = props
      const note = detail.note
      const figures = detail.figures ?? []
      const quizSets = detail.quizSets ?? []
      const [quizOpen, setQuizOpen] = React.useState(false)
      const { t } = useStudyText()
      // Wrap long metadata without changing the single-line note fields.
      const field = (key, label, className, placeholder) => h('textarea', {
        rows: 1, className, value: draft[key], placeholder, 'aria-label': label,
        onKeyDown: event => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing) event.preventDefault()
        },
        onChange: event => {
          const value = event.currentTarget.value.replace(/[\r\n]+/g, ' ')
          setDraft(current => ({ ...current, [key]: value }))
        },
      })
      return h(
        'div',
        { className: 'sn-note-detail' },
        h('div', { className: 'sn-note-fields' },
          field('title', t('noteTitle'), 'sn-note-title', t('noteTitle')),
          h('label', { className: 'sn-note-tags' },
            h('span', null, t('noteTags')),
            field('tags', t('noteTagInput'), 'sn-note-tag-input', t('noteTagHint'))),
        ),
        // 默认渲染 + 点块改块（t138）；界面上不提供源码/整篇切换（t139）。
        h(BodyEditor, {
          value: draft.body,
          materialId: note.source?.materialId ?? '',
          onWiki: props.onWikiBody,
          onChange: (next) => setDraft((current) => ({ ...current, body: next })),
        }),
        h(NoteSources, { sources: note.sources ?? [], onOpenPart: props.onOpenPart }),
        figures.length > 0
          ? h(
              'div',
              { className: 'sn-section' },
              h('h3', null, '资料图'),
              ...figures.map((figure) =>
                h(
                  'div',
                  { key: figure.ref, style: { marginBottom: 12 } },
                  h(ImageNode, {
                    node: {
                      type: 'image',
                      src: figure.url,
                      alt: '资料图',
                      caption: figure.caption,
                    },
                  }),
                  h('div', { className: 'sn-figure-note' }, `这张图在讲什么：${figure.gloss}`),
                  figure.collision === true || figure.pageSource === 'first-match'
                    ? h(
                        'div',
                        { className: 'sn-figure-note' },
                        '注意：这张图在资料里的编号与另一页重名，可能不是这一页的图（已知上游缺陷）。',
                      )
                    : null,
                ),
              ),
            )
          : null,

        quizSets.length === 0 ? null : h('section', { className: 'sn-note-questions' },
          h('button', {
            type: 'button', className: 'sn-btn', 'data-quiz-toggle': 'true', 'aria-expanded': quizOpen,
            onClick: () => setQuizOpen(open => !open),
          }, t(quizOpen ? 'hideQuestions' : 'showQuestions', quizSets.length)),
          quizOpen ? quizSets.map(set => h('div', { key: set.id },
            h('div', { className: 'sn-row sn-muted' },
              t('questionCount', set.cards.length, set.noteRev),
              set.noteRev < note.rev ? h('span', { className: 'sn-badge', 'data-tone': 'warning' }, t('noteChanged')) : null),
            set.cards.map(card => h('article', { key: card.index, 'data-question-card': String(card.index) },
              h(MarkdownBody, { markdown: card.prompt, materialId: note.source?.materialId, onWiki: props.onWikiBody }),
              h('div', { className: 'sn-answer' }, t('answerLabel')),
              h(MarkdownBody, { markdown: card.answer, materialId: note.source?.materialId, onWiki: props.onWikiBody }))),
          )) : null,
        ),
      )
    }

    /* ══════════════════════════════════════════════════════════════════════
     * Graph tab — 分区图（默认，含章节维度）/ 内容关系
     *
     * The positions come from the Host (`src/graph-layout.js`), so the same
     * graph draws at the same coordinates every time it is opened — the design's
     * first rule (§4.1.1): 力导向每次刷新都在动，看两次就不认得路了.
     *
     * Partition and relation focus follow the region the user chooses.
     * ══════════════════════════════════════════════════════════════════════ */

    const EDGE_COLORS = { model: 'var(--sn-brand)', tag: 'var(--sn-warn)', user: 'var(--sn-ok)' }
    const GRAPH_VIEWS = [
      // Two views only (2026-11-08): 分区图 carries every dimension including
      // 章节 (`groupBy=chapter`); 内容关系 is the note-to-note picture.
      { id: 'grouping', label: '分区图' },
      { id: 'relations', label: '知识图谱' },
    ]

    /** Resolve one view kind to the Host view it renders. */
    function selectView(payload, viewKind, dimension) {
      if (payload === null) return null
      const views = payload.views ?? {}
      if (viewKind === 'tags') {
        const tags = views.tags
        if (tags === undefined) return null
        return tags.byDimension?.[dimension] ?? tags.byDimension?.[tags.defaultDimension] ?? tags
      }
      return views[viewKind] ?? views.chapter ?? null
    }

    /**
     * 分区图: the partition the Host returned, drawn as nested region boxes.
     *
     * Everything here is payload-driven: dimensions come from
     * `payload.dimensions`, tag spaces from `grouping.spaces`, depth from
     * `regions[].level/children`, zoom thresholds from
     * `views.tags.regions.zoom.tiers`, and every number straight from
     * `grouping.counts` / `region.count`. Nothing is recomputed here.
     */
    function RegionPanel(props) {
      const { t, language, grouping, payload, zoom, setZoom, showRelated, setShowRelated, onPickTag, busy } = props
      const outsideNotes = (payload?.nodes ?? []).filter((note) => note.outsideScope === true)
      const regions = grouping?.regions ?? []
      // 章节维度的层级是「书 → 章 → 节」，不是 tag 深度：缩放档位不适用，
      // 一次画到底（空节也要看得见，这是旧「章节图」唯一的独有价值）。
      const tiers = payload?.groupBy === 'chapter' ? [] : zoomTiersOf(payload)
      const shown = visibleRegions(regions, { zoom, tiers })
      const byId = new Map(regions.map((region) => [region.id, region]))
      const tier = (() => {
        if (tiers.length === 0) return null
        for (const entry of tiers) {
          const threshold = entry.upToZoom === null ? Infinity : Number(entry.upToZoom)
          if (zoom < threshold) return entry
        }
        return tiers[tiers.length - 1] ?? null
      })()
      // 点簇区进下一层：only that block and its children stay on screen.
      const focused = props.focusRegion === null ? null : byId.get(props.focusRegion) ?? null
      const scoped = focused === null ? shown : shown.filter((region) => region.id === focused.id || region.parentId === focused.id)
      const roots = focused === null
        ? scoped.filter((region) => region.parentId === null || !byId.has(region.parentId))
        : scoped.filter((region) => region.id === focused.id)
      const childrenOf = (id) => shown.filter((region) => region.parentId === id)
      const focusedRegions = focused === null ? [] : [focused]
      for (const region of focusedRegions) {
        focusedRegions.push(...regions.filter((child) => child.parentId === region.id))
      }
      const focusedNoteCount = Number(focused?.count ?? 0)
      // 点得进去：the panel always lists a block's notes (up to 20) so a note is
      // one click from the first screen. The zoom tier still decides how much
      // *detail* the box labels carry; it is not a gate on reaching a note.
      const notesVisible = true
      const multiTagNotes = Array.isArray(grouping?.multiTagNotes) ? grouping.multiTagNotes : []
      const visibleMulti = props.multiTagOpen ? multiTagNotes : multiTagNotes.slice(0, 5)

      // 能扫：every box carries a bar whose length is its share of the biggest
      // block, and an empty block is drawn dashed with 「空」 — never as if full.
      const maxCount = shown.reduce((top, region) => Math.max(top, Number(region.count) || 0), 0)
      const renderRegion = (region, depth) =>
        h(
          'div',
          {
            key: region.id,
            'data-region-id': region.id,
            'data-level': String(region.level),
            'data-count': String(region.count),
            'data-empty': String(Number(region.count) === 0),
            style: {
              border: Number(region.count) === 0
                ? '1px dashed var(--sn-line)'
                : '1px solid var(--sn-line)',
              borderRadius: 10,
              padding: '8px 10px',
              marginLeft: depth === 0 ? 0 : 10,
              marginTop: 8,
              background: Number(region.count) === 0 ? 'transparent' : 'rgba(127,127,127,.04)',
            },
          },
          h(
            'div',
            { className: 'sn-row', style: { gap: 8, alignItems: 'baseline' } },
            h(
              'button',
              {
                type: 'button',
                className: 'sn-linkbtn',
                title: t('focusRegion'),
                onClick: () => props.onFocusRegion(region.id),
                style: { fontWeight: 600, background: 'none', border: 0, color: 'inherit', cursor: 'pointer', padding: 0, font: 'inherit' },
              },
              region.label,
            ),
            h('span', { className: 'sn-muted', style: { fontSize: 11.5 } }, t('count', region.count)),
            Number(region.count) === 0 ? h('span', { className: 'sn-badge', 'data-empty-badge': 'true' }, t('empty')) : null,
            region.ungrouped === true ? h('span', { className: 'sn-badge' }, t('ungrouped')) : null,
          ),
          h(
            'div',
            { 'data-region-bar': region.id, style: { height: 4, marginTop: 4, borderRadius: 2, background: 'rgba(127,127,127,.14)' } },
            h('div', {
              style: {
                height: 4,
                borderRadius: 2,
                width: `${Math.round(regionShare(region.count, maxCount) * 100)}%`,
                background: Number(region.count) === 0 ? 'transparent' : 'var(--sn-accent, var(--sn-brand))',
              },
            }),
          ),
          childrenOf(region.id).map((child) => renderRegion(child, depth + 1)),
          notesVisible
            ? h(
                'div',
                { style: { marginTop: 6 } },
                Array.isArray(region.notes) && region.notes.length > 0
                  ? region.notes.slice(0, props.expandedNotes[region.id] === true ? 20 : 3).map((noteId) =>
                      h(
                        'button',
                        {
                          key: noteId,
                          type: 'button',
                          className: 'sn-linkbtn',
                          'data-note-open': noteId,
                          'data-graph-motion-note': noteId,
                          onClick: () => props.onOpenNote(noteId),
                          style: {
                            display: 'block',
                            textAlign: 'left',
                            background: 'none',
                            border: 0,
                            color: 'inherit',
                            cursor: 'pointer',
                            padding: '1px 0',
                            font: 'inherit',
                            fontSize: 11.5,
                          },
                        },
                        t('openNote', props.titleOf(noteId)),
                      ),
                    )
                  : (region.children?.length ?? 0) > 0
                    ? h('div', { className: 'sn-muted', style: { fontSize: 11.5 } }, t('childNotes'))
                    : h('div', { className: 'sn-muted', style: { fontSize: 11.5 } }, t('emptyRegion')),
                Array.isArray(region.notes) && region.notes.length > 3
                  ? h(
                      'button',
                      {
                        type: 'button',
                        className: 'sn-viewbtn',
                        'data-expand-region': region.id,
                        onClick: () => props.onExpandNotes(region.id),
                      },
                      props.expandedNotes[region.id] === true
                        ? t('collapse')
                        : t('showRegionNotes', Math.min(20, region.notes.length)),
                    )
                  : null,
              )
            : null,
        )

      return h(
        'div',
        { className: 'sn-root sn-regions', 'data-graph-partition': grouping?.groupBy ?? '', style: { display: 'flex', flexDirection: 'column', gap: 8 } },
        focused === null
          ? null
          : h(
              'div',
              { className: 'sn-row sn-graph-controls' },
              h('button', { type: 'button', className: 'sn-viewbtn', onClick: () => props.onFocusRegion(focused.id) }, '← ' + t('reset')),
              h('span', { className: 'sn-muted' }, t('viewing', focused.label)),
              graphFocusCount(focusedRegions.length + focusedNoteCount, focusedNoteCount, t),
            ),
        h('div', { className: 'sn-muted', style: { fontSize: 11.5 } }, language === 'en' && grouping?.counts
          ? t('groupStats', grouping.counts.regions, grouping.counts.notes ?? grouping.counts.uniqueNotes, grouping.counts.ungroupedNotes, grouping.counts.relations)
          : grouping?.note ?? ''),
        h(
          'div',
          { className: 'sn-row', style: { gap: 6, flexWrap: 'wrap', alignItems: 'center' } },
          h('span', { className: 'sn-muted', style: { fontSize: 11.5 } }, t('partition')),
          (payload?.dimensions ?? []).map((entry) =>
            h(
              'button',
              {
                key: entry,
                type: 'button',
                className: 'sn-viewbtn',
                'data-dimension': entry,
                'data-on': String((payload?.groupBy ?? '') === entry),
                onClick: () => props.onGroupBy(entry),
              },
              // 文案 = 「维度词：数据给的名字」（t105）。
              // 维度词是固定的界面词汇（知识点/资料/章节/顺序），只为让「资料」和「章节」
              // 不再显示成同一句话；名字本身仍来自 Host 的 `dimensionLabels[<维度>].text`
              // （该维度第一层区域的实际名字 / 多根「首根 等 N 个」/ 零根「未分组」）。
              // 缺数据只回退「未分组」，不回退到内部字段名。
              language === 'en'
                ? (() => {
                    const names = grouping?.dimensionLabels?.[entry]?.roots ?? []
                    const label = names.length > 1 ? t('otherRoots', names[0], names.length - 1) : names[0] ?? t('ungrouped')
                    return `${t(entry)}: ${label}`
                  })()
                : dimensionButtonLabel(entry, grouping?.dimensionLabels),
            ),
          ),
          (grouping?.spaces ?? []).length > 0 ? h('span', { className: 'sn-muted', style: { fontSize: 11.5 } }, language === 'en' ? t('spaces') : '｜ 分组空间') : null,
          (grouping?.spaces ?? []).map((entry) =>
            h(
              'button',
              {
                key: entry.id,
                type: 'button',
                className: 'sn-viewbtn',
                'data-space': entry.id,
                'data-on': String((grouping?.space ?? '') === entry.id),
                onClick: () => props.onSpace(entry.id),
              },
              `${entry.label} (${t('count', entry.noteCount)})`,
            ),
          ),
          h(
            'button',
            { type: 'button', className: 'sn-viewbtn', 'data-on': String(showRelated), onClick: () => setShowRelated(!showRelated) },
            t(showRelated ? 'relatedOn' : 'relatedOff'),
          ),
          h('button', { type: 'button', className: 'sn-viewbtn', onClick: () => setZoom(zoom * 1.25) }, t('zoom')),
          h('button', { type: 'button', className: 'sn-viewbtn', onClick: () => setZoom(1) }, t('reset')),
        ),
        tier === null
          ? null
          : h(
              'div',
              { className: 'sn-muted', 'data-tier': tier.label, style: { fontSize: 11 } },
              `${Math.round(zoom * 100)}% · ${language === 'en' ? t('tier', tier.level) : tier.label}${tier.upToZoom === null ? '' : t('nextTier', tier.upToZoom)}`,
            ),
        (grouping?.searchOnlyTags ?? []).length > 0
          ? h(
              'div',
              { className: 'sn-muted', style: { fontSize: 11 } },
              t('searchOnly', grouping.searchOnlyTags.join(language === 'en' ? ', ' : '、')),
            )
          : null,
        grouping?.ungrouped && grouping.ungrouped.count > 0
          ? h(
              'div',
              { className: 'sn-muted', style: { fontSize: 11.5, color: 'var(--sn-warn)' } },
              language === 'en' ? t('ungroupedHint', grouping.ungrouped.count) : `未分组 ${grouping.ungrouped.count} 张——${grouping.ungrouped.hint}`,
            )
          : null,
        // 找得到：命中落在哪一块，直接从区域自己的 notes 里查；空结果说清原因。
        String(props.query ?? '').trim() === ''
          ? null
          : (() => {
              const regionByNote = new Map()
              for (const region of regions) {
                for (const noteId of region.notes ?? []) regionByNote.set(noteId, region)
              }
              const hits = (payload?.nodes ?? []).filter((note) => note.isHit === true)
              const counts = props.scope?.counts
              const message = language === 'en'
                ? hits.length > 0 ? '' : counts?.hitsOmitted > 0 ? t('omittedHits', counts.hitsOmitted) : t('noHits')
                : emptyResultMessage(counts, props.query)
              return h(
                'div',
                { 'data-hit-list': String(hits.length), style: { border: '1px solid var(--sn-line)', borderRadius: 10, padding: '8px 10px' } },
                h('div', { style: { fontWeight: 600, marginBottom: 4 } }, t('hits', props.query, hits.length)),
                message === '' ? null : h('div', { className: 'sn-muted', style: { fontSize: 11.5 } }, message),
                hits.slice(0, 20).map((entry) =>
                  h(
                    'div',
                    { key: entry.id, className: 'sn-row', style: { gap: 6, alignItems: 'baseline', marginTop: 2 } },
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'sn-linkbtn',
                        'data-note-open': entry.id,
                        onClick: () => props.onOpenNote(entry.id),
                        style: { background: 'none', border: 0, color: 'inherit', cursor: 'pointer', padding: 0, font: 'inherit', fontSize: 12 },
                      },
                      entry.title,
                    ),
                    regionByNote.has(entry.id)
                      ? h('span', { className: 'sn-muted', style: { fontSize: 11 } }, t('foundIn', regionByNote.get(entry.id).label))
                      : null,
                  ),
                ),
                hits.length > 20 ? h('div', { className: 'sn-muted', style: { fontSize: 11 } }, t('moreHits', hits.length - 20)) : null,
              )
            })(),
        grouping?.groupBy === 'chapter' && !payload?.views?.chapter?.nodes?.some((node) => node.kind === 'chapter' && node.noteCount > 0)
          ? h('div', { className: 'sn-muted', 'data-chapter-fallback': regions.length ? 'book' : 'empty' },
              regions.some((region) => region.level > 1) ? t('chapterOutside')
                : regions.length ? t('chapterByBook') : t('chapterNoTags'))
          : null,
        h('div', { 'data-graph-text': 'true', style: { marginTop: 4 } }, roots.map((region) => renderRegion(region, 0))),
        outsideNotes.length === 0 ? null : h(
          'div',
          { 'data-scope-neighbors': 'true' },
          h('div', { className: 'sn-muted' }, t('outsideNotes', outsideNotes.length)),
          h('div', { className: 'sn-row', style: { marginTop: 4 } },
            outsideNotes.map((note) => h('button', {
              key: note.id,
              type: 'button',
              className: 'sn-scope-outsider',
              'data-note-open': note.id,
              onClick: () => props.onOpenNote(note.id),
            }, note.title)),
          ),
        ),
        multiTagNotes.length === 0
          ? null
          : h(
              'div',
              {
                style: { border: '1px dashed var(--sn-line)', borderRadius: 10, padding: '8px 10px', marginTop: 8 },
              },
              h('div', { style: { fontWeight: 600, marginBottom: 4 } }, t('multiTags', multiTagNotes.length)),
              visibleMulti.map((entry) =>
                h(
                  'div',
                  { key: entry.id, className: 'sn-row', style: { gap: 6, flexWrap: 'wrap', alignItems: 'baseline', marginBottom: 4 } },
                  h('span', { className: 'sn-muted', style: { fontSize: 11.5 } }, language === 'en' ? t('chooseTags', entry.tags.join(', ')) : entry.message),
                  (entry.tags ?? []).map((tag) =>
                    h(
                      'button',
                      {
                        key: tag,
                        type: 'button',
                        className: 'sn-viewbtn',
                        disabled: busy === true,
                        onClick: () => onPickTag(entry.id, tag, entry.tags ?? []),
                      },
                      t('selectTag', tag),
                    ),
                  ),
                ),
              ),
              multiTagNotes.length > 5
                ? h(
                    'button',
                    { type: 'button', className: 'sn-viewbtn', onClick: () => props.setMultiTagOpen(!props.multiTagOpen) },
                    props.multiTagOpen ? t('collapse') : t('showAllNotes', multiTagNotes.length),
                  )
                : null,
            ),

      )
    }

    function ReaderRequestListener({ sessionId, ctx }) {
      const [error, setError] = React.useState('')
      React.useEffect(() => {
        if (!sessionId) return undefined
        let alive = true
        let timer
        const url = `/study-notes/open?session=${encodeURIComponent(sessionId)}`
        const consume = readerTabs.createReaderConsumer({
          active: () => alive && ctx.sidebarRight.mounted.getSnapshot() === sessionId,
          read: async () => (await getJson(url)).requests,
          open: (request) => openReader(sessionId, request),
          acknowledge: (request) => sendJson(url, 'POST', { seq: request.seq }),
        })
        const poll = async () => {
          try { await consume(); if (alive) setError('') }
          catch (cause) { if (alive) setError(`资料打开尚未确认，将重试：${cause.message}`) }
          finally { if (alive) timer = window.setTimeout(poll, 2000) }
        }
        poll()
        return () => { alive = false; window.clearTimeout(timer) }
      }, [sessionId, ctx])
      return error ? h('div', { role: 'status', 'data-reader-open-error': true }, error) : null
    }

    function SidebarCommandListener({ sessionId, openGraph, openNote }) {
      React.useEffect(() => {
        if (!sessionId) return
        let active = true
        let delivered
        let timer
        const poll = async () => {
          try {
            const { command } = await getJson(`/study-notes/sidebar-command?session=${encodeURIComponent(sessionId)}`)
            if (active && command && command.id !== delivered) {
              if (command.noteId) {
                await openNote(sessionId, command)
              } else {
                openGraph(sessionId)
                store.setGraphCommand({ ...command, sessionId })
              }
              delivered = command.id
            }
          } catch {
            // A later poll can retry while the Host still has a pending command.
          } finally {
            if (active) timer = window.setTimeout(poll, 2000)
          }
        }
        poll()
        return () => {
          active = false
          window.clearTimeout(timer)
        }
      }, [sessionId, openGraph, openNote])
      return null
    }

    function GraphTab(props) {
      const { language, t } = useStudyText()
      useDefaultTabTitle(props, t('graph'))
      const sessionId = props.scope?.sessionId
      const state = React.useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
      const [graphSearch, setGraphSearch] = React.useState('')
      const appliedCommand = React.useRef(null)
      const graphSurfaceRef = React.useRef(null)
      const graphMotionRef = React.useRef(null)
      const lastRelationScene = React.useRef(null)
      const [graphResponse, setGraphResponse] = React.useState(null)
      const [viewKind, setViewKind] = React.useState(null)
      const [dimension, setDimension] = React.useState('subject')
      const [picked, setPicked] = React.useState([])
      const [error, setError] = React.useState('')
      const [flash, setFlash] = React.useState('')
      /** '' = every material; a material id = that book's scope. */
      const [materialId, setMaterialId] = React.useState('')
      const [scopeRoots, setScopeRoots] = React.useState([])
      /** '' = let the Host pick; otherwise one of payload.dimensions. */
      const [groupBy, setGroupBy] = React.useState('')
      /** '' = every tag space; otherwise one of grouping.spaces[].id. */
      const [space, setSpace] = React.useState('')
      /** 关联边默认不画，用户自己打开。 */
      const [showRelated, setShowRelated] = React.useState(false)
      /** True while 「选一个」 is writing the tag back. */
      const [tagBusy, setTagBusy] = React.useState(false)
      /** Multi-tag list: five at a time, the rest behind 「展开全部」. */
      const [multiTagOpen, setMultiTagOpen] = React.useState(false)
      /** Blocks whose full note list is unfolded (three rows otherwise). */
      const [expandedNotes, setExpandedNotes] = React.useState({})
      /** The block drilled into (one level deeper), or null for the whole map. */
      const [focusRegion, setFocusRegion] = React.useState(null)
      /** The note whose body is open, with the text the Host returned. */
      const [openNoteDetail, setOpenNoteDetail] = React.useState(null)
      /**
       * 拖拽判定：指针按下后位移 >4px 算拖拽，不触发「点卡片打开笔记」。
       * 2026-11-08 真机 `graphDragRef is not defined`（onPointerUp）——声明被
       * 前一次 checkout 冲掉，只剩用法。守卫 check-scope 现在也钉住它。
       */
      const graphDragRef = React.useRef({ x: 0, y: 0, moved: false })
      const graphSvgRef = React.useRef(null)
      const GRAPH_CLICK_SLOP = 6

      /**
       * 捏合缩放必须用**原生非 passive** 监听：React 的 onWheel 是 passive 注册的，
       * 里面 preventDefault() 会被浏览器拒绝——
       * 「Unable to preventDefault inside passive event listener invocation」
       * 的结果是页面照滚、图也跟着变，看起来就是「下滑时图谱往上飘」（2026-11-08 实测）。
       * 普通双指滑动不拦，交给页面滚动；平移靠按住拖动。
       */
      /**
       * 捏合缩放必须用**原生非 passive** 监听：React 的 onWheel 是 passive 注册的，
       * 里面 preventDefault() 会被拒绝（真机 Console：
       * 「Unable to preventDefault inside passive event listener invocation」），
       * 结果页面照滚、图也跟着动 = 「下滑时图谱往上飘」。
       *
       * 挂在 ref 回调上而不是 useEffect：这样不碰依赖数组，
       * 也不会再出现「依赖里用了后面才声明的 const」那种 TDZ 白屏（今晚第 6 次）。
       */
      const graphWheelHandler = (event) => {
        if (event.ctrlKey !== true) return
        event.preventDefault()
        setZoom((current) => {
          // 指数缩放：一次捏合事件只挪一点点（原来固定 ×1.12 太灵敏，触控板一捏就到底）。
          // 0.0012 是「一格滚轮约 1.5% 」——手感值，可按体验再调。
          // 指数曲线：一次捏合事件的实际位移才 1–5px，0.0012 太肉（用户 2026-11-09 反馈
          // 「灵敏度又低了」）。0.0035 让一次 5px 的捏合约 1.8%，连续捏合 0.35→3 需要
          // 十几下，不会一下到底。
          const factor = Math.exp(-event.deltaY * 0.0035)
          const next = Math.min(3, Math.max(0.35, current * factor))
          return Number(next.toFixed(3))
        })
      }
      const graphWheelRef = React.useRef(graphWheelHandler)
      graphWheelRef.current = graphWheelHandler
      // 保持同一个函数身份，摘监听才生效（每次新建箭头函数摘不掉，会越挂越多）。
      const graphWheelListener = React.useRef(null)
      if (graphWheelListener.current === null) {
        graphWheelListener.current = (event) => graphWheelRef.current(event)
      }

      /**
       * 点 note 进正文: fetch that note and show its **body** in the panel. Zoom and
       * the drilled-in block are separate state, so 返回图谱 restores both.
       */
      /**
       * `[[…]]` 的目标只有两种：一张 note 的标题，或 `P.42` / `P.42#2` 这种页码。
       * 目标名**只拿去查**，不拼路径：`..`、绝对路径、空串一律当不存在。
       */
      // 必须在 onWikiTarget 之前声明：onWikiTarget 的依赖数组会立即读它，
      // 声明在后就是 TDZ ——「Cannot access 'showNoteBody' before initialization」（2026-11-08 图谱白屏）。
      const showNoteBody = React.useCallback(async (noteId) => {
        try {
          const data = await getJson(`/study-notes/note/${encodeURIComponent(noteId)}?format=json`)
          setOpenNoteDetail({ note: data.note, error: '' })
        } catch (problem) {
          setOpenNoteDetail({ note: null, error: String(problem.message ?? problem) })
        }
      }, [])

      const [wikiMiss, setWikiMiss] = React.useState('')
      const onWikiTarget = React.useCallback(
        async (rawTarget) => {
          const target = String(rawTarget ?? '').trim()
          if (target === '' || target.includes('..') || target.startsWith('/') || target.startsWith('\\')) {
            setWikiMiss(`还没有这张：${target}`)
            return
          }
          const parsed = parseWikiTarget(target)
          if (parsed.kind === 'page') {
            setWikiMiss(await openNoteSource(sessionId, openNoteDetail?.note, parsed, target, t('reader')))
            return
          }
          const hit = (state.notesIndex ?? []).find((entry) => entry.title === target)
          if (hit === undefined) {
            setWikiMiss(`还没有这张：${target}`)
            return
          }
          setWikiMiss('')
          // 点 [[…]] = 新开一个标签页看那张笔记（可多开，互不打断当前页）；
          // 宿主没给 openTab 时才退回本页切换。
          const sidebar = props.ctx?.betterSidebar
          if (typeof sidebar?.openTab === 'function') {
            try {
              openSidebarNote(sidebar, sessionId, hit.id, hit.title)
              return
            } catch {
              // 落到下面按本页切
            }
          }
          showNoteBody(hit.id)
        },
        [state.notesIndex, openNoteDetail, showNoteBody, sessionId, props.ctx, t],
      )

      /**
       * One bucket of { openSection, zoom, pan } per view, so each view keeps
       * its own fold and its own scale (design: 切换不互相重置).
       */
      const [perView, setPerView] = React.useState({})
      const currentViewKind = viewKind ?? DEFAULT_GRAPH_VIEW
      const viewState = viewStateOf(perView, currentViewKind)
      const openSection = viewState.openSection
      const zoom = viewState.zoom
      const pan = viewState.pan

      /** Patch only the current view's bucket. */
      function patchView(patch) {
        setPerView((all) => {
          const kind = currentViewKind
          const bucket = viewStateOf(all, kind)
          return { ...all, [kind]: { ...bucket, ...patch } }
        })
      }
      const setOpenSection = (updater) => {
        const next = typeof updater === 'function' ? updater(openSection) : updater
        patchView({ openSection: typeof next === 'string' ? next : null })
      }
      const setZoom = (updater) => {
        const next = typeof updater === 'function' ? updater(zoom) : updater
        patchView({ zoom: Number.isFinite(Number(next)) ? Number(next) : 1 })
      }
      const setPan = (updater) => {
        const next = typeof updater === 'function' ? updater(pan) : updater
        patchView({ pan: { x: Number(next?.x) || 0, y: Number(next?.y) || 0 } })
      }

      React.useEffect(() => {
        if (props.visible === true) store.setActive('graph')
      }, [props.visible])

      // The graph's note nodes carry only the label; body text and origin come
      // from the same index the notes tab loads — one loader, one ceiling
      // (NOTE_INDEX_LIMIT), refetched whenever `notesVersion` moves.
      React.useEffect(() => {
        store.ensureNotesIndex(state.notesVersion).catch(() => {})
      }, [state.notesVersion])

      function cancelGraphMotion() {
        const motion = graphMotionRef.current
        graphMotionRef.current = null
        for (const animation of motion?.animations ?? []) animation.cancel()
      }

      function transitionGraph(kind, apply, target) {
        const surface = graphSurfaceRef.current
        const anchors = surface ? graphMotionAnchors(surface) : new Map()
        cancelGraphMotion()
        const outgoing = Array.from(surface?.querySelectorAll('[data-graph-text]') ?? [])
          .find((element) => element.offsetWidth > 0)
        if (!outgoing || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
          apply()
          return
        }
        const animation = outgoing.animate([{ opacity: 1 }, { opacity: 0 }], { ...GRAPH_FADE, fill: 'forwards' })
        const motion = { kind, apply, target, anchors, outgoing: animation, animations: [animation], ready: false }
        graphMotionRef.current = motion
        animation.finished.then(() => {
          if (graphMotionRef.current !== motion) return
          motion.ready = true
          motion.response?.()
          apply()
        }, () => {})
        return motion
      }

      function takeGraphMotion() {
        const motion = graphMotionRef.current
        if (!motion?.ready) return null
        motion.ready = false
        motion.outgoing.cancel()
        return motion
      }

      React.useEffect(() => cancelGraphMotion, [])

      // Every scope change (material switch, search text, version bump) asks the
      // Host again with the matching scope; the payload, not the client, owns
      // the numbers.
      const command = state.graph.command?.sessionId === sessionId ? state.graph.command : null
      React.useEffect(() => {
        if (!props.visible || !command || appliedCommand.current === command.id) return
        appliedCommand.current = command.id
        cancelGraphMotion()
        setGraphSearch(command.query ?? '')
        setScopeRoots(command.roots ?? [])
        setMaterialId(command.materialId ?? '')
        setSpace('')
        setFocusRegion(null)
        setOpenNoteDetail(null)
      }, [command, props.visible])

      const requestUrl = graphRequestUrl({ materialId, query: graphSearch, groupBy, space, roots: scopeRoots })
      React.useEffect(() => {
        let cancelled = false
        let responseMotion
        getJson(requestUrl)
          .then((data) => {
            if (cancelled) return
            const apply = () => {
              if (cancelled) return
              if (graphSurfaceRef.current?.querySelector('[data-graph-partition]')?.dataset.graphPartition !== data.groupBy) setFocusRegion(null)
              setGraphResponse({ data, url: requestUrl, version: state.notesVersion })
              setError('')
              setViewKind((current) => current ?? DEFAULT_GRAPH_VIEW)
            }
            const partition = graphSurfaceRef.current?.querySelector('[data-graph-partition]')
            const pending = graphMotionRef.current
            if (pending?.kind === 'view' && !pending.ready && pending.outgoing.playState === 'running') {
              pending.response = apply
            } else if (partition && partition.dataset.graphPartition !== data.groupBy) {
              responseMotion = transitionGraph('dimension', apply)
            } else apply()
          })
          .catch((problem) => {
            if (!cancelled) setError(String(problem.message ?? problem))
          })
        return () => {
          cancelled = true
          if (responseMotion && graphMotionRef.current === responseMotion) cancelGraphMotion()
        }
      }, [requestUrl, state.notesVersion])

      React.useLayoutEffect(() => {
        const partition = graphSurfaceRef.current?.querySelector('[data-graph-partition]')
        if (!partition) return
        const motion = takeGraphMotion()
        if (motion === null) return
        const text = partition.querySelector('[data-graph-text]')
        if (text) motion.animations.push(text.animate([{ opacity: 0 }, { opacity: 1 }], GRAPH_FADE))
        const destinations = graphMotionAnchors(partition)
        for (const element of partition.querySelectorAll('[data-graph-motion-note]')) {
          const id = element.dataset.graphMotionNote
          const from = motion.anchors.get(id)
          const to = destinations.get(id)
          if (!from || !to || (from.x === to.x && from.y === to.y)) continue
          motion.animations.push(element.animate([
            { transform: `translate(${from.x - to.x}px, ${from.y - to.y}px)` },
            { transform: 'none' },
          ], GRAPH_MOVE))
        }
      }, [currentViewKind, graphResponse])

      const payload = graphResponse?.data ?? null
      const isPartition = currentViewKind === 'grouping'
      const currentScope = graphResponse?.url === requestUrl && graphResponse.version === state.notesVersion
        ? payload?.scope
        : null
      React.useEffect(() => {
        if (!props.visible || !command || appliedCommand.current !== command.id || !currentScope || openNoteDetail !== null) return
        const matches = command.materialId !== undefined
          ? currentScope.kind === 'material' && currentScope.materialId === command.materialId
          : command.query !== undefined
            ? currentScope.kind === 'query' && currentScope.query === command.query
            : currentScope.kind === (command.roots.length === 0 ? 'all' : 'roots') &&
              currentScope.roots.length === command.roots.length && command.roots.every((root) => currentScope.roots.includes(root))
        if (!matches) return
        sendJson('/study-notes/sidebar-command', 'POST', {
          sessionId, id: command.id, hits: currentScope.counts.hits, drawn: currentScope.drawn,
        }).then(() => {
          if (store.getSnapshot().graph.command?.id === command.id) store.setGraphCommand(null)
        }).catch(() => {})
      }, [command, currentScope, openNoteDetail, props.visible, sessionId])
      const scopeSummary = currentScope
      const effectiveRoots = currentScope?.roots ?? []
      const rootsInEffect = currentScope?.kind === 'roots'
      const availableRoots = [...new Set([...(payload?.availableRoots ?? []), ...scopeRoots])]
      const outsideScopeIds = new Set((payload?.nodes ?? []).filter((note) => note.outsideScope === true).map((note) => note.id))
      const scopeName = currentScope?.kind === 'all' ? t('all')
        : rootsInEffect ? effectiveRoots.join(' + ')
        : currentScope?.kind === 'query' ? currentScope.query
        : payload?.materials?.find((material) => material.id === currentScope?.materialId)?.title ?? currentScope?.label
      const scopeLabel = currentScope == null ? t('updatingScope') : t('scope', scopeName)
      const localizedScopeNote = currentScope && (currentScope.drawn === 0 ? t('noHits')
        : t('scopeCounts', currentScope.counts.hits, currentScope.counts.neighbors, currentScope.drawn)
          + (currentScope.omitted > 0 ? t('scopeOmitted', currentScope.omitted) : ''))
      const view =
        isPartition
          ? { kind: 'grouping', label: '分区图', nodes: [], edges: [], groups: [], stats: {} }
          : selectView(payload, currentViewKind, dimension)
      const dimensions = Array.isArray(payload?.dimensions) ? payload.dimensions : []
      const spaces = Array.isArray(payload?.grouping?.spaces) ? payload.grouping.spaces : []

      // One filter for the whole tab: note nodes, and the note-to-note edges by
      // source. Structural edges (book → chapter → section) stay: they describe
      // the book, not a claim about a note.
      const indexById = new Map((state.notesIndex ?? []).map((note) => [note.id, note]))
      const noteRecords = (view?.nodes ?? [])
        .filter((node) => node.kind === 'note')
        .map((node) => ({ ...noteRecord(indexById.get(node.noteId) ?? {}), id: node.noteId, title: node.label, tags: node.tags ?? indexById.get(node.noteId)?.tags ?? [], page: node.page }))
      const matched = filterRecords(noteRecords, graphSearch)
      // A resolved search includes the Host's direct hits and one-hop
      // neighbours, even if a neighbour does not match the search text.
      const useHostMatches = currentScope?.kind === 'query'
      const visibleNoteIds = new Set((useHostMatches ? noteRecords : matched.rows).map((record) => record.id))
      const structuralEdge = (edge) => edge.origin !== 'model' && edge.origin !== 'user' && edge.origin !== 'tag'

      const nodes = view?.nodes ?? []
      // The relation view describes groups and uses note: ids, but its edges
      // omit relation type. Use the typed edges already returned in the payload.
      const edges = view?.kind === 'relations'
        ? relationGraphEdges(payload, nodes)
        : view?.edges ?? []

      // What is actually drawn after the human filter. Non-note nodes stay so
      // the book keeps its skeleton; a note that does not match simply is not
      // there, and note-to-note edges follow both their endpoints and the source.
      // The fold decides which *kinds* of node exist at this level; the search
      // then narrows notes inside that level.
      // The relations view has no hierarchy to fold — relations *are* notes — so
      // it always draws them; the chapter/tag views fold at L0.
      const level = view?.kind === 'relations' ? 'L2' : foldLevel({ query: graphSearch, openSection })
      const folded = nodesForFold(nodes, { level, openSection })
      const foldedIds = new Set(folded.map((node) => node.id))
      const shownNodes = folded.filter((node) => node.kind !== 'note' || visibleNoteIds.has(node.noteId))
      const shownEdges = edges.filter((edge) => {
        // An edge may only join what this level actually draws.
        if (!foldedIds.has(edge.from) || !foldedIds.has(edge.to)) return false
        if (structuralEdge(edge)) return true
        const fromShown = !edge.from.startsWith('note:') || visibleNoteIds.has(edge.from.slice('note:'.length))
        const toShown = !edge.to.startsWith('note:') || visibleNoteIds.has(edge.to.slice('note:'.length))
        return fromShown && toShown
      })


      /** 保留笔记的区域归属规则：优先有层级的 tag。 */
      function regionTagOf(node) {
        const drawnRoots = payload?.scope?.roots ?? []
        const tags = drawnRoots.length > 0 ? node.tags ?? [] : indexById.get(node.noteId)?.tags ?? node.tags ?? []
        const candidates = drawnRoots.length === 0 ? tags : tags
          .map((tag) => tag.split('/').map((segment) => segment.trim()).filter(Boolean).join('/'))
          .filter((tag) => drawnRoots.some((root) => tag === root || tag.startsWith(root + '/')))
        const tag = candidates.find((entry) => entry.includes('/')) ?? candidates[0] ?? ''
        return tag.split('/').filter(Boolean).join('/') || '未分组'
      }

      if (view?.kind === 'relations') {
        lastRelationScene.current = {
          scopeKey: JSON.stringify(payload?.scope?.roots ?? []),
          nodes: shownNodes.filter((node) => node.kind === 'note').map((node) => ({
            id: node.id, noteId: node.noteId, label: node.label,
            regionTag: regionTagOf(node), outsideScope: outsideScopeIds.has(node.noteId),
          })),
          // The adapter keeps Host edges as from/to until it adds them to Cytoscape.
          edges: shownEdges,
        }
      }

      function pickScopeRoot(root) {
        cancelGraphMotion()
        setScopeRoots((current) => {
          if (root === null) return []
          const selected = materialId === '' && graphSearch.trim() === '' ? current : []
          return selected.includes(root) ? selected.filter((entry) => entry !== root) : [...selected, root]
        })
        setMaterialId('')
        setSpace('')
        setFocusRegion(null)
        setOpenSection(null)
        if (graphSearch !== '') setGraphSearch('')
      }

      function switchView(next) {
        const pending = graphMotionRef.current
        if (next === currentViewKind) {
          if (pending?.kind === 'view' && pending.outgoing.playState === 'running') {
            cancelGraphMotion()
            pending.response?.()
          }
          return
        }
        if (pending?.kind === 'view' && pending.target === next && pending.outgoing.playState === 'running') return
        const pendingResponse = pending?.kind === 'dimension' && pending.outgoing.playState === 'running' ? pending.apply : null
        transitionGraph('view', () => {
          pendingResponse?.()
          setViewKind(next)
        }, next)
      }

      function togglePick(node) {
        const next = picked.includes(node.noteId)
          ? picked.filter((id) => id !== node.noteId)
          : [...picked, node.noteId]
        setPicked(next)
        const titles = new Map(
          nodes.filter((entry) => entry.kind === 'note').map((entry) => [entry.noteId, entry.label]),
        )
        const selection = next.map((id) => ({ id, title: titles.get(id) ?? '', page: null }))
        store.setGraphSelection(next, selection.map((entry) => ({ id: entry.id, title: entry.title })))
        if (next.length === 0) {
          sendJson('/study-notes/graph-selection', 'DELETE').catch(() => {})
        } else {
          sendJson('/study-notes/graph-selection', 'POST', {
            noteIds: next,
            notes: selection,
          }).catch(() => {})
        }
      }

      /** 图的入口：点 note 节点打开那张 note（不是"选中"，是"打开"）。 */
      function openNote(noteId) {
        const hit = (nodes ?? []).find((entry) => entry.noteId === noteId)
        const sidebar = props.ctx?.betterSidebar
        if (typeof sidebar?.openTab === 'function') {
          openSidebarNote(sidebar, sessionId, noteId, hit?.label)
        } else {
          store.requestNote(noteId)
        }
      }

      function send() {
        const titles = new Map(nodes.filter((entry) => entry.kind === 'note').map((entry) => [entry.noteId, entry.label]))
        const ids = picked
        if (ids.length === 0) return
        const draft = writeDraft(props.ctx, sessionId, graphPrompt({
          noteIds: ids,
          titles: ids.map((id) => titles.get(id) ?? ''),
          count: ids.length,
        }))
        setFlash(
          draft.ok === true
            ? `已把 ${ids.length} 张笔记写进输入框`
            : `没能写进输入框（${draft.detail ?? draft.reason}）：勾选仍有效，可点「打开第一张」查看`,
        )
      }

      function nodeLabel(node, position) {
        const indent = node.kind === 'note' ? 14 : node.kind === 'section' ? 12 : 6
        return h('g', null,
          h('text', {
            x: position.x + indent,
            y: position.y + 4,
            // 字小是「抽象」的主因（11px 在侧栏里几乎读不出）。加到 13/13.5，
            // 并给白色描边底：节点卡在线上时字仍然清楚（paint-order 让描边在字下面）。
            fontSize: node.kind === 'chapter' || node.kind === 'book' ? 13.5 : 13,
            fontWeight: node.kind === 'chapter' || node.kind === 'book' ? 650 : 450,
            fill: 'currentColor',
            stroke: 'var(--sn-graph-halo)',
            strokeWidth: 2.6,
            paintOrder: 'stroke',
            strokeLinejoin: 'round',
          }, displayLabel(node.label, node.kind === 'note' ? 18 : node.kind === 'section' ? 20 : 22)),
          node.kind === 'section'
            ? h('text', {
                x: position.x + indent + 8,
                y: position.y + 3.5,
                fontSize: 9.5,
                fill: 'var(--sn-ink2)',
              }, openSection === node.id ? '▾ ' + sectionFoldLabel(node) : '▸ ' + sectionFoldLabel(node))
            : null,
          node.sub
            ? h('text', {
                x: position.x + indent,
                y: position.y + 14,
                fontSize: 9,
                fill: 'currentColor',
                fillOpacity: 0.55,
              }, displayLabel(node.sub, 26))
            : null,
        )
      }

      return h(
        'div',
        { className: 'sn-root', style: { height: '100%', display: 'flex', flexDirection: 'column', minHeight: 0 } },
        h(Styles),
        h(
          'div',
          { className: 'sn-toolbar' },
          h(
            'div',
            { className: 'sn-row' },
            h('strong', { style: { fontSize: 13 } }, t('graph')),
            h(
              'span',
              { className: 'sn-muted' },
              currentViewKind === 'grouping'
                ? // The partition numbers are the Host's: nodes drawn and edges drawn.
                  t('partitionStats', payload?.stats?.nodes ?? 0, payload?.stats?.edges ?? 0)
                : view?.kind === 'chapter'
                  ? t('chapterStats', view.stats?.chapters ?? 0, view.stats?.sections ?? 0, view.stats?.emptySections ?? 0)
                  : t('graphStats', view?.stats?.notes ?? 0, edges.length),
            ),
            h('span', { style: { marginLeft: 'auto' } }),
            h('button', { type: 'button', className: 'sn-btn', onClick: () => store.bumpNotes() }, t('refresh')),
          ),
          h(
            'div',
            { className: 'sn-row', style: { marginTop: 4, gap: 6 } },
            GRAPH_VIEWS.map((entry) =>
              h(
                'button',
                {
                  key: entry.id,
                  type: 'button',
                  className: 'sn-viewbtn',
                  'data-graph-view': entry.id,
                  'data-on': String(currentViewKind === entry.id),
                  onClick: () => switchView(entry.id),
                },
                t(entry.id),
              ),
            ),
            view?.kind === 'tags'
              ? [
                  h('span', { key: 'sep', className: 'sn-muted', style: { margin: '0 2px' } }, '按'),
                  (payload?.views?.tags?.dimensions ?? []).map((entry) =>
                    h(
                      'button',
                      {
                        key: entry.id,
                        type: 'button',
                        className: 'sn-viewbtn',
                        'data-on': String(dimension === entry.id),
                        onClick: () => {
                          setDimension(entry.id)
                        },
                      },
                      entry.label,
                    ),
                  ),
                ]
              : null,
          ),
          h(
            'div',
            { className: 'sn-row sn-scope-options', role: 'group', 'aria-label': t('scopeName'), style: { marginTop: 6, gap: 5 } },
            h('button', {
              type: 'button', className: 'sn-viewbtn sn-scope-chip', 'data-graph-root': '',
              'data-on': String(currentScope?.kind === 'all'), 'aria-pressed': currentScope?.kind === 'all',
              onClick: () => pickScopeRoot(null),
            }, t('all')),
            availableRoots.map((root) => {
              const selected = effectiveRoots.includes(root)
              return h('button', {
                key: root, type: 'button', className: 'sn-viewbtn sn-scope-chip', 'data-graph-root': root,
                'data-on': String(selected), 'aria-pressed': selected,
                onClick: () => pickScopeRoot(root),
              }, root)
            }),
          ),
          h('div', { className: 'sn-muted', role: 'status', 'data-graph-scope-label': 'true', style: { marginTop: 4, fontSize: 11.5 } }, scopeLabel),
        ),
        h(
          'div',
          { className: 'sn-scroll', style: { flex: '1 1 auto' } },
          h(
            'div',
            { className: 'sn-pad' },
            error !== '' ? h('div', { className: 'sn-error' }, error) : null,
            // The human search box lives at the top of the graph (design
            // §4.1.2.1): same component, same filter as the note list.
            h(SearchRow, {
              search: { text: graphSearch, source: 'all' },
              onSearch: setGraphSearch,
              onClear: () => setGraphSearch(''),
              t,
              showCount: !isPartition && scopeRoots.length === 0 && payload?.scope?.kind !== 'roots',
              shown: useHostMatches ? currentScope.counts.hits : matched.shown,
              describe: matched.filtered ? matched.describe : '',
            }),
            // Display the Host's counts. A material's name is already in
            // the scope label; do not show its registry id in the summary.
            scopeSummary?.note
              ? h(
                  'div',
                  { className: 'sn-muted', style: { marginBottom: 6, fontSize: 11.5 } },
                  h('span', null, (language === 'en' || scopeSummary.kind === 'material' ? localizedScopeNote : scopeSummary.note) + ' '),
                  payload.seeAll?.label
                    ? h(
                        'button',
                        {
                          type: 'button',
                          className: 'sn-viewbtn',
                          title: payload.seeAll.url,
                          onClick: () => {
                            if (scopeSummary.query) store.setSearchText(scopeSummary.query)
                            props.ctx.betterSidebar?.openTab?.({ type: TAB.notes }, { sessionId })
                          },
                        },
                        language === 'en' ? t('seeAll') : payload.seeAll.label,
                      )
                    : null,
                )
              : (isPartition || scopeRoots.length > 0) && error === ''
                ? h('div', { className: 'sn-muted', role: 'status', style: { marginBottom: 6, fontSize: 11.5 } }, t('updatingGraph'))
                : null,
            // Material scope: switching books is a scope change, so it refetches.
            (payload?.materials ?? []).length > 0
              ? h(
                  'select',
                  {
                    className: 'sn-input',
                    'aria-label': t('chooseMaterial'),
                    value: materialId,
                    onChange: (event) => {
                      setMaterialId(event.target.value)
                      setOpenSection(null)
                    },
                    style: { marginBottom: 6, maxWidth: 320 },
                  },
                  h('option', { value: '' }, t('allMaterials')),
                  (payload.materials ?? []).map((material) =>
                    h('option', { key: material.id, value: material.id }, material.title ?? material.id),
                  ),
                )
              : null,
            // 正文优先：点了 note 就把它的正文摆出来（返回时缩放/展开原样）。
            currentViewKind === 'grouping' && openNoteDetail !== null
              ? h(
                  'div',
                  { className: 'sn-root', 'data-note-body': openNoteDetail.note?.id ?? '', style: { display: 'flex', flexDirection: 'column', gap: 8 } },
                  h(
                    'div',
                    { className: 'sn-row', style: { gap: 8, alignItems: 'baseline' } },
                    h('button', { type: 'button', className: 'sn-viewbtn', onClick: () => setOpenNoteDetail(null) }, t('backToGraph')),
                    h('strong', null, openNoteDetail.note?.title ?? t('noteUnavailable')),
                    !openNoteDetail.note?.parts?.length && openNoteDetail.note?.source?.page
                      ? h(SourcePage, { note: openNoteDetail.note, t, onWiki: onWikiTarget })
                      : null,
                    wikiMiss === ''
                      ? null
                      : h('span', { className: 'sn-muted', 'data-wiki-miss': 'true', style: { fontSize: 11.5 } }, wikiMiss),
                    openNoteDetail.note
                      ? h('span', { className: 'sn-muted', style: { fontSize: 11.5 } }, (openNoteDetail.note.tags ?? []).join(language === 'en' ? ', ' : '、'))
                      : null,
                  ),
                  openNoteDetail.error === ''
                    ? h(MarkdownBody, {
                        markdown: openNoteDetail.note?.body ?? '',
                        materialId: openNoteDetail.note?.source?.materialId ?? '',
                        onWiki: onWikiTarget,
                      })
                    : h('div', { className: 'sn-muted' }, openNoteDetail.error),
                  h(NoteSources, {
                    sources: openNoteDetail.note?.sources ?? [],
                    onOpenPart: async (part) => setWikiMiss(await openNoteSource(
                      sessionId, openNoteDetail.note, part, `P.${part.page}`, t('reader'),
                    )),
                  }),
                )
              : null,
            h('div', { ref: graphSurfaceRef },
            // 分区图: regions, in the Host's numbers, no SVG involved.
            currentViewKind === 'grouping' && openNoteDetail === null
              ? h(RegionPanel, {
                  payload,
                  t,
                  language,
                  grouping: payload?.grouping ?? null,
                  zoom,
                  setZoom,
                  showRelated,
                  setShowRelated,
                  busy: tagBusy,
                  multiTagOpen,
                  setMultiTagOpen,
                  onGroupBy: (next) => {
                    if (next === groupBy && space === '') return
                    cancelGraphMotion()
                    setGroupBy(next)
                    setSpace('')
                  },
                  onSpace: (next) => setSpace(next === (payload?.grouping?.space ?? '') ? '' : next),
                  onPickTag: (noteId, tag, allTags) => pickOneTag(noteId, tag, allTags),
                  onOpenNote: (noteId) => showNoteBody(noteId),
                  expandedNotes,
                  onExpandNotes: (regionId) => setExpandedNotes((current) => ({ ...current, [regionId]: current[regionId] !== true })),
                  onFocusRegion: (regionId) => setFocusRegion((current) => (current === regionId ? null : regionId)),
                  focusRegion,
                  query: currentScope?.query ?? '',
                  scope: currentScope ?? null,
                  edges: edgesForDisplay(payload?.edges ?? [], { showRelated }),
                  titleOf: (noteId) => {
                    const note = (state.notesIndex ?? []).find((entry) => entry.id === noteId)
                    const node = (payload?.nodes ?? []).find((entry) => entry.noteId === noteId)
                    return note?.title ?? node?.label ?? noteId
                  },
                })
              : null,
            lastRelationScene.current === null ? null : h(
              'div', { hidden: currentViewKind !== 'relations' || nodes.length === 0 },
              h(CytoscapeGraph, {
                ...lastRelationScene.current,
                t,
                active: currentViewKind === 'relations' && nodes.length > 0,
                takeMotion: takeGraphMotion,
                onOpenNote: openNote,
              }),
            ),
            payload === null
              ? h('div', { className: 'sn-muted' }, t('loadingGraph'))
              : // The partition view has no SVG: drawing the graph branch there
                // printed a second, unrelated empty-state under the panel.
                currentViewKind === 'grouping'
              ? null
              : nodes.length === 0
                ? currentScope?.kind === 'all' ? h('div', { className: 'sn-muted' }, t('emptyGraph')) : null
                : [
                    picked.length > 0
                      ? h(
                          'div',
                          { key: 'picked', className: 'sn-row', style: { marginTop: 8 } },
                          h('span', { className: 'sn-muted' }, t('picked', picked.length)),
                          h('button', { type: 'button', className: 'sn-btn', onClick: send }, t('sendDraft')),
                          h(
                            'button',
                            {
                              type: 'button',
                              className: 'sn-btn',
                              onClick: () => {
                                const first = picked[0]
                                if (first !== undefined) openNote(first)
                              },
                            },
                            t('openFirst'),
                          ),
                        )
                      : null,
                    flash !== ''
                      ? h('div', { key: 'flash', className: 'sn-muted', style: { marginTop: 8 } }, flash)
                      : null,
                    h(
                      'div',
                      { key: 'hint', className: 'sn-muted', style: { marginTop: 8, fontSize: 11 } },
                      view?.kind === 'chapter'
                        ? '空节画成虚线圈：这一节还没有 note。点章节/小节可聚焦；点 note 行尾「打开」进编辑。'
                        : t('graphHelp'),
                    ),
                  ],
            ),
          ),
        ),
      )
    }

    // Read only the public projection recorded for this turn. No database
    // lookup, transcript scan or dependency on the background worker's lifetime.
    function QuizCard({ card, ctx, sessionId }) {
      const { t } = useStudyText()
      const [picked, setPicked] = React.useState([])
      const [notice, setNotice] = React.useState('')
      const solution = card.kind === 'solution'
      const steps = solution && Array.isArray(card.steps) ? card.steps : []
      const label = i => t('quizStep', i + 1, steps[i])
      const add = () => {
        const selected = steps.flatMap((_, i) => picked.includes(i) ? [label(i)] : [])
        const result = writeDraft(ctx, sessionId, t('quizHelp', selected.join('\n')))
        setNotice(result.ok ? 'quizAdded' : 'quizError')
        if (result.ok) setPicked([])
      }
      const review = { self: 'quizSelf', independent: 'quizIndependent', codex: 'quizCodex' }[card.reviewer]
      return h('section', { className: 'sn-root sn-quiz', 'data-study-quiz': card.kind },
        h(Styles),
        h('header', null, h('strong', null, t(solution ? 'quizSolution' : 'quizProblem')),
          review ? h('small', null, t(review)) : null),
        h(MarkdownBody, { markdown: card.markdown, t }),
        steps.length ? h('fieldset', null,
          h('legend', null, t('quizPick')),
          ...steps.map((step, i) => h('label', { key: i },
            h('input', { type: 'checkbox', checked: picked.includes(i), onChange: () => {
              setNotice('')
              setPicked(list => list.includes(i) ? list.filter(n => n !== i) : [...list, i])
            } }), label(i))),
          h('footer', null,
            h('button', { type: 'button', className: 'sn-btn primary', disabled: !picked.length, onClick: add }, t('quizAsk')),
            h('small', { role: 'status' }, t(notice || 'quizHint')))) : null)
    }

    /** Client-side truncation, matching `displayLabel()` in src/graph-layout.js. */
    function displayLabel(label, max = 26) {
      const text = String(label ?? '')
      return text.length <= max ? text : `${text.slice(0, max - 1)}…`
    }

    /* ══════════════════════════════════════════════════════════════════════
     * Activation
     * ══════════════════════════════════════════════════════════════════════ */

    return {
      inject: ['betterSidebar', 'slots', 'sidebarRight', 'sidebarRightTabs', 'sessions', 'conversation'],
      async apply(ctx) {
        studyCopy = await import(WEB_ASSET_BASE + 'study-copy.js')
        readerTabs = await import(WEB_ASSET_BASE + 'reader-tabs.js')
        openReader = (sessionId, request) => readerTabs.openReaderResource(ctx.sidebarRight, sessionId, request)
        ctx.effect(
          () =>
            readerTabs.registerReaderTabs(ctx, React, {
              id: TAB.reader,
              title: tabText('reader'),
              description: tabText('readerDescription'),
              order: 30,
              component: ReaderTab,
              loadMaterial: loadReaderMaterial,
            }),
          'study-notes: reader tab',
        )

        ctx.effect(
          () =>
            ctx.betterSidebar.registerTab({
              id: TAB.notes,
              title: tabText('notes'),
              description: tabText('notesDescription'),
              order: 31,
              single: true,
              component: NotesTab,
            }),
          'study-notes: notes tab',
        )

        ctx.effect(
          () =>
            ctx.betterSidebar.registerTab({
              id: TAB.graph,
              title: tabText('graph'),
              description: tabText('graphDescription'),
              order: 32,
              single: true,
              component: GraphTab,
            }),
          'study-notes: graph tab',
        )

        // Reuse the host's turn-local context projection on live updates and replay.
        // The ordinary chat hides the process trace after the answer is complete.
        ctx.inject?.(['uiConversation'], scope => {
          const slot = 'conversation.chat.turnTail'
          scope.slots.inject(slot, () => scope.slots.register({
            name: slot, id: 'study-notes-quiz',
            inject: sessionId => {
              const binding = scope.sessions.binding(sessionId)
              const chat = scope.uiConversation.binding(binding).target('chat')
              return { sessionId, keyedHooks: { quizCalls: turn => chat.getSnapshot().nodes.turnDataSource(Number(turn), 'tool-call') } }
            },
          }, ({ turn, sessionId, useQuizCalls }) => {
            const calls = useQuizCalls(String(turn.turn)) ?? []
            return calls.flatMap(({ root }) => {
              if (root?.name !== 'study_quiz_next' || root.isError) return []
              const card = root.meta?.studyQuiz
              if (!card || typeof card.markdown !== 'string') return []
              return [h(QuizCard, { key: root.callId, card, sessionId, ctx })]
            })
          }))
          scope.slots.inject(slot, () => scope.slots.register({
            name: slot, id: 'study-notes-skill-changes',
            inject: sessionId => {
              const binding = scope.sessions.binding(sessionId)
              const chat = scope.uiConversation.binding(binding).target('chat')
              return { keyedHooks: { skillContexts: turn => chat.getSnapshot().nodes.turnDataSource(Number(turn), 'context') } }
            },
          }, ({ turn, useSkillContexts }) => {
            const contexts = useSkillContexts(String(turn.turn)) ?? []
            const receipts = contexts.filter(node => {
              const { kind, form } = node.source ?? {}
              return kind === 'plugin:study-notes' && form === 'notice'
            })
            if (!receipts.length) return null
            return h('div', { 'data-study-skill-changes': true },
              receipts.map(node => h('div', {
                key: node.seq, style: { fontSize: '0.875em', whiteSpace: 'pre-line', marginBlock: '0.25em' },
              }, node.content.filter(block => block.type === 'text').map(block => block.text).join('\n'))))
          }))
        })

        const sidebar = ctx.betterSidebar
        const revealGraph = (sessionId) => sidebar.openTab({ type: TAB.graph }, { sessionId })
        const revealNote = (sessionId, command) =>
          openSidebarNote(sidebar, sessionId, command.noteId, command.title, `open-note:${command.id}`)
        ctx.slots.inject(DOCK_SLOT, () =>
          ctx.slots.register(
            {
              name: DOCK_SLOT,
              id: 'study-notes-selection',
              order: 10,
              // The dock only gets `sessionId`: the writer needs the context a
              // sidebar tab receives (the plugin ctx and an injection scope are
              // both service-restricted and throw "without inject").
              inject: (sessionId) => ({ sessionId }),
            },
            (props) => h(React.Fragment, null,
              h(SelectionDock, props),
              h(ReaderRequestListener, { sessionId: props.sessionId, ctx }),
              h(SidebarCommandListener, { sessionId: props.sessionId, openGraph: revealGraph, openNote: revealNote }),
            ),
          ),
        )
      },
    }
  },
})
