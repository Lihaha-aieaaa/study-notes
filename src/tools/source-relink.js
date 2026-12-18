import { relinkMaterial } from '../ingest/registry.js'
import { defineTool } from './define.js'

export function createSourceRelinkTool({ db, now }) {
  return defineTool({
    name: 'study_source_relink',
    description: '按用户明确指定的新位置修复已登记资料。资料移走或改名时，给旧资料编号和新绝对路径。校验文件内容后保留笔记页码及证据；新位置已有同一文件的登记时合并登记，旧链接仍可打开。',
    parameters: {
      type: 'object',
      required: ['materialId', 'path'],
      additionalProperties: false,
      properties: {
        materialId: { type: 'string', description: '原资料的完整编号。' },
        path: { type: 'string', description: '移动或重命名后的文件绝对路径。' },
      },
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          ok: { type: 'boolean' },
          code: { type: 'string' },
          message: { type: 'string' },
          materialId: { type: 'string' },
          path: { type: 'string' },
          merged: { type: 'boolean' },
        },
      },
    },
    text: result => result.ok ? `资料已连到 ${result.path}（${result.materialId}）。` : result.message,
    execute(args) {
      return relinkMaterial(db, String(args.materialId ?? '').trim(), String(args.path ?? '').trim(), now?.())
    },
  })
}
