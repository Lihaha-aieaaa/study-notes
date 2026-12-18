/** URL prefix owned by this plugin. Also the same-origin base for `image.src`. */
export const ASSET_PREFIX = '/study-notes/assets'

/**
 * One figure reference: `<materialId>/<label>.<ext>`.
 *
 * Deliberately narrow: no query, no `..`, no absolute prefix, no Windows
 * drive letter, no percent-encoding. Anything the extractor did not produce
 * is not a figure reference.
 */
export const FIGURE_REF_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._-]*\.(png|jpe?g|webp|gif|svg)$/i

/**
 * Normalise anything a caller might hold — a reference, an asset URL, a full
 * `http://host/study-notes/assets/...` URL — into a bare reference.
 *
 * @param {unknown} value
 * @returns {string|null} The reference, or null when it is not one.
 */
export function figureRef(value) {
  if (typeof value !== 'string') return null
  let ref = value.trim()
  if (ref === '') return null
  const marker = `${ASSET_PREFIX}/`
  const index = ref.indexOf(marker)
  if (index !== -1) ref = ref.slice(index + marker.length)
  ref = ref.replace(/^\/+/, '')
  const query = ref.search(/[?#]/)
  if (query !== -1) ref = ref.slice(0, query)
  if (ref.split('/').some((segment) => segment === '..' || segment === '.')) return null
  return FIGURE_REF_PATTERN.test(ref) ? ref : null
}

/**
 * The same-origin URL for a figure reference, safe to drop into an `img.src`
 * or a GenUI `image` component.
 *
 * @param {unknown} value Reference, asset URL, or absolute URL.
 * @returns {string|null}
 */
export function figureUrl(value) {
  const ref = figureRef(value)
  return ref === null ? null : `${ASSET_PREFIX}/${ref}`
}
