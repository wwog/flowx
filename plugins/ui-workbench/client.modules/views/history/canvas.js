import { t } from '../../locale.js'
import { h } from '@flowx/client-modules/ui'
import { dropdown } from '@flowx/client-modules/dropdown'
import { renderCancelRun } from '../run-panel.js'
import { icon } from '../../ui/icons.js'
import {
  historyGraphNodes,
  historyLoopLabel,
  isLiveRun,
  historyStepOutcomeText,
  stepNodeTitle,
} from '../../model/history.js'
import { STATUS_LABELS, formatDateTime, shortRev, triggerLabel, truncate } from '../../shared/format.js'
import { renderToast } from '../../ui/toast.js'
import { renderWorld, renderZoomBar } from '../world.js'

export function renderHistoryTopbar(state) {
  const hist = state.history
  const run = hist.run
  return h(
    'header',
    { class: 'fx-topbar fx-history-topbar' },
    h('button', {
      class: 'fx-btn fx-btn-ghost fx-btn-sm',
      'data-action': 'close-history',
      'data-tooltip': t('返回编辑画布'),
    }, icon('back'), t('返回编辑')),
    h('div', { class: 'fx-top-divider' }),
    h(
      'h1',
      { class: 'fx-history-title' },
      h('span', { text: hist.closeTimer != null ? t('运行结果') : isLiveRun(run) ? t('实时运行') : t('执行历史') }),
      hist.workflow?.title ? h('span', { class: 'fx-wf-meta', text: hist.workflow.title }) : null,
    ),
    h('button', {
      class: 'fx-btn fx-btn-sm fx-history-browse', 'data-action': 'browse-runs',
      'data-run-id': hist.runId, 'aria-haspopup': 'dialog',
      'data-tooltip': run ? `${triggerLabel(run)} · ${run.runId}` : t('查询执行历史'),
    }, icon('history'), t('切换运行'),
    run && h('span', { text: `${formatDateTime(run.createdAt)} · ${shortRev(run.runId)}` })),
    h('span', {
      class: 'fx-wf-meta',
      text: run ? `${run.definitionId} · ${shortRev(run.revision)}` : '',
    }),
    h('div', { class: 'fx-top-spacer' }),
    h(
      'div',
      { class: 'fx-top-actions' },
      run ? h('span', { class: `fx-badge ${run.status}`, text: STATUS_LABELS[run.status] || run.status }) : null,
      h('button', {
        class: 'fx-btn fx-btn-ghost fx-btn-sm',
        'data-action': 'refresh-history',
        disabled: hist.loading,
        text: t('刷新'),
      }),
      renderCancelRun(run),
    ),
  )
}

export function renderHistoryCanvasArea(state) {
  const hist = state.history
  const graph = hist.workflow?.graph || null
  const canvasChildren = [h('div', { class: 'fx-grid' })]
  if (graph) canvasChildren.push(renderWorld(state, graph))
  if (hist.loading && !hist.run) {
    canvasChildren.push(
      h('div', { class: 'fx-empty-canvas' }, h('div', { class: 'fx-empty-title', text: t('加载运行详情…') })),
    )
  }
  if (hist.error) {
    canvasChildren.push(
      h(
        'div',
        { class: 'fx-error-banner' },
        hist.error,
        h(
          'div',
          { style: { marginTop: '8px' } },
          h('button', { class: 'fx-btn fx-btn-sm', 'data-action': 'refresh-history', text: t('重试') }),
        ),
      ),
    )
  }
  if (!graph && !hist.loading && !hist.error) {
    const title = t('没有可显示的工作流画布')
    const text = t('找不到这次运行对应的画布版本，仍可在时间线查看步骤记录。')
    canvasChildren.push(
      h(
        'div',
        { class: 'fx-empty-canvas' },
        h('div', { class: 'fx-empty-icon', text: '⌘' }),
        h('div', { class: 'fx-empty-title', text: title }),
        h('div', { class: 'fx-empty-text', text }),
      ),
    )
  }
  const canvas = h('div', { class: 'fx-canvas fx-history-canvas', 'data-canvas': '' }, canvasChildren)
  const overlays = []
  if (graph) overlays.push(renderZoomBar(state))
  const playbar = renderHistoryPlaybar(state)
  if (playbar) overlays.push(playbar)
  overlays.push(renderToast(state))
  return h('section', { class: 'fx-canvas-wrap fx-history-canvas-wrap' }, canvas, overlays)
}

function renderHistoryPlaybar(state) {
  const hist = state.history
  const total = hist.steps.length
  if (total === 0 || isLiveRun(hist.run) || hist.closeTimer != null) return null
  const nodes = historyGraphNodes(state)
  const revealed = Math.max(0, Math.min(total, hist.revealedCount))
  const current = hist.currentStepIndex !== null ? hist.steps[hist.currentStepIndex] : null
  const fullOverview = hist.currentStepIndex === null && revealed >= total
  const countText = fullOverview
    ? t('全览 · 共 {total} 步', { total })
    : revealed >= total
      ? t('全览 · 第 {index} / {total} 步', { index: (hist.currentStepIndex ?? 0) + 1, total })
      : t('第 {revealed} / {total} 步', { revealed, total })
  const info = current
    ? truncate(
        [
          stepNodeTitle(state, current, nodes),
          current.loops?.length ? historyLoopLabel(state, current, nodes, true) : '',
          historyStepOutcomeText(current),
        ]
          .filter(Boolean)
          .join(' · '),
        130,
      )
    : revealed > 0 && revealed < total
      ? t('已显示前 {revealed} 步', { revealed })
      : t('点播放或下一步，按执行顺序逐步查看')
  const playLabel = hist.playing
    ? t('暂停')
    : revealed > 0 && revealed < total
      ? t('继续')
      : t('播放')
  const speed = dropdown({
    label: t('播放速度'), className: 'fx-play-speed', value: hist.speed,
    options: [0.5, 1, 2, 4].map(value => [value, value + '×']),
  })
  speed.dataset.historySpeed = ''
  return h(
    'div',
    { class: 'fx-playbar', 'data-playbar': '' },
    h(
      'div',
      { class: 'fx-playbar-row' },
      h('button', {
        class: 'fx-btn fx-btn-ghost fx-btn-sm',
        'data-action': 'history-overview',
        'data-tooltip': t('回到全览，显示所有步骤'),
        text: t('全览'),
      }),
      h('button', { class: 'fx-icon-btn', 'data-action': 'history-prev', 'data-tooltip': '', 'aria-label': t('上一步') }, icon('prev')),
      h('button', {
        class: 'fx-btn fx-btn-primary fx-btn-sm fx-play-btn',
        'data-action': 'history-play',
      }, icon(hist.playing ? 'pause' : 'play', 14), playLabel),
      h('button', { class: 'fx-icon-btn', 'data-action': 'history-next', 'data-tooltip': '', 'aria-label': t('下一步') }, icon('next')),
      h('span', { class: 'fx-playbar-count', text: countText }),
      h('span', { class: 'fx-playbar-info', text: info }),
      speed,
    ),
    h(
      'div',
      { class: 'fx-playbar-progress' },
      h('span', { style: { width: `${total > 0 ? Math.round((revealed / total) * 100) : 0}%` } }),
    ),
  )
}
