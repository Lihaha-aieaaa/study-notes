/**
 * Tool definitions, built to the Host's registry contract.
 *
 * Why not `defineTool` from `@deepseek-ai/dsh-tools`: this plugin ships with
 * **zero dependencies** (that is the whole storage/portability argument, see
 * README §6.9), and that package lives inside the running Host, not in the
 * plugin's own tree. What the registry actually consumes, read off the Host
 * implementation (`@deepseek-ai/dsh-tools` `lib/index.js`: `register()` at
 * ~2974, `schemaOf()` at ~3135, and `defineTool()`'s returned object at ~838),
 * is exactly:
 *
 * ```js
 * { name, description, parameters /* JSON Schema, object root *\/,
 *   output: { schema /* JSON Schema *\/, render(args, value) },
 *   execute(args, exec), timeoutMs?, presentCall? }
 * ```
 *
 * So this module produces that object and validates the schema subset the
 * registry enforces (`assertSupportedJsonSchema`): one `type`, `properties`,
 * `required`, `additionalProperties`, `items`, type-correct `enum`/`const`,
 * `oneOf`, plus the annotations `description` / `title` / `default` /
 * `examples`. Anything outside the subset fails **here**, at module load,
 * instead of silently at registration inside the Host.
 *
 * @module study-notes/tools/define
 */

/** Keywords the Host's enforced JSON Schema subset accepts. */
export const ALLOWED_KEYWORDS = Object.freeze([
  'type',
  'oneOf',
  'properties',
  'required',
  'additionalProperties',
  'items',
  'enum',
  'const',
  'description',
  'title',
  'default',
  'examples',
])

/** JSON types the subset knows. */
export const SCHEMA_TYPES = Object.freeze(['object', 'array', 'string', 'number', 'integer', 'boolean', 'null'])

const KEYWORD_SET = new Set(ALLOWED_KEYWORDS)

/**
 * Throw when a schema uses a keyword or shape the Host would reject.
 *
 * @param {unknown} schema
 * @param {string} where Path used in the error message (`study_x.parameters`).
 * @param {{ objectRoot?: boolean }} [options]
 * @returns {void}
 */
export function assertSupportedSchema(schema, where, options = {}) {
  walk(schema, where, options.objectRoot === true)
}

/**
 * @param {unknown} schema
 * @param {string} where
 * @param {boolean} requireObject
 * @returns {void}
 */
function walk(schema, where, requireObject) {
  if (schema === null || typeof schema !== 'object' || Array.isArray(schema)) {
    throw new TypeError(`${where}: a schema must be a plain object`)
  }
  const record = /** @type {Record<string, unknown>} */ (schema)
  for (const key of Object.keys(record)) {
    if (!KEYWORD_SET.has(key)) {
      throw new TypeError(`${where}: unsupported schema keyword "${key}" (allowed: ${ALLOWED_KEYWORDS.join(', ')})`)
    }
  }
  const type = record.type
  if (type !== undefined) {
    if (typeof type !== 'string' || !SCHEMA_TYPES.includes(type)) {
      throw new TypeError(`${where}: unsupported type ${JSON.stringify(type)}`)
    }
  } else if (record.oneOf === undefined && (record.properties !== undefined || record.required !== undefined)) {
    throw new TypeError(`${where}: "properties"/"required" need an explicit type: "object"`)
  }

  if (requireObject && type !== 'object') {
    throw new TypeError(`${where}: tool parameters must be an object-rooted schema, got ${JSON.stringify(type ?? '(none)')}`)
  }

  if (record.additionalProperties !== undefined && typeof record.additionalProperties !== 'boolean') {
    throw new TypeError(`${where}.additionalProperties: only a boolean is supported`)
  }
  if (record.required !== undefined) {
    if (type !== 'object') throw new TypeError(`${where}.required: only valid on an object schema`)
    if (!Array.isArray(record.required) || record.required.some((name) => typeof name !== 'string')) {
      throw new TypeError(`${where}.required: must be an array of property names`)
    }
    const properties = record.properties
    if (properties !== undefined) {
      for (const name of record.required) {
        if (!Object.hasOwn(properties, name)) {
          throw new TypeError(`${where}.required: "${name}" is not a declared property`)
        }
      }
    }
  }
  if (record.properties !== undefined) {
    if (type !== 'object') throw new TypeError(`${where}.properties: only valid on an object schema`)
    if (record.properties === null || typeof record.properties !== 'object' || Array.isArray(record.properties)) {
      throw new TypeError(`${where}.properties: must be an object`)
    }
    for (const [name, child] of Object.entries(record.properties)) {
      walk(child, `${where}.properties.${name}`, false)
    }
  }
  if (record.items !== undefined) {
    if (type !== 'array') throw new TypeError(`${where}.items: only valid on an array schema`)
    walk(record.items, `${where}.items`, false)
  }
  if (record.enum !== undefined) {
    if (!Array.isArray(record.enum) || record.enum.length === 0) {
      throw new TypeError(`${where}.enum: must be a non-empty array`)
    }
    for (const value of record.enum) {
      if (type !== undefined && !matchesType(type, value)) {
        throw new TypeError(`${where}.enum: value ${JSON.stringify(value)} is not a ${type}`)
      }
    }
  }
  if (record.oneOf !== undefined) {
    if (!Array.isArray(record.oneOf) || record.oneOf.length === 0) {
      throw new TypeError(`${where}.oneOf: must be a non-empty array of schemas`)
    }
    record.oneOf.forEach((child, index) => walk(child, `${where}.oneOf[${index}]`, false))
  }
  if (record.default !== undefined && type !== undefined && !matchesType(type, record.default)) {
    throw new TypeError(`${where}.default: ${JSON.stringify(record.default)} is not a ${type}`)
  }
}

