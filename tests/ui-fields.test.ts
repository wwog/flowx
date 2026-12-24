/// <reference lib="dom" />
import test from 'node:test'
import assert from 'node:assert/strict'
// @ts-expect-error browser JS
import { runSnapshot } from '../plugins/ui-workbench/client.modules/model/trace.js'
import { installDom } from './dom.ts'
import type { Context } from '@flowx/kernel'
import type { WorkflowGraphNode } from '@flowx/sdk'
import { apply as jira } from '../packages/node-jira/src/index.ts'
import { apply as tapd } from '../packages/node-tapd/src/index.ts'
import { apply as agent } from '../packages/node-agent/src/index.ts'
import { apply as js } from '../packages/node-js/src/index.ts'
import type { AnyNodeDefinition } from '../packages/runtime/src/nodes.ts'
// @ts-expect-error browser JS
import { onInput, onChange } from '../plugins/ui-workbench/client.modules/events/forms.js'
// @ts-expect-error browser JS
import { renderEditorPanel } from '../plugins/ui-workbench/client.modules/views/inspector.js'
// @ts-expect-error browser JS
import { variableOptions } from '../plugins/ui-workbench/client.modules/model/variables.js'

const nodeMeta: unknown[] = []
for (const apply of [js, jira, tapd, agent]) {
  apply({ nodes: { register(n: AnyNodeDefinition) {
    nodeMeta.push({ name: n.name, title: n.title, inputSchema: n.input.toJSONSchema({ io: 'input' }), outputSchema: n.output.toJSONSchema() })
  } } } as unknown as Context)
}
const tick = () => new Promise(resolve => setImmediate(resolve))

