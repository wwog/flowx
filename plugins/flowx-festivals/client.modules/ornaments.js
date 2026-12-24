// Each scene keeps its main motif within the middle 72 units so the sides
// can be cropped when the sidebar narrows. All geometry is local artwork.
const css = `
.fx-brand-row, .fx-nav-brand { position: relative }
.fx-fest-pin, .fx-fest-scene, .fx-fest-lights {
  position: absolute; pointer-events: none; user-select: none;
}
.fx-fest-pin { left: -.8em; top: -.66em; width: 1.85em; filter: drop-shadow(0 .8px .65px #40122438) }
.fx-fest-scene {
  top: -16px; left: 71px; right: 40px; height: 50px; overflow: hidden;
  mask-image: linear-gradient(90deg, transparent, black 8%, black 92%, transparent);
}
.fx-desktop .fx-fest-scene { left: 143px; right: 35px }
.fx-fest-scene svg { position: absolute; height: 100%; left: 50%; transform: translateX(-50%) }
.fx-desktop .fx-fest-scene svg { width: min(128px, 138%); height: auto }
.fx-fest-lights {
  top: -1px; right: 5%; width: min(54vw, 540px);
  mask-image: linear-gradient(90deg, transparent, black 22%, black 78%, transparent);
}
@media (max-width: 760px) {
  .fx-fest-pin { left: -.43em; top: -.48em; width: 1.56em }
  .fx-fest-scene { top: 0; height: 44px; left: 99px; right: 88px }
  .fx-desktop .fx-fest-scene { left: 184px; right: 122px }
  .fx-fest-lights { display: none }
}
@media (max-width: 390px) {
  .fx-desktop .fx-fest-scene { display: none }
}
@media (forced-colors: active) {
  .fx-fest-pin, .fx-fest-scene, .fx-fest-lights { display: none }
}
`

const repeat = (count, draw) => Array.from({ length: count }, (_, i) => draw(i)).join('')
const spark = (x, y, r, color = '#e7a337') =>
  `<path transform="translate(${x} ${y}) scale(${r / 5})" fill="${color}" d="M0 -6Q.5 -.5 5 0Q.5 .5 0 6Q-.5 .5 -5 0Q-.5 -.5 0 -6"/>`
const star = (x, y, r) =>
  `<path transform="translate(${x} ${y}) scale(${r / 10})" fill="url(#fx-fest-gold)" d="M0 -10 3 -3 10 -2 5 3 6 10 0 6 -6 10 -5 3 -10 -2 -3 -3Z"/>`
const gold = `<linearGradient id="fx-fest-gold" x2=".3" y2="1">
  <stop stop-color="#fff5a9"/><stop offset=".52" stop-color="#ffbd39"/><stop offset="1" stop-color="#cd6413"/>
</linearGradient>`

