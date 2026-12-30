import { defineMessages } from '@flowx/client-modules/i18n'

// The keys match the host declarations exactly, including punctuation.
export const translate = defineMessages({
  zh: { Uppercase: '转为大写', 'Convert text to uppercase.': '将文本转换为大写。', 'Source text': '原始文本' },
  en: { Uppercase: 'Uppercase', 'Convert text to uppercase.': 'Convert text to uppercase.', 'Source text': 'Source text' },
})

export function apply() {}
