export const inject = ['slots']

const CSS = `
:root {
  color-scheme: light;
  --fx-bg: #f4f6fa;
  --fx-panel: #ffffff;
  --fx-border: #dfe4ee;
  --fx-ink: #172033;
  --fx-muted: #63708a;
  --fx-accent: #3556d8;
  --fx-accent-soft: #eef2ff;
  --fx-good: #15803d;
  --fx-warn: #a16207;
  --fx-bad: #b42318;
  --fx-mono: ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace;
}
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; background: var(--fx-bg); color: var(--fx-ink); }
body {
  font: 14px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC",
    "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
}
button, input, textarea { font: inherit; }
button { cursor: pointer; }
.fx-shell-header {
  display: flex; align-items: baseline; gap: 14px;
  padding: 16px 26px; color: #fff; background: #182443;
}
.fx-brand { font-size: 19px; font-weight: 700; letter-spacing: 0.02em; }
.fx-brand-sub { color: #b8c4e2; font-size: 12px; }
.fx-shell-main { max-width: 1440px; margin: 0 auto; padding: 22px 26px 48px; }
.fx-empty { color: var(--fx-muted); padding: 40px 0; text-align: center; }
.fx-error {
  margin: 12px 0; padding: 12px 14px; border: 1px solid #f2b8b5;
  background: #fef3f2; color: var(--fx-bad); border-radius: 8px;
  font-family: var(--fx-mono); font-size: 12px; white-space: pre-wrap; overflow: auto;
}
.fx-wb { display: flex; flex-direction: column; gap: 18px; }
.fx-toolbar { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
.fx-toolbar h2 { margin: 0; font-size: 16px; }
.fx-toolbar .fx-spacer { flex: 1; }
.fx-muted { color: var(--fx-muted); }
.fx-small { font-size: 12px; }
.fx-btn {
  border: 1px solid var(--fx-border); background: var(--fx-panel); color: var(--fx-ink);
  border-radius: 7px; padding: 5px 12px;
}
.fx-btn:hover { border-color: #b8c3dd; background: #f8faff; }
.fx-btn-primary { background: var(--fx-accent); border-color: var(--fx-accent); color: #fff; }
.fx-btn-primary:hover { background: #2947c1; border-color: #2947c1; }
.fx-btn-danger { color: var(--fx-bad); }
.fx-defs { display: flex; flex-wrap: wrap; gap: 10px; }
.fx-def {
  display: flex; align-items: center; gap: 12px; padding: 10px 12px 10px 15px;
  border: 1px solid var(--fx-border); background: var(--fx-panel); border-radius: 10px;
}
.fx-def-name { font-weight: 600; }
.fx-def-meta { color: var(--fx-muted); font-size: 12px; font-family: var(--fx-mono); }
.fx-columns { display: grid; grid-template-columns: minmax(260px, 340px) minmax(0, 1fr); gap: 18px; align-items: start; }
@media (max-width: 900px) { .fx-columns { grid-template-columns: 1fr; } }
.fx-panel {
  background: var(--fx-panel); border: 1px solid var(--fx-border); border-radius: 10px;
  overflow: hidden;
}
.fx-panel-title {
  display: flex; align-items: center; justify-content: space-between;
  padding: 10px 14px; border-bottom: 1px solid var(--fx-border); font-weight: 600;
}
.fx-runs { display: flex; flex-direction: column; }
.fx-run-row {
  display: flex; flex-direction: column; gap: 3px; text-align: left;
  padding: 10px 14px; border: 0; border-bottom: 1px solid #edf0f7; background: transparent;
  color: inherit; width: 100%;
}
.fx-run-row:last-child { border-bottom: 0; }
.fx-run-row:hover { background: #f8faff; }
.fx-run-row.active { background: var(--fx-accent-soft); }
.fx-run-title { display: flex; align-items: center; gap: 8px; }
.fx-run-id { font-family: var(--fx-mono); font-size: 11px; color: var(--fx-muted); }
.fx-badge {
  display: inline-block; padding: 0 7px; border-radius: 999px; font-size: 11px;
  line-height: 19px; background: #e9edf5; color: #4a5670;
}
.fx-badge.completed { background: #e8f6ee; color: var(--fx-good); }
.fx-badge.failed, .fx-badge.cancelled { background: #fdeceb; color: var(--fx-bad); }
.fx-badge.waiting, .fx-badge.interrupted { background: #fff5db; color: var(--fx-warn); }
.fx-badge.running { background: var(--fx-accent-soft); color: var(--fx-accent); }
.fx-detail-head { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; padding: 12px 16px; border-bottom: 1px solid var(--fx-border); }
.fx-detail-body { padding: 14px 16px; display: flex; flex-direction: column; gap: 14px; }
.fx-kv { display: grid; grid-template-columns: 110px minmax(0, 1fr); gap: 6px 10px; }
.fx-kv dt { color: var(--fx-muted); }
.fx-kv dd { margin: 0; min-width: 0; }
.fx-json {
  margin: 0; padding: 10px 12px; background: #f7f9fc; border: 1px solid #e5eaf2;
  border-radius: 7px; overflow: auto; max-height: 260px;
  font-family: var(--fx-mono); font-size: 12px; white-space: pre-wrap; word-break: break-word;
}
.fx-section-title { font-weight: 600; font-size: 13px; margin: 0 0 6px; }
.fx-steps { display: flex; flex-direction: column; gap: 6px; }
.fx-step { border: 1px solid var(--fx-border); border-radius: 7px; overflow: hidden; }
.fx-step summary { cursor: pointer; padding: 7px 10px; background: #fbfcfe; display: flex; gap: 9px; align-items: center; }
.fx-step pre { border: 0; border-top: 1px solid #eef1f6; border-radius: 0; margin: 0; max-height: 300px; }
.fx-waitcard { border: 1px solid #efcf8c; background: #fffbf1; border-radius: 8px; padding: 12px; }
.fx-waitcard h3 { margin: 0 0 8px; font-size: 13px; color: #8a5a00; }
.fx-row { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
.fx-textarea {
  width: 100%; min-height: 64px; border: 1px solid var(--fx-border); border-radius: 7px;
  padding: 7px 9px; font-family: var(--fx-mono); font-size: 12px;
}
.fx-mono { font-family: var(--fx-mono); font-size: 12px; }
details summary { outline: none; }
`

function el(tag, className, text) {
  const element = document.createElement(tag)
  if (className) element.className = className
  if (text !== undefined) element.textContent = text
  return element
}

export function apply(ctx) {
  const root = document.getElementById('flowx-root')
  if (!root) throw new Error('missing #flowx-root')
  if (!document.getElementById('flowx-shell-style')) {
    const style = document.createElement('style')
    style.id = 'flowx-shell-style'
    style.textContent = CSS
    document.head.appendChild(style)
  }

  ctx.effect(() => {
    const header = el('header', 'fx-shell-header')
    header.appendChild(el('span', 'fx-brand', 'flowx'))
    header.appendChild(el('span', 'fx-brand-sub', ctx.manifest?.title || 'workflows'))
    const main = el('main', 'fx-shell-main')
    root.replaceChildren(header, main)

    ctx.slots.define('main')

    const renderMain = () => {
      ctx.slots.renderInto(main, 'main')
      if (main.childNodes.length === 0) {
        main.appendChild(el('div', 'fx-empty', '还没有视图插件（view plugin）注册到 main slot。'))
      }
    }
    renderMain()
    const off = ctx.slots.onChange((name) => {
      if (name === 'main') renderMain()
    })
    return () => {
      off()
      root.replaceChildren()
    }
  })
}
