export const festivals = {
  'new-year': {
    name: '元旦', date: '1 月 1 日', greeting: '新年快乐', mascot: '50% 0', scene: 'winter', bounds: [415, 796],
    accent: 'light-dark(#4c55a2, #b3c1ff)', sky: 'light-dark(#e4eaff, #17224a)', theme: true,
  },
  spring: {
    name: '春节', date: '正月初一', greeting: '新春大吉', mascot: '100% 0', scene: 'winter', bounds: [815, 1225],
    accent: 'light-dark(#ae311e, #ffad86)', sky: 'light-dark(#ffe5c6, #52221b)', theme: true,
  },
  'dragon-boat': {
    name: '端午节', date: '五月初五', greeting: '端午安康', mascot: '0 100%', scene: 'landscapes', bounds: [20, 431],
    accent: 'light-dark(#15674d, #79d9b9)', sky: 'light-dark(#d6f4e9, #0b3b38)',
  },
  'mid-autumn': {
    name: '中秋节', date: '八月十五', greeting: '中秋快乐', mascot: '50% 100%', scene: 'landscapes', bounds: [453, 808],
    accent: 'light-dark(#84511c, #ffcf79)', sky: 'light-dark(#ffe8ba, #203450)',
  },
  national: {
    name: '国庆节', date: '10 月 1 日', greeting: '国庆快乐', mascot: '100% 100%', scene: 'landscapes', bounds: [837, 1199],
    accent: 'light-dark(#aa233b, #ff9ea6)', sky: 'light-dark(#ffdfd9, #4a1623)', theme: true,
  },
  christmas: {
    name: '圣诞节', date: '12 月 25 日', greeting: '圣诞快乐', mascot: '0 0', scene: 'winter', bounds: [0, 396],
    accent: 'light-dark(#116450, #86dec1)', sky: 'light-dark(#d4efef, #123844)', theme: true,
  },
}

// The three panoramas in each sheet have different heights and transparent gutters.
function variables(id, { mascot, scene, bounds: [top, bottom], accent, sky }) {
  const sheet = 1254
  const height = bottom - top
  return `
    :root[data-festival="${id}"], .fx-fest-choice[value="${id}"] {
      --fx-festival: ${accent};
      --fest-sky: ${sky};
      --fest-mascot: ${mascot};
      --fest-land: url("/api/festivals/${scene}.webp") 50% ${100 * top / (sheet - height)}% / 100% ${100 * sheet / height}% no-repeat;
    }
  `
}

const themed = Object.keys(festivals).filter(id => festivals[id].theme).map(id => `[data-festival="${id}"]`).join(',')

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
  background: url("/api/festivals/mascots.webp") var(--fest-mascot) / 300% 200% no-repeat;
  filter: drop-shadow(0 6px 5px #3b1b101a);
}
[data-festival] :is(.ag-main:has(.ag-empty), .fx-empty-canvas:has(.fx-empty-icon)) {
  isolation: isolate;
  background: radial-gradient(ellipse 72% 48% at 50% 100%, var(--fest-sky), transparent);
}
[data-festival] :is(.ag-main:has(.ag-empty), .fx-empty-canvas:has(.fx-empty-icon))::before {
  content: ''; position: absolute; z-index: -1; inset: auto 0 0; pointer-events: none;
  width: 100%; aspect-ratio: 3.135; max-height: 44%; background: var(--fest-land);
  mask-image: linear-gradient(90deg, black 5%, transparent 40% 60%, black 95%);
}
[data-festival] .fx-empty-canvas:has(.fx-empty-icon)::before {
  mask-image: radial-gradient(ellipse 40% 44% at 50% 0%, transparent, black);
}
.ag-empty > .fx-fest-mascot {
  width: clamp(70px, 17vh, 138px); margin: -24px 0 -12px;
}
@media (max-width: 1020px) and (min-height: 640px) {
  [data-festival] .ag-main:has(.ag-empty)::before {
    bottom: 100px;
    mask-image: linear-gradient(black 60%, transparent);
  }
}
@media (max-height: 600px) {
  .ag-empty > .fx-fest-mascot { width: 68px; margin: 0 0 -12px }
}
@media (max-height: 500px) {
  .ag-empty > .fx-fest-mascot { display: none }
}
@media (forced-colors: active) {
  .fx-fest-overlay, [data-festival] :is(.ag-main, .fx-empty-canvas)::before { display: none }
}
`