test('inspector selects Jira options, preserves labels, inserts described variables and autosaves', async t => {
  t.after(installDom())
  const nodes: WorkflowGraphNode[] = [
    { id: 'task-2', type: 'jira.get' }, { id: 'script', type: 'js', config: { code: 'return { comment:  }' } },
    { id: 'send', type: 'jira.comment', config: { body: '处理：。' } },
    { id: 'move', type: 'jira.transition', config: {} },
    { id: 'detail', type: 'tapd.get', config: {} },
    { id: 'fix', type: 'agent.call', config: { strategy: 'resume' } },
  ]
  const draft = { nodes, edges: nodes.slice(1).map((n, i) => ({ from: nodes[i]!.id, to: n.id })) }
  const workflow = { id: 'fields', graph: draft }
  const state = { draft, workflow, nodeMeta, triggerMeta: [], history: { open: false }, selectedNodeId: '' }
  const app = { state }
  const options = { site: ['s1', 'Team'], project: ['APP', 'Application'], issue: ['APP-2', '事项二'], transition: ['22', '完成'] }
  const saves: WorkflowGraphNode[][] = []
  const requests: Record<string, string>[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url === '/api/agent') return Response.json({
      projects: [{ id: 'p1', name: 'Repo', cwd: '/tmp/test' }, { id: 'p2', name: 'Other', cwd: '/tmp/other' }],
      providers: [{ id: 'codex', name: 'Codex' }],
      chats: [
        { id: 'morning', project: '', provider: 'codex', title: '早安', resumable: true },
        { id: 'ok', project: 'p1', provider: 'codex', title: 'Fix', resumable: true },
        { id: 'other', project: 'p2', provider: 'codex', title: 'Other', resumable: true },
        { id: 'old', project: 'p1', provider: 'codex', title: 'Legacy', resumable: false },
      ],
    })
    const body = JSON.parse(String(init.body))
    if (url === '/api/apps/tapd/options') {
      requests.push(body)
      const value = { project: '42', kind: 'story', issue: '11' }[body.field as string]
      return Response.json({ items: [{ value, label: value }] })
    }
    if (url === '/api/apps/jira/options') {
      requests.push(body)
      const [value, label] = options[body.field as keyof typeof options]
      return Response.json({ items: [{ value, label }] })
    }
    saves.push(body.nodes)
    return Response.json({ workflow })
  })
  document.body.addEventListener('input', event => onInput(app, event))
  document.body.addEventListener('change', event => onChange(app, event))
  const open = (id: string) => {
    state.selectedNodeId = id
    document.body.replaceChildren(renderEditorPanel(state))
  }
  const find = (selector: string) => document.querySelector<HTMLInputElement>(selector)!
  async function choose(title: string, value: string) {
    find('[aria-label="选择' + title + '"]').click()
    await tick()
    find('[data-option="' + value + '"]').click()
    await tick()
  }
  open('move')
  await choose('站点', 's1')
  await choose('项目', 'APP')
  await choose('事项', 'APP-2')
  await choose('目标状态', '22')
  assert.deepEqual(requests.at(-1), { field: 'transition', site: 's1', project: 'APP', issue: 'APP-2', search: '' })
  assert.equal(saves.at(-1)![3]!.config!.transition, '22')
  open('move')
  assert.equal(find('.fx-choice').textContent, 'Team')
  assert.match(document.body.textContent, /事项二/)
  find('[aria-label="事项"]').closest('.fx-field')!.querySelector<HTMLButtonElement>('.fx-add-variable')!.click()
  await tick()
  find('[data-option="task-2.id"]').click()
  assert.equal(nodes[3]!.config!.issue, '{{task-2.id}}')
  assert.equal(nodes[3]!.config!.transition, undefined)
  assert.equal(nodes[3]!.fieldLabels!.transition, undefined)
  find('.fx-field-row .fx-mini').click()
  assert.equal(nodes[3]!.config!.project, undefined)
  assert.equal(nodes[3]!.config!.issue, '{{task-2.id}}')
  open('script')
  const code = find('[data-config-key="code"]')
  code.setSelectionRange(18, 18)
  find('.fx-add-variable').click()
  await tick()
  assert.equal(find('[data-option="send"]'), null)
  assert.match(find('[data-option="prev.title"]').textContent, /事项标题/)
  find('[data-option="task-2.title"]').click()
  assert.equal(nodes[1]!.config!.code, 'return { comment: ctx["task-2"].title }')
  Array.from(document.querySelectorAll('button')).find(b => b.textContent?.includes('添加输出变量'))!.click()
  find('[aria-label="变量名"]').value = 'comment'
  const hint = find('[aria-label="变量说明"]')
  hint.value = '处理结果'
  hint.dispatchEvent(new window.Event('change', { bubbles: true }))
  open('send')
  const body = find('[data-config-key="body"]')
  body.setSelectionRange(3, 3)
  body.closest('.fx-field')!.querySelector<HTMLButtonElement>('.fx-add-variable')!.click()
  await tick()
  const search = find('[type="search"]')
  search.value = '处理结果'
  search.dispatchEvent(new window.Event('input', { bubbles: true }))
  assert.equal(document.querySelectorAll('.fx-option').length, 1)
  find('[data-option="script.comment"]').click()
  await tick()
  assert.equal(saves.at(-1)![2]!.config!.body, '处理：{{script.comment}}。')
  open('detail')
  await choose('项目', '42')
  await choose('事项类别', 'story')
  await choose('事项', '11')
  assert.deepEqual(requests.at(-1), { project: '42', kind: 'story', field: 'issue', search: '' })
  assert.equal(saves.at(-1)![4]!.config!.issue, '11')
  open('fix')
  const strategy = find('[data-config-key="strategy"]')
  assert.equal(strategy.textContent, '指定会话续聊')
  strategy.click()
  assert.match(find('[role=listbox]').textContent!, /按任务复用/)
  document.body.dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true }))
  assert.equal(find('[role=listbox]'), null)
  await choose('本地项目', 'p1')
  find('[aria-label="选择会话"]').click()
  await tick()
  assert.equal(document.querySelectorAll('.fx-option').length, 1)
  find('[data-option="ok"]').click()
  await tick()
  assert.equal(saves.at(-1)![5]!.config!.chat, 'ok')
  await choose('本地项目', 'p2')
  assert.equal(nodes[5]!.config!.chat, undefined)
  assert.equal(find('[data-config-key="project"]').closest('.fx-field')!.querySelector('.fx-field-req'), null)
  await choose('本地项目', '')
  assert.equal(saves.at(-1)![5]!.config!.project, undefined)
  assert.equal(nodes[5]!.fieldLabels?.project, undefined)
  await choose('会话', 'morning')
  assert.equal(saves.at(-1)![5]!.config!.chat, 'morning')
  await choose('本地项目', 'p1')
  assert.equal(nodes[5]!.config!.chat, undefined)
})

test('variable chooser expands nested upstream schema and run samples, and excludes loop back edges', () => {
  const nodes = [{ id: 'list', type: 'jira.list' }, { id: 'each', type: 'flow.foreach', config: { items: '{{list.items}}' } },
    { id: 'edit', type: 'js' }, { id: 'next', type: 'js' }, { id: 'end', type: 'js' }]
  const edges = [{ from: 'list', to: 'each' }, { from: 'each', fromPort: 'body', to: 'edit' },
    { from: 'edit', to: 'next' }, { from: 'next', to: 'each' }, { from: 'each', fromPort: 'done', to: 'end' }]
  const state = { nodeMeta, draft: { nodes, edges }, runInputText: '{"note":"ok"}', latest: runSnapshot({ run: { status: 'completed' }, events: [
    { type: 'step/completed', data: { callIndex: 1, attempt: 1, node: 'list', graph: { nodeId: 'list' }, output: { extra: { name: 'data' } } } },
  ] }) }
  const paths = variableOptions(state, nodes[2]).map((item: { path: string }) => item.path)
  for (const path of ['loop.item.id', 'loop.index', 'list.items.0.title', 'list.extra.name', 'input.note']) assert.ok(paths.includes(path), path)
  for (const path of ['next', 'each', 'end', 'edit']) assert.ok(!paths.includes(path), path)
  assert.ok(!variableOptions(state, nodes[4]).some((v: { path: string }) => v.path.startsWith('loop.')))
})
