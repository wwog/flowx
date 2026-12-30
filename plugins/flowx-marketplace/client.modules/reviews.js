import { t } from './locale.js'
import { apiRequest, h } from '@flowx/client-modules/ui'
import { confirmModal } from '@flowx/client-modules/modal'

const labels = { get APPROVED() { return t('已批准') }, get CHANGES_REQUESTED() { return t('要求修改') }, get COMMENTED() { return t('评论') }, get DISMISSED() { return t('已撤销') } }
const states = { get draft() { return t('草稿') }, get self() { return t('本人提交') }, get pending() { return t('待审核') }, get approved() { return t('已批准') }, get changes() { return t('已要求修改') } }
const files = { get added() { return t('新增') }, get removed() { return t('删除') }, get modified() { return t('修改') }, get renamed() { return t('重命名') } }

export function reviewPanel({ signal, actions, button, link, run, onCount, onDecision, scrollContainer }) {
  const queue = h('div', { class: 'fx-post-list' })
  const detail = h('div', { class: 'fx-post-form', hidden: true })
  const refresh = button(t('刷新 PR'), () => run(() => list(page), t('正在刷新…')))
  const node = h('div', { class: 'fx-post-form' },
    actions(h('strong', { text: t('审核 PR') }), refresh), queue, detail)
  let page = 1
  const post = (action, body) => apiRequest('/marketplace/reviews/' + action, {
    method: 'POST', body, signal, headers: { 'x-flowx-apps': '1' },
  })
  async function list(next = 1) {
    const { items, more, count } = await post('list', { page: next })
    if (signal.aborted) return
    const top = scrollContainer.scrollTop
    onCount(count)
    const same = !queue.hidden && page === next
    page = next
    queue.hidden = false
    detail.hidden = true
    detail.replaceChildren()
    const rows = items.map(pr => h('article', {},
      h('div', {}, h('strong', { text: '#' + pr.number + ' · ' + pr.title }),
        h('p', { text: '@' + pr.author + ' · ' + pr.head.slice(0, 8) + ' · ' + states[pr.status] })),
      actions(link('GitHub', pr.url), button(t('查看变更'), () => run(() => read(pr), t('正在读取差异与检查结果…')), true))))
    if (!items.length) rows.push(h('p', { text: page === 1 ? t('暂无待审核的 PR') : t('已到最后一页') }))
    if (more || page > 1) rows.push(actions(
      page > 1 && button(t('上一页'), () => run(() => list(page - 1))),
      more && button(t('下一页'), () => run(() => list(page + 1)))))
    queue.replaceChildren(...rows)
    scrollContainer.scrollTop = same ? top : 0
  }

  async function read(pr) {
    const revision = { number: pr.number, head: pr.head, base: pr.base }
    const data = await post('detail', revision)
    if (signal.aborted) return
    const reference = '#' + pr.number + ' · ' + pr.head.slice(0, 8)
    const result = h('pre', { hidden: true })
    const body = h('textarea', { rows: 5, class: 'fx-plugin-input', 'aria-label': t('审核意见'),
      placeholder: t('填写公开意见。要求修改时，请指出位置和修改建议。') })
    const copy = button(t('追加到审核意见'), () => {
      body.value += (body.value ? '\n\n' : '') + result.textContent
    })
    copy.hidden = true
    const confirm = (title, message, action) => confirmModal(detail, {
      title: title + ' · ' + reference, message, action,
    })
    const ai = button(t('AI 辅助审核'), () => run(async () => {
      if (!await confirm(t('AI 辅助审核'), t('将 PR 说明和可见差异发送给 Codex 进行只读分析。建议仅供你查看，不会自动评论、批准或合并。'), t('生成建议'))) return
      const response = await post('ai', { ...revision, confirm: true })
      if (signal.aborted) return
      const top = scrollContainer.scrollTop
      result.textContent = response.suggestion
      result.hidden = copy.hidden = false
      scrollContainer.scrollTop = top
      return t('已生成建议，请核实后再决定是否公开。')
    }, t('等待 Codex 分析…')))
    ai.disabled = !data.ai
    function decide(label, event, primary = false) {
      return button(label, () => run(async () => {
        const text = body.value.trim()
        if (!text && event !== 'APPROVE') throw new Error(t('请先填写审核意见'))
        if (!await confirm(label, t('将以你的 GitHub 账号公开提交本次审核。') + (text ? '\n\n' + text : t('批准后仍需单独确认合并。')), t('确认提交'))) return
        await post('submit', { ...revision, event, body: text, confirm: true })
        if (signal.aborted) return
        if (event !== 'COMMENT') void onDecision()
        body.value = ''
        if (event === 'APPROVE') {
          approve.disabled = true
          merge.disabled = false
          status.textContent = t('已批准当前版本，可确认合并。')
        } else if (event === 'REQUEST_CHANGES') {
          approve.disabled = !!data.block
          merge.disabled = true
          status.textContent = t('已要求修改，等待投稿人更新。')
        }
        return t('审核意见已提交到 GitHub')
      }), primary)
    }
    const status = h('p', { text: data.block || (data.approved ? t('检查已通过 · 已批准当前版本') : t('市场检查已通过')) })
    const approve = decide(t('批准 PR'), 'APPROVE', true)
    approve.disabled = !!data.block || data.approved
    const merge = button(t('合并 PR'), () => run(async () => {
      if (!await confirm(t('合并到 main'), t('将此版本合并到 wwog/flowx-marketplace 的 main。GitHub Actions 随后会更新市场索引。'), t('确认合并'))) return
      await post('merge', { ...revision, confirm: true })
      if (signal.aborted) return
      merge.disabled = true
      await list()
      return t('已合并。GitHub Actions 发布索引后，刷新市场即可查看。')
    }))
    merge.disabled = !data.canMerge
    const changes = data.files.map(f => h('details', {},
      h('summary', { text: (files[f.status] || f.status) + ' · ' + f.path + '   +' + f.added + ' −' + f.deleted }),
      f.partial && h('p', { text: t('差异不完整或为二进制文件，请在 GitHub 复核。') }),
      f.patch && h('pre', { text: f.patch })))
    detail.replaceChildren(
      actions(button(t('返回列表'), () => run(() => list(page))), link(t('在 GitHub 打开'), pr.url)),
      h('div', {}, h('strong', { text: '#' + pr.number + ' · ' + data.title }),
        h('p', { text: '@' + data.author + ' · ' + data.head.slice(0, 8) + ' → main' }), status),
      ...(data.description ? [h('details', {}, h('summary', { text: t('PR 说明') }), h('pre', { text: data.description }))] : []),
      h('details', { open: true }, h('summary', { text: t('变更文件 · ') + changes.length }),
        data.incomplete && h('p', { text: t('部分文件未完整展示。AI 只能看到下方差异，请在 GitHub 核对完整内容。') }),
        h('div', { class: 'fx-review-files' }, changes)),
      ...data.history.map(r => h('details', {},
        h('summary', { text: (labels[r.state] || r.state) + (r.current ? t(' · 当前版本') : t(' · 较早版本')) }),
        h('pre', { text: r.body || t('未填写意见') }))),
      actions(ai, copy, !data.ai && h('small', { text: t('启用 Codex 助手后可使用 AI 辅助审核') })), result,
      h('label', {}, t('审核意见'), body),
      actions(decide(t('发表评论'), 'COMMENT'), !data.self && decide(t('要求修改'), 'REQUEST_CHANGES'), !data.self && approve, merge))
    queue.hidden = true
    detail.hidden = false
    scrollContainer.scrollTop = 0
  }
  return { node, list }
}