function christmas() {
  const branch = `<path d="M-6 0Q36 6 56 13" fill="none" stroke="#316257" stroke-width="1.8"/>
    ${repeat(13, i => `<g transform="translate(${i * 4} ${i * .9}) rotate(${i * 2})">
      <path stroke="${['#196b57', '#579765', '#1c5747'][i % 3]}" stroke-linecap="round" stroke-width="1.75"
        d="M0 0l10 -6M1 0l8 8M3 0l11 4M2 0l8 -2"/></g>`)}`
  const bauble = (x, y, r, color) => `<g transform="translate(${x} ${y}) scale(${r / 10})">
    <path d="M0 -11V-50" stroke="#ce922b"/><rect x="-3" y="-13" width="6" height="5" rx="1" fill="#dda849"/>
    <circle r="10" fill="url(#fx-fest-${color})"/><ellipse cx="-4" cy="-5" rx="2" ry="1.5" fill="#fffc"/>
    <path d="M-10 -1Q0 5 10 -1M-9 3Q0 9 9 3" stroke="#ffebb2" stroke-width=".9" fill="none"/></g>`
  return {
    pin: `<radialGradient id="fx-fest-fur" cy=".28" r=".8">
        <stop stop-color="white"/><stop offset=".58" stop-color="#fff9ed"/><stop offset="1" stop-color="#c7c6d5"/>
      </radialGradient>
      <radialGradient id="fx-fest-velvet" cy=".25" r=".8">
        <stop stop-color="#ff6260"/><stop offset=".5" stop-color="#f22437"/><stop offset="1" stop-color="#9f0624"/>
      </radialGradient>
      <path d="M5 16Q5 4 13 2Q22 -1 29 14L11 19L12 9Q8 11 5 16" fill="url(#fx-fest-velvet)"/>
      <path d="M9 13Q11 8 16 6L12 18L11 11Z" fill="#9e0a25"/>
      <path d="M12 5Q17 1 22 7Q17 4 12 5" fill="#ff9480"/>
      <g fill="url(#fx-fest-fur)">
        <path d="M9 18Q9 15 13 15Q14 13 17 13Q19 11 21 12Q23 10 26 11Q31 9 31 13Q34 17 29 17Q25 17 23 18Q21 20 19 19Q16 22 14 21Q9 24 9 18"/>
        <path d="M1 16Q0 13 3 13Q5 10 7 12Q10 12 10 15Q12 18 9 19Q8 22 4 21Q0 21 1 16"/>
      </g>`,
    scene: `<radialGradient id="fx-fest-red" cx=".32" cy=".24" r=".7">
        <stop stop-color="#ff8877"/><stop offset=".5" stop-color="#ee3843"/><stop offset="1" stop-color="#a91030"/>
      </radialGradient>
      ${bauble(61, 32, 10, 'red')}${bauble(86, 23, 6, 'gold')}
      <g transform="translate(5 -5)">${branch}</g><g transform="translate(128 -7) scale(-1 1)">${branch}</g>
      <path d="M64 2Q68 -1 76 1L75 11Q70 14 64 7Q56 15 52 9L51 1Q55 -2 64 2" fill="#c92038"/>
      <circle cx="64" cy="5" r="4" fill="url(#fx-fest-gold)"/>
      ${spark(37, 24, 5)}${spark(102, 19, 3)}${spark(77, 39, 3)}`,
    bulbs: ['#d83a41', '#2ca882'],
  }
}

function spring() {
  const lantern = (x, y, scale) => `<g transform="translate(${x} ${y}) scale(${scale})">
    <path d="M0 -11V-40M0 12V19" stroke="#b52727" stroke-width="1.5"/>
    <path fill="#e52d1c" d="M0 14L-3 25H3Z"/>
    <path fill="url(#fx-fest-gold)" d="M-7 -14H7V-9H-7ZM-7 9H7V14H-7ZM-2 16H2V18H-2Z"/>
    <ellipse rx="16" ry="11.5" fill="url(#fx-fest-silk)"/>
    <path d="M0 -11V11M4 -11C13 -9 13 9 4 11M-4 -11C-13 -9 -13 9 -4 11"
      fill="none" stroke="#ffc85e" stroke-width=".85" opacity=".8"/></g>`
  return {
    pin: `<path d="M6 19Q12 8 30 9M16 11L12 5" stroke="#984a24" stroke-width="1.6" fill="none"/>
      ${repeat(5, i => `<ellipse cx="15" cy="6" rx="3.5" ry="4.3" transform="rotate(${72 * i} 15 10)" fill="#e63143"/>`)}
      <circle cx="15" cy="10" r="2.8" fill="#ffd677"/><circle cx="27" cy="9" r="3" fill="#ff7b68"/>`,
    scene: `<radialGradient id="fx-fest-silk" cy=".42" r=".59">
        <stop stop-color="#ff9d35"/><stop offset=".47" stop-color="#ff4221"/><stop offset="1" stop-color="#b1051d"/>
      </radialGradient>
      <path d="M3 20H30C38 20 36 14 33 15C32 6 21 9 22 14Q16 13 16 17H8
        M88 33H120Q128 33 125 29Q124 26 121 27C121 19 109 19 109 26Q102 24 102 30H96"
        stroke="#e5ab4b" stroke-width="1.25" fill="none" stroke-linecap="round"/>
      ${lantern(50, 22, 1.02)}${lantern(79, 13, .79)}${spark(30, 32, 4)}${spark(97, 12, 5)}${spark(68, 37, 2.7)}`,
    bulbs: ['#e32d22', '#ec6230'],
  }
}

