import { couplet } from './couplets.ts'

export const festivalArtwork = ['mascots.webp', 'holidays.webp', 'ornaments.webp', 'ledges.webp']

const windows = {
  'spring-left': { name: '春节', art: () => couplet('left') },
  'spring-right': { name: '春节', art: () => couplet('right') },
  'spring-top': { name: '春节', art: () => couplet('top') },
  christmas: { name: '圣诞节', art: () => '<div class="cap"></div>' },
  national: { name: '国庆节', art: () => ledge(0, 324, '100% 0') },
  labour: { name: '劳动节', art: () => ledge(330, 702, '0 100%') },
  'new-year': { name: '元旦', art: () => ledge(704, 1003, '50% 100%') },
}

function ledge(top: number, bottom: number, compact: string) {
  const height = bottom - top
  return `<style>
    .piece { background:url("/api/festivals/ledges.webp") center ${100 * top / (1024 - height)}% / 100% ${102400 / height}% no-repeat }
    @media (max-aspect-ratio: 2/1) {
      .piece { inset:3%; background:url("/api/festivals/ornaments.webp") ${compact} / 300% 200% no-repeat }
    }
  </style>`
}

export function decoration(view: string) {
  if (!Object.hasOwn(windows, view)) return
  const { name, art } = windows[view as keyof typeof windows]
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<title>${name}窗饰</title>
<style>
  html, body { background:transparent; margin:0; height:100%; overflow:hidden; user-select:none; -webkit-user-select:none }
  .piece { position:absolute; inset:0 }
  .cap { position:absolute; inset:0; background:url("/api/festivals/ornaments.webp") 0 0 / 300% 200% no-repeat;
    filter:drop-shadow(0 2px 2px #27160e2e) }
  button { position:absolute; right:2px; top:2px; color:#fff; background:#29262aea; border:1px solid #fff9;
    cursor:pointer; border-radius:50%; width:22px; height:22px; padding:0; box-shadow:0 1px 4px #0003;
    display:grid; place-items:center; opacity:0; pointer-events:none }
  html[data-hover=true] button, html:not([data-hover]) :is(body:hover button, button:focus-visible) {
    opacity:1; pointer-events:auto
  }
  button::after { content:'仅收起窗饰'; position:absolute; top:-1px; right:26px; padding:4px 7px;
    border-radius:7px; color:white; background:#29262af5; box-shadow:0 1px 4px #0002;
    font:500 11px/14px system-ui,sans-serif; white-space:nowrap; pointer-events:none;
    opacity:0; transition:opacity 70ms ease-out 100ms }
  html[data-hover=true] button::after, html:not([data-hover]) :is(body:hover button, button:focus-visible)::after { opacity:1 }
  @media (max-width:99px) { button::after { top:24px; right:-1px } }
  @media (max-width:73px) and (min-height:110px) {
    button::after { writing-mode:vertical-rl; padding:7px 4px }
  }
  @media (max-width:73px) and (max-height:109px) {
    button::after { content:'收起窗饰'; font-size:clamp(9px,20vw,11px); line-height:12px;
      padding:1px 2px; top:22px; right:calc(50vw - 3px); transform:translateX(50%) }
  }
  button:hover { background:#18161c }
</style>
<body><div class="piece">${art()}</div>
<button type="button" aria-label="仅收起本次${name}窗饰">
<svg width="13" height="13" viewBox="0 0 14 14" aria-hidden="true">
  <path d="M3 3l8 8M11 3l-8 8" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="1.7"/>
</svg></button></body></html>`
}
