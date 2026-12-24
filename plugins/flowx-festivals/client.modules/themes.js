export const festivals = {
  'new-year': {
    name: '元旦', date: '1 月 1 日', greeting: '新年快乐！', art: ['mascots', 1],
    accent: 'light-dark(#4c55a2, #b3c1ff)', sky: 'light-dark(#e4eaff, #17224a)', ornament: 4,
  },
  eve: {
    name: '除夕', date: '春节前一日', greeting: '除夕团圆！', art: ['holidays', 0],
    accent: 'light-dark(#a52a31, #ffad86)', sky: 'light-dark(#ffd9cf, #501928)',
  },
  spring: {
    name: '春节', date: '正月初一', greeting: '新春大吉！', art: ['mascots', 2],
    accent: 'light-dark(#ae311e, #ffad86)', sky: 'light-dark(#ffe5c6, #52221b)', ornament: 1,
  },
  lantern: {
    name: '元宵节', date: '正月十五', greeting: '元宵快乐！', art: ['holidays', 1],
    accent: 'light-dark(#9c3052, #ffb98f)', sky: 'light-dark(#ffdae1, #422046)',
  },
  qingming: {
    name: '清明节', date: '清明节气', greeting: '清明寄思。', art: ['holidays', 2],
    accent: 'light-dark(#3c695e, #acd2c1)', sky: 'light-dark(#d9ebe4, #223c3c)',
  },
  labour: {
    name: '劳动节', date: '5 月 1 日', greeting: '劳动节快乐！', art: ['holidays', 3],
    accent: 'light-dark(#98521a, #ffcb6f)', sky: 'light-dark(#ffedbf, #45321c)', ornament: 3,
  },
  'dragon-boat': {
    name: '端午节', date: '五月初五', greeting: '端午安康！', art: ['mascots', 3],
    accent: 'light-dark(#15674d, #79d9b9)', sky: 'light-dark(#d6f4e9, #0b3b38)',
  },
  qixi: {
    name: '七夕节', date: '七月初七', greeting: '七夕，愿长相伴。', art: ['holidays', 4],
    accent: 'light-dark(#6743a6, #d4baff)', sky: 'light-dark(#e6deff, #2a234e)',
  },
  'mid-autumn': {
    name: '中秋节', date: '八月十五', greeting: '中秋快乐！', art: ['mascots', 4],
    accent: 'light-dark(#84511c, #ffcf79)', sky: 'light-dark(#ffe8ba, #203450)',
  },
  national: {
    name: '国庆节', date: '10 月 1 日', greeting: '国庆快乐！', art: ['mascots', 5],
    accent: 'light-dark(#aa233b, #ff9ea6)', sky: 'light-dark(#ffdfd9, #4a1623)', ornament: 2,
  },
  chongyang: {
    name: '重阳节', date: '九月初九', greeting: '重阳安康！', art: ['holidays', 5],
    accent: 'light-dark(#8b5119, #ffcc7c)', sky: 'light-dark(#ffe9b8, #44301b)',
  },
  christmas: {
    name: '圣诞节', date: '12 月 25 日', greeting: '圣诞快乐！', art: ['mascots', 0],
    accent: 'light-dark(#116450, #86dec1)', sky: 'light-dark(#d4efef, #123844)', ornament: 0,
  },
}

function sprite(sheet, cell) {
  const x = (cell % 3) * 50
  // The rabbit lantern tassel extends below the midpoint of the sheet.
  const y = (cell < 3 ? 0 : 100) + (sheet === 'holidays' && cell % 3 === 1 ? 3.5 : 0)
  return `url("/api/festivals/${sheet}.webp") ${x}% ${y}% / 300% 200% no-repeat`
}

function variables(id, { art, accent, sky, ornament }) {
  return `
    :root[data-festival="${id}"], .fx-fest-choice[value="${id}"] {
      --fx-festival: ${accent};
      --fest-sky: ${sky};
      --fest-mascot: ${sprite(...art)};
      ${ornament == null ? '' : '--fest-ornament: ' + sprite('ornaments', ornament) + ';'}
    }
  `
}