function newYear() {
  const burst = (x, y, size, color) => `<g transform="translate(${x} ${y}) scale(${size})">
    ${repeat(12, i => `<path transform="rotate(${30 * i})" stroke="${color}" stroke-linecap="round" stroke-width="1.8"
      d="M0 -6v-${i % 2 ? 4 : 9}m0 -4v-.3"/>`)}</g>`
  return {
    pin: `<path d="M10 4L12 21Q21 16 29 15Z" fill="#7365c6"/>
      <path d="M11 9L16 7L20 10L11 14ZM12 17L23 12L26 14L12 20Z" fill="#ffc752"/>
      ${spark(10, 5, 4)}${spark(24, 5, 2.5, '#9085df')}`,
    scene: `${burst(31, 20, .89, '#e9ad47')}${burst(97, 25, .88, '#9e8dde')}${spark(44, 36, 4, '#9e8dde')}${spark(84, 9, 5)}
      <g transform="translate(64 23)">
        <circle r="18" fill="url(#fx-fest-gold)"/><circle r="15.5" fill="#302c5a"/>
        <circle r="13" fill="none" stroke="#ffeead" stroke-width="2.5" stroke-dasharray="1 5.807"/>
        <path d="M-3 -8L0 0V-11" stroke="#ffdb80" stroke-width="2" stroke-linecap="round" fill="none"/>
        <circle r="2.1" fill="#fff4c3"/>
      </g>`,
    bulbs: ['#a598fc', '#7d8ff0'],
  }
}

function national() {
  return {
    pin: `<path d="M4 21Q4 8 16 6Q26 3 33 12Q16 6 4 21" fill="#df1e28"/>${star(15, 10, 8)}`,
    scene: `${star(64, 12, 10)}${star(43, 17, 5)}${star(85, 17, 5)}${spark(100, 9, 3)}${spark(27, 10, 3)}
      <linearGradient id="fx-fest-ribbon"><stop stop-color="#ff843c"/><stop offset=".3" stop-color="#ff3f2d"/>
        <stop offset=".6" stop-color="#bf1019"/><stop offset="1" stop-color="#ff5b38"/></linearGradient>
      <path d="M4 19C45 13 53 48 123 20L114 32C60 52 41 14 6 27" fill="url(#fx-fest-gold)"/>
      <path d="M8 22C51 49 75 4 122 26L114 25L116 33C74 13 47 52 13 32" fill="url(#fx-fest-ribbon)"/>
      <path d="M22 29C53 43 93 6 118 28" stroke="#ffd271" fill="none"/>`,
    bulbs: ['#ce172f', '#e13b26'],
  }
}

function midAutumn() {
  return {
    pin: `<path d="M18 2A9 9 0 1 0 26 13Q12 15 18 2" fill="url(#fx-fest-gold)"/>${spark(24, 6, 4)}`,
    scene: `<circle cx="61" cy="23" r="21" fill="#ffbf5229"/>
      <circle cx="61" cy="23" r="18" fill="url(#fx-fest-gold)"/>
      <path d="M23 31h20q4 -7 10 -1h10M34 36h23M80 18h27M93 15h20" fill="none"
        stroke="#dc9c38" stroke-width="1.5" stroke-linecap="round"/>
      <path d="M60 31C54 29 57 23 62 22C59 12 62 10 65 20C65 10 70 9 69 21Q73 24 70 28C81 26 85 40 75 40H65Q57 39 60 31Z"
        fill="#fff9e9" stroke="#d59d6b"/>
      <circle cx="81" cy="35" r="3.6" fill="#fff9e9" stroke="#d59d6b"/>
      <circle cx="62" cy="26" r="1" fill="#643722"/>
      ${spark(33, 15, 4)}${spark(91, 27, 5)}${spark(87, 8, 2.8)}`,
    bulbs: ['#d69849', '#8b9ed0'],
  }
}

