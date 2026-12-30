import { t } from './locale.js'
import { themePalette } from '@flowx/client-modules/ui'

export const festivals = {
  'new-year': {
    get name() { return t('元旦') }, get date() { return t('1 月 1 日') }, get greeting() { return t('新年快乐！') }, art: ['mascots', 1],
    accent: ['#4c55a2', '#b3c1ff'], sky: ['#e4eaff', '#17224a'], ornament: 4,
  },
  eve: {
    get name() { return t('除夕') }, get date() { return t('春节前一日') }, get greeting() { return t('除夕团圆！') }, art: ['holidays', 0],
    accent: ['#a52a31', '#ffad86'], sky: ['#ffd9cf', '#501928'],
  },
  spring: {
    get name() { return t('春节') }, get date() { return t('正月初一') }, get greeting() { return t('新春大吉！') }, art: ['mascots', 2],
    accent: ['#ae311e', '#ffad86'], sky: ['#ffe5c6', '#52221b'], ornament: 1,
  },
  lantern: {
    get name() { return t('元宵节') }, get date() { return t('正月十五') }, get greeting() { return t('元宵快乐！') }, art: ['holidays', 1],
    accent: ['#9c3052', '#ffb98f'], sky: ['#ffdae1', '#422046'],
  },
  qingming: {
    get name() { return t('清明节') }, get date() { return t('清明节气') }, get greeting() { return t('清明寄思。') }, art: ['holidays', 2],
    accent: ['#3c695e', '#acd2c1'], sky: ['#d9ebe4', '#223c3c'],
  },
  labour: {
    get name() { return t('劳动节') }, get date() { return t('5 月 1 日') }, get greeting() { return t('劳动节快乐！') }, art: ['holidays', 3],
    accent: ['#98521a', '#ffcb6f'], sky: ['#ffedbf', '#45321c'], ornament: 3,
  },
  'dragon-boat': {
    get name() { return t('端午节') }, get date() { return t('五月初五') }, get greeting() { return t('端午安康！') }, art: ['mascots', 3],
    accent: ['#15674d', '#79d9b9'], sky: ['#d6f4e9', '#0b3b38'],
  },
  qixi: {
    get name() { return t('七夕节') }, get date() { return t('七月初七') }, get greeting() { return t('七夕，愿长相伴。') }, art: ['holidays', 4],
    accent: ['#6743a6', '#d4baff'], sky: ['#e6deff', '#2a234e'],
  },
  'mid-autumn': {
    get name() { return t('中秋节') }, get date() { return t('八月十五') }, get greeting() { return t('中秋快乐！') }, art: ['mascots', 4],
    accent: ['#84511c', '#ffcf79'], sky: ['#ffe8ba', '#203450'],
  },
  national: {
    get name() { return t('国庆节') }, get date() { return t('10 月 1 日') }, get greeting() { return t('国庆快乐！') }, art: ['mascots', 5],
    accent: ['#aa233b', '#ff9ea6'], sky: ['#ffdfd9', '#4a1623'], ornament: 2,
  },
  chongyang: {
    get name() { return t('重阳节') }, get date() { return t('九月初九') }, get greeting() { return t('重阳安康！') }, art: ['holidays', 5],
    accent: ['#8b5119', '#ffcc7c'], sky: ['#ffe9b8', '#44301b'],
  },
  christmas: {
    get name() { return t('圣诞节') }, get date() { return t('12 月 25 日') }, get greeting() { return t('圣诞快乐！') }, art: ['mascots', 0],
    accent: ['#116450', '#86dec1'], sky: ['#d4efef', '#123844'], ornament: 0,
  },
}

function sprite(sheet, cell) {
  const x = (cell % 3) * 50
  // The rabbit lantern tassel extends below the midpoint of the sheet.
  const y = (cell < 3 ? 0 : 100) + (sheet === 'holidays' && cell % 3 === 1 ? 3.5 : 0)
  return `url("/api/festivals/${sheet}.webp") ${x}% ${y}% / 300% 200% no-repeat`
}

function variables(id, { art, ornament }) {
  return `
    :root[data-festival="${id}"], .fx-fest-choice[value="${id}"] {
      --fx-festival: var(--fx-fest-${id}-accent);
      --fest-sky: var(--fx-fest-${id}-sky);
      --fest-mascot: ${sprite(...art)};
      ${ornament == null ? '' : '--fest-ornament: ' + sprite('ornaments', ornament) + ';'}
    }
  `
}

const themed = Object.keys(festivals).filter(id => festivals[id].ornament != null).map(id => `[data-festival="${id}"]`).join(',')

const colors = {
  'fest-gold': ['#d58a19', '#ffda81'],
  'fest-ice': ['#669bc5', '#dcf7ff'],
  'fest-jade': ['#36986d', '#94dba9'],
  'fest-silver': ['#768999', '#d5dfe8'],
  'fest-glint': ['#9564c7', '#ebc2ff'],
  'fest-magpie': ['#464671', '#c2c8ff'],
  'fest-spark': ['#9f834d', '#fff5d4'],
  'fest-gear': ['#4f7796', '#a1d6fc'],
  'fest-switch': ['#207d5d', '#218963'],
  'fest-base-bg': ['white', '#0e0f12'],
  'fest-base-paper': ['white', '#141519'],
  'fest-base-panel-2': ['#f6f6f7', '#1d1f26'],
  'fest-base-card': ['white', '#1c1d23'],
}
for (const [id, { accent, sky }] of Object.entries(festivals)) {
  colors[`fest-${id}-accent`] = accent
  colors[`fest-${id}-sky`] = sky
}

export const themeStyles = `
${themePalette(colors)}
${Object.entries(festivals).map(([id, item]) => variables(id, item)).join('')}
:root:is(${themed}) {
  --fx-bg: color-mix(in srgb, var(--fest-sky) 16%, var(--fx-fest-base-bg));
  --fx-paper: color-mix(in srgb, var(--fest-sky) 41%, var(--fx-fest-base-paper));
  --fx-panel: var(--fx-bg);
  --fx-panel-2: color-mix(in srgb, var(--fest-sky) 40%, var(--fx-fest-base-panel-2));
  --fx-card: color-mix(in srgb, var(--fest-sky) 9%, var(--fx-fest-base-card));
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
  padding:0; border:1px solid #ffffffaa; border-radius:50%; background:#302b2bea;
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
@media (max-width: 630px), (forced-colors: active) {
  :is(${themed}) .ag-main:has(.ag-empty) .ag-box:has(textarea:placeholder-shown)::before { display:none }
}
@media (forced-colors: active) {
  .fx-fest-overlay { display:none }
}
`
