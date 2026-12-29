import { HttpError } from '@flowx/server'
import type { Question } from './provider.ts'

// Keep display pairs and the plain-text prompt in the same order, even for multiline questions.
export function answerMessage(questions: Question[] | undefined, answers: unknown) {
  if (!questions?.length || questions.some(q => q.secret)) {
    throw new HttpError(409, 'EXPIRED', '当前提问已失效，请检查最新消息')
  }
  if (!answers || typeof answers !== 'object' || Array.isArray(answers)) {
    throw new HttpError(400, 'INVALID_AGENT_INPUT', '请按问题 ID 提交回答')
  }
  const responses = questions.flatMap(q => {
    const answer = (answers as Record<string, unknown>)[q.id]
    // Only an explicit skip may omit a question from the message.
    if (answer === null) return []
    if (typeof answer !== 'string' || !answer.trim() || answer.length > 8192) {
      throw new HttpError(400, 'INVALID_AGENT_INPUT', '请逐题回答或跳过，每题最多 8192 个字符')
    }
    return [{ question: q.text, answer: answer.trim() }]
  })
  if (!responses.length) throw new HttpError(400, 'INVALID_AGENT_INPUT', '请至少回答一题')
  const text = responses.map(pair => pair.question + ' ' + pair.answer).join('\n')
  if (text.length > 200000) throw new HttpError(400, 'INVALID_AGENT_INPUT', '请缩短回答')
  return { text, responses, images: [] }
}