function dragonBoat() {
  const leaves = `<path d="M2 19Q9 6 28 7Q18 3 13 7Q11 5 6 4Q6 10 8 10L2 19" fill="#278467"/>
    <path d="M13 9Q23 5 33 14Q21 14 13 9" fill="#65ae50"/>`
  const dumpling = (x, y, scale, tilt) => `<g transform="translate(${x} ${y}) scale(${scale}) rotate(${tilt})">
    <path d="M-16 7L-5 -13Q0 -20 5 -13L16 7Q18 13 12 13H-12Q-18 13 -16 7" fill="#8ebd4a"/>
    <path d="M-16 7L-11 -2L14 11Q15 13 9 13H-12Q-18 13 -16 7" fill="#126852"/>
    <path d="M-11 13L10 -5L16 7Q18 13 12 13Z" fill="#3b9760"/>
    <path d="M-3 -15L2 13M-13 1Q0 7 14 2M0 4C-9 -7 -10 8 0 4C10 -5 8 10 0 4L-5 10"
      stroke="#ffde81" stroke-width="1.4" fill="none"/></g>`
  return {
    pin: leaves,
    scene: `<path d="M19 37Q32 29 44 37T69 37T94 37Q101 41 110 36M33 40Q41 45 51 42M79 43Q86 40 95 43"
        fill="none" stroke="#37a291" stroke-width="1.7" stroke-linecap="round"/>
      <g transform="translate(80 -2) rotate(12)">${leaves}</g>${dumpling(76, 20, .9, 12)}${dumpling(51, 25, 1.1, -9)}
      ${spark(32, 22, 4)}${spark(59, 7, 2.5)}`,
    bulbs: ['#39975c', '#49b9b1'],
  }
}

const scenes = { christmas, spring, 'new-year': newYear, national, 'mid-autumn': midAutumn, 'dragon-boat': dragonBoat }

function ornament(parent, name, viewBox, drawing) {
  const node = parent.ownerDocument.createElement('span')
  node.className = 'fx-fest-' + name
  node.setAttribute('aria-hidden', 'true')
  // Keep the original textContent of the wordmark intact.
  node.innerHTML = `<svg viewBox="0 0 ${viewBox}" focusable="false">${drawing}</svg>`.replace(/>\s+</g, '><')
  parent.append(node)
  return node
}

export function mountOrnaments(container, id, { desktop } = {}) {
  const doc = container.ownerDocument
  const brand = doc.querySelector('.fx-nav-brand')
  if (!brand || !Object.hasOwn(scenes, id)) return () => {}
  const { pin, scene, bulbs } = scenes[id]()
  const style = doc.createElement('style')
  style.textContent = css
  container.append(style)
  const badge = ornament(brand, 'pin', '34 24', gold + pin)
  const stage = ornament(brand.parentElement, 'scene', '128 50', scene)
  const lights = desktop && ornament(container, 'lights', '540 10', repeat(12, i => `
    <g transform="translate(${45 * i} 0)">
      <path d="M0 0Q22.5 10 45 0" stroke="currentColor" opacity=".28" fill="none"/>
      <circle cx="22.5" cy="6" r="2.5" fill="${bulbs[i % 2]}"/>${spark(0, 2, 3.5)}
    </g>`))
  return () => {
    if (lights) lights.remove()
    stage.remove()
    badge.remove()
    style.remove()
  }
}
