/**
 * `study_export_md` — 把 note 导成 Obsidian 能读的 `.md` 文件夹（t56）。
 *
 * 只读：不写库、不监听、不回写。导出报告里四个数字（文件数 / 可点链接 /
 * 页链接降级 / 未创建目标）就是给用户看「这次导出能点多少、多少只是文字」的。
 *
 * @module study-notes/tools/export-md
 */
import { resolveDataDir } from '../paths.js'
import { exportNotes } from '../export-md.js'
import { defineTool } from './define.js'

/**
 * @param {{ db: import('node:sqlite').DatabaseSync, paths?: any, now?: () => string }} deps
 * @returns {object}
 */
export function createExportMdTool(deps) {
  return defineTool({
    name: 'study_export_md',
    description:
      '把笔记只读导出成一个 .md 文件夹，给 Obsidian 直接打开看（一个 note 一个文件，文件名就是标题）。'
      + 'note↔note 的 `[[标题]]` 原样保留、在 Obsidian 里点得动；页码链接 `[[P.42]]` **原样保留**（页不是 .md 文件，Obsidian 里显示成未创建的链接），不生成占位文件、不改写文字；'
      + '还没创建的 note 链接也原样保留（虚链接）。每份文件带 frontmatter（id / tags / 来源资料与页码 / 创建时间 / 版本）。'
      + '**单向快照**：不双向同步、不监听文件、不回写库；同样内容重复导出结果一致（只有 exported_at 会变）。'
      + 'outDir 省略时写到数据目录下的 export/ 里。',
    parameters: {
      type: 'object',
      properties: {
        outDir: {
          type: 'string',
          description: '输出目录（绝对路径，或相对数据目录）。省略时用 <数据目录>/export。',
        },
      },
      required: [],
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: true,
        properties: {
          ok: { type: 'boolean' },
          outDir: { type: 'string' },
          files: { type: 'integer' },
          noteFiles: { type: 'integer' },
          clickableLinks: { type: 'integer' },
          pageLinks: { type: 'integer' },
          pendingLinks: { type: 'integer' },
          message: { type: 'string' },
        },
      },
    },
    text: (value) => value?.message ?? `导出 ${value?.files ?? 0} 个文件。`,
    execute(args) {
      const dataDir = deps.paths?.dataDir ?? resolveDataDir()
      const raw = String(args?.outDir ?? '').trim()
      const outDir = raw === ''
        ? `${dataDir}/export`
        : (raw.startsWith('/') ? raw : `${dataDir}/${raw}`)
      const report = exportNotes(deps.db, { outDir, now: deps.now?.() })
      return {
        ok: true,
        outDir: report.outDir,
        files: report.files,
        noteFiles: report.noteFiles,
        clickableLinks: report.clickableLinks,
        pageLinks: report.pageLinks,
        pendingLinks: report.pendingLinks,
        written: report.written,
        message: `${report.note} 目录：${report.outDir}`,
      }
    },
  })
}