const themed = Object.keys(festivals).filter(id => festivals[id].ornament != null).map(id => `[data-festival="${id}"]`).join(',')

export const themeStyles = `
${Object.entries(festivals).map(([id, item]) => variables(id, item)).join('')}
:root:is(${themed}) {
  --fx-bg: color-mix(in srgb, var(--fest-sky) 16%, light-dark(white, #0e0f12));
  --fx-paper: color-mix(in srgb, var(--fest-sky) 41%, light-dark(white, #141519));
  --fx-canvas: color-mix(in srgb, var(--fest-sky) 22%, light-dark(#fbfbfc, #101012));
  --fx-panel: var(--fx-bg);
  --fx-panel-2: color-mix(in srgb, var(--fest-sky) 40%, light-dark(#f6f6f7, #1d1f26));
  --fx-card: color-mix(in srgb, var(--fest-sky) 9%, light-dark(white, #1c1d23));
  --fx-tint: color-mix(in srgb, var(--fx-festival) 14%, var(--fx-bg));
  --fx-border: color-mix(in srgb, var(--fx-festival) 15%, var(--fx-bg));
  --fx-border-strong: color-mix(in srgb, var(--fx-festival) 28%, var(--fx-bg));
}
:is(${themed}) :is(.fx-nav-brand, .fx-nav-item.active, .fx-side-row[aria-current], .ag-title > button) {
  color: var(--fx-festival);
}
.fx-fest-overlay {
  position: fixed; inset: 0; overflow: hidden; pointer-events: none; user-select: none; z-index: 39;
}
.fx-fest-mascot {
  display: block; width: 100px; aspect-ratio: 1; flex: none;
  background: var(--fest-mascot);
  filter: drop-shadow(0 6px 5px #3b1b101a);
}

.fx-fest-pin .fx-fest-dismiss {
  display: grid; place-content: center; position:absolute; inset:0; margin:auto; width:20px; height:20px;
  cursor:pointer; padding:0; border:1px solid #ffffffaa; border-radius:50%; background:#302b2bea;
  box-shadow:0 1px 4px #0003; opacity:0; color:white;
}
.fx-fest-pin:hover .fx-fest-dismiss, .fx-fest-dismiss:focus-visible { opacity:1 }
.fx-fest-pin:is(:hover,:focus-within) { z-index:10 }
.fx-fest-dismiss::after {
  content:attr(aria-label); position:absolute; top:calc(100% + 6px); left:-3px; padding:5px 8px;
  background:#29262af5; color:white; border-radius:7px; box-shadow:0 2px 8px #0002;
  font:500 12px/16px system-ui,sans-serif; letter-spacing:normal; white-space:nowrap;
  pointer-events:none; opacity:0;
}
.fx-fest-pin:hover .fx-fest-dismiss::after, .fx-fest-dismiss:focus-visible::after {
  opacity:1; transition:opacity 70ms ease-out 100ms;
}
:is(${themed}) .ag-main:has(.ag-empty) .ag-box:has(textarea:placeholder-shown) {
  position:relative; isolation:isolate;
}
:is(${themed}) .ag-main:has(.ag-empty) .ag-box:has(textarea:placeholder-shown)::before {
  content:''; position:absolute; z-index:-1; right:18px; top:5px; width:55px; height:55px;
  pointer-events:none; opacity:.12; background:var(--fest-ornament);
}
.ag-empty > .fx-fest-mascot {
  width: clamp(70px, 16vh, 124px); margin: -24px 0 -12px;
}
@media (max-width: 630px), (forced-colors: active) {
  :is(${themed}) .ag-main:has(.ag-empty) .ag-box:has(textarea:placeholder-shown)::before { display:none }
}
@media (max-height: 600px) {
  .ag-empty > .fx-fest-mascot { width: 68px; margin: 0 0 -12px }
}
@media (max-height: 500px) {
  .ag-empty > .fx-fest-mascot { display: none }
}
@media (forced-colors: active) {
  .fx-fest-overlay { display:none }
}
`
