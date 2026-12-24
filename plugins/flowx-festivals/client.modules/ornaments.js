const css = `
.fx-nav-brand { position: relative }
.fx-fest-pin {
  position: absolute; left: -.8em; top: -.66em; width: 1.85em; user-select: none;
}
.fx-fest-pin > svg {
  display: block; width: 100%; pointer-events: none; filter: drop-shadow(0 .8px .65px #40122438);
}
@media (max-width: 760px) {
  .fx-fest-pin { left: -.43em; top: -.48em; width: 1.56em }
}
`

const gold = `<linearGradient id="fx-fest-gold" x2=".3" y2="1">
  <stop stop-color="#fff5a9"/><stop offset=".52" stop-color="#ffbd39"/><stop offset="1" stop-color="#cd6413"/>
</linearGradient>`

const pins = {
  'new-year': `<path d="M10 4L12 21Q21 16 29 15Z" fill="#7365c6"/>
    <path d="M11 9L16 7L20 10L11 14ZM12 17L23 12L26 14L12 20Z" fill="#ffc752"/>
    <path d="M10 0Q10 5 14 5Q10 5 10 10Q10 5 6 5Q10 5 10 0" fill="#e7a337"/>
    <path d="M24 2L26 5L24 8L22 5Z" fill="#9085df"/>`,
  spring: `<radialGradient id="fx-fest-silk" cy=".42" r=".59">
      <stop stop-color="#ff9d35"/><stop offset=".47" stop-color="#ff4221"/><stop offset="1" stop-color="#b1051d"/>
    </radialGradient>
    <g transform="rotate(-16 16 10)">
      <path fill="#e52d1c" d="M16 16L13 23H19Z"/>
      <path fill="#ffb940" d="M11 1H21V5H11ZM11 14H21V18H11Z"/>
      <ellipse cx="16" cy="9.5" rx="11" ry="7.5" fill="url(#fx-fest-silk)"/>
      <path d="M16 2V17M19 3Q27 9 19 16M13 3Q5 9 13 16" fill="none" stroke="#ffc85e"/>
    </g>`,
  labour: `${gold}<g transform="rotate(-15 17 12)">
      <path d="M5 16Q5 3 17 3T29 16Z" fill="url(#fx-fest-gold)"/>
      <path d="M14 4Q17 1 20 4L19 13H15Z" fill="#ffbc24"/>
      <path d="M10 8L9 13M24 8L25 13" stroke="#fff0af" stroke-width="1.7" stroke-linecap="round"/>
      <rect x="2" y="15" width="30" height="4" rx="2" fill="#ed8714"/>
      <path d="M5 16H29" stroke="#ffd260" stroke-width="1.5" stroke-linecap="round"/>
    </g>`,
  national: `${gold}<path d="M4 21Q4 8 16 6Q26 3 33 12Q16 6 4 21" fill="#df1e28"/>
    <path d="M15 2L17 8L24 8L19 12L20 19L15 15L10 19L11 12L6 8L13 8Z" fill="url(#fx-fest-gold)"/>`,
  christmas: `<radialGradient id="fx-fest-fur" cy=".28" r=".8">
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
  eve: `<g transform="translate(16 11) rotate(-14) scale(.88)">
      <path fill="#e84633" d="M0 -12L12 0L0 12L-12 0Z"/>
      <path stroke="#ffdf77" fill="none" stroke-width="1.2" d="M-5 -2H-2L-5 2M-4 1V5M-3 -5L-4 -6M0 -5H5M0 -3H4V-1H0ZM0 1H5V5H0ZM2.5 1V5M0 3H5"/>
    </g>`,
  lantern: `<g transform="translate(16 10) rotate(-14)">
      <path d="M-4 1L-13 -7Q-9 0 -13 8Z" fill="#e64b2a"/>
      <path d="M-8 0C-5 -9 9 -10 12 0Q6 11 -8 0" fill="#f67430"/>
      <path stroke="#ffdf75" fill="none" d="M4 -6Q0 0 4 6M-3 -5L-1 0L-3 4"/>
      <circle cx="7" cy="-1" r="2" fill="#582f2e"/>
      <path d="M1 5L-1 11H3Z" fill="#db3525"/>
    </g>`,
  qingming: `<path d="M4 8Q14 9 28 2" fill="none" stroke="#729684" stroke-width="1.6"/>
    <path d="M7 8Q13 13 9 20ZM12 8Q20 13 16 21ZM18 6Q26 10 22 17ZM24 4Q31 8 29 14Z" fill="#70a580"/>`,
  'dragon-boat': `<g transform="translate(16 11) scale(.65) rotate(-14)">
      <path d="M-16 7L-5 -13Q0 -20 5 -13L16 7Q18 13 12 13H-12Q-18 13 -16 7" fill="#8ebd4a"/>
      <path d="M-16 7L-11 -2L14 11Q15 13 9 13H-12Q-18 13 -16 7" fill="#126852"/>
      <path d="M-11 13L10 -5L16 7Q18 13 12 13Z" fill="#3b9760"/>
      <path d="M-3 -15L2 13M-13 1Q0 7 14 2M0 4C-9 -7 -10 8 0 4C10 -5 8 10 0 4L-5 10"
        stroke="#ffde81" stroke-width="1.7" fill="none"/>
    </g>`,
  qixi: `<path transform="translate(16 11) rotate(-14)" d="M0 9Q-15 -2 -8 -7Q-4 -10 0 -5Q4 -10 8 -7Q15 -2 0 9" fill="#e86489"/>`,
  'mid-autumn': `${gold}<path d="M18 2A9 9 0 1 0 26 13Q12 15 18 2" fill="url(#fx-fest-gold)"/>
    <path d="M24 1Q24 6 28 6Q24 6 24 11Q24 6 20 6Q24 6 24 1" fill="#e7a337"/>`,
  chongyang: `<g transform="translate(16 11)" fill="#f1ac28">
      ${Array.from({ length: 12 }, (_, i) => `<path transform="rotate(${30 * i})" d="M0 0Q-5 -7 0 -11Q5 -7 0 0"/>`).join('')}
      <circle r="3" fill="#fff1a3"/>
    </g>`,
}

export function mountOrnaments(layer, id) {
  const doc = layer.ownerDocument
  const brand = doc.querySelector('.fx-nav-brand')
  if (!brand || !Object.hasOwn(pins, id)) return () => {}
  const style = doc.createElement('style')
  style.textContent = css
  layer.append(style)
  const pin = doc.createElement('span')
  pin.className = 'fx-fest-pin'
  // Only the artwork is decorative. A dismissal button may share this wrapper.
  pin.innerHTML = `<svg aria-hidden="true" focusable="false" viewBox="0 0 34 24">${pins[id]}</svg>`.replace(/>\s+</g, '><')
  brand.append(pin)
  return () => {
    pin.remove()
    style.remove()
  }
}