/**
 * @param {string} type
 * @param {unknown} value
 * @returns {boolean}
 */
function matchesType(type, value) {
  switch (type) {
    case 'string':
      return typeof value === 'string'
    case 'number':
      return typeof value === 'number' && Number.isFinite(value)
    case 'integer':
      return Number.isInteger(value)
    case 'boolean':
      return typeof value === 'boolean'
    case 'null':
      return value === null
    case 'array':
      return Array.isArray(value)
    case 'object':
      return value !== null && typeof value === 'object' && !Array.isArray(value)
    default:
      return false
  }
}

/**
 * Build one registry-ready tool definition.
 *
 * `text` renders the model-facing answer. Every tool here returns structured
 * data **and** a short human-readable rendering, because a tool result is also
 * what the user reads in the conversation.
 *
 * @param {{
 *   name: string,
 *   description: string,
 *   parameters: Record<string, unknown>,
 *   output?: Record<string, unknown>,
 *   text?: (value: any, args: any) => string,
 *   execute: (args: any, exec: any) => Promise<any> | any,
 *   timeoutMs?: number,
 *   presentCall?: (args: any) => any,
 * }} options
 * @returns {object}
 */
export function defineTool(options) {
  if (typeof options.name !== 'string' || options.name === '') throw new TypeError('tool name is required')
  if (typeof options.description !== 'string' || options.description.length < 10) {
    throw new TypeError(`tool ${options.name}: description must explain what the tool does`)
  }
  assertSupportedSchema(options.parameters, `${options.name}.parameters`, { objectRoot: true })
  const outputSchema = options.output?.schema ?? { type: 'object', additionalProperties: true }
  assertSupportedSchema(outputSchema, `${options.name}.output.schema`)

  const render = options.text ?? ((value) => JSON.stringify(value, null, 2))

  const definition = {
    name: options.name,
    description: options.description,
    parameters: options.parameters,
    output: {
      schema: outputSchema,
      render(_args, value) {
        try {
          return [{ type: 'text', text: render(value) }]
        } catch {
          return [{ type: 'text', text: '' }]
        }
      },
    },
    async execute(args, exec) {
      return options.execute(args, exec)
    },
  }
  if (Number.isFinite(options.timeoutMs) && options.timeoutMs > 0) definition.timeoutMs = options.timeoutMs
  if (typeof options.presentCall === 'function') definition.presentCall = options.presentCall
  return definition
}
