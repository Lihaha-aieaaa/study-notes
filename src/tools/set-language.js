import { defineTool } from './define.js'

export function createSetLanguageTool(setLanguage) {
  return defineTool({
    name: 'study_set_language',
    description: '用户明确要求切换 DSH 界面语言时调用，例如「把界面切成英文」或 “switch the UI to Chinese”。这个工具设置界面语言。只要求改变对话回复语言时，直接用指定语言回复。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: { language: { type: 'string', enum: ['zh', 'en'], description: 'zh 为中文，en 为英文' } },
      required: ['language'],
    },
    text: ({ ok, language, code }) => ok
      ? language === 'en' ? 'The interface language is set to English.' : '界面语言已设为中文。'
      : code === 'unsupported-language' ? '请选择中文或英文。' : '宿主未确认语言切换，请检查 DSH 的语言设置。',
    async execute({ language }) {
      if (language !== 'zh' && language !== 'en') return { ok: false, code: 'unsupported-language' }
      if (await setLanguage?.(language) !== true) return { ok: false, code: 'language-not-confirmed' }
      return { ok: true, language }
    },
  })
}
