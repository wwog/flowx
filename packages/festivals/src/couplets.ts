const verses = { right: '春回大地千山秀', left: '福满人间万象新', top: '迎春纳福' }

const materials = `
  <linearGradient id="silk">
    <stop stop-color="#780814"/><stop offset=".09" stop-color="#b2111a"/>
    <stop offset=".29" stop-color="#e73220"/><stop offset=".68" stop-color="#cd1618"/>
    <stop offset=".91" stop-color="#ae0812"/><stop offset="1" stop-color="#650910"/>
  </linearGradient>
  <linearGradient id="brass" x2="0" y2="1">
    <stop stop-color="#8e410d"/><stop offset=".18" stop-color="#ed9d32"/>
    <stop offset=".34" stop-color="#fff4a6"/><stop offset=".57" stop-color="#ffc24d"/>
    <stop offset=".84" stop-color="#ad5115"/><stop offset="1" stop-color="#f3ad3c"/>
  </linearGradient>
  <linearGradient id="leaf" gradientUnits="userSpaceOnUse" spreadMethod="repeat" x1="0" x2="0" y1="27" y2="57">
    <stop stop-color="#ffc13d"/><stop offset=".25" stop-color="#fff4ad"/>
    <stop offset=".53" stop-color="#ffda61"/><stop offset=".72" stop-color="#ffef95"/>
    <stop offset=".94" stop-color="#ef9e27"/><stop offset="1" stop-color="#ffc13d"/>
  </linearGradient>
  <pattern id="brocade" width="10" height="10" patternUnits="userSpaceOnUse">
    <path d="M0 5L5 0L10 5L5 10ZM3 5L5 3L7 5L5 7Z" fill="none" stroke="#ffcf77" stroke-width=".42" opacity=".22"/>
    <circle cx="5" cy="5" r=".68" fill="#ffde89" opacity=".24"/>
  </pattern>
  <g id="tassel">
    <path d="M0 0V9" stroke="#ac1e12" stroke-width="2"/>
    <path d="M-1 8Q-4 11 -5 25Q0 27 5 25Q4 11 1 8" fill="url(#silk)"/>
    <path d="M-1 11L-3 24M0 12V25M1 11L3 24" fill="none" stroke="#ffad35" stroke-width=".55"/>
    <path d="M0 1L4 5L0 9L-4 5Z" fill="#cf1d17" stroke="#ffcf63" stroke-width=".85"/>
    <circle cy="5" r="1.4" fill="url(#brass)"/>
    <rect x="-2.6" y="8" width="5.2" height="3.5" rx="1" fill="url(#brass)"/>
  </g>
  <g id="knot" stroke="#ffcf60" stroke-width=".75" fill="none">
    <path d="M0 -3L3 0L0 3L-3 0ZM-3 0C-6 -6 -10 3 -5 1Q-7 -2 -11 0M3 0C6 -6 10 3 5 1Q7 -2 11 0"/>
    <circle r=".8" fill="#ffcd51"/>
  </g>`

const scroll = `
  <defs>
    <g id="roller">
      <rect x="2" width="44" height="7" rx="2" fill="url(#brass)"/>
      <rect x="7" width="34" height="7" fill="#5a0610" opacity=".55"/>
      <path d="M9 0V7M39 0V7" stroke="#ffd36c" stroke-width=".9"/>
      <path d="M5 0V7M43 0V7" stroke="#85400e" stroke-width=".8"/>
      <path d="M2.2 3.5H4M44 3.5H45.8" stroke="#d48529" stroke-width="3" stroke-linecap="round"/>
    </g>
    <path id="corner" d="M0 9V0H9V2H5V4H2V7" stroke="#ffe391" fill="none" stroke-width=".9"/>
  </defs>
  <path d="M9 9Q24 -5 39 9" stroke="#d79932" stroke-width="1.3" fill="none"/>
  <rect x="5" y="9" width="38" height="239" fill="url(#silk)"/>
  <rect x="6" y="9" width="36" height="239" fill="url(#brocade)"/>
  <rect x="7" y="13" width="34" height="231" fill="none" stroke="#f2b347" stroke-width=".9"/>
  <rect x="9.5" y="15.5" width="29" height="226" fill="none" stroke="#ffcb6f" stroke-width=".4"/>
  <use href="#corner" x="7" y="13"/><use href="#corner" transform="translate(41 13) scale(-1 1)"/>
  <use href="#corner" transform="translate(7 244) scale(1 -1)"/><use href="#corner" transform="translate(41 244) scale(-1)"/>
  <use href="#knot" x="24" y="23"/><use href="#knot" x="24" y="234"/>
  <use href="#roller" y="5"/><use href="#roller" y="245"/>
  <use href="#tassel" x="24" y="251"/>`

const lintel = `
  <defs>
    <radialGradient id="lamp" cy=".42" r=".59">
      <stop stop-color="#ffaf38"/><stop offset=".48" stop-color="#ff4b23"/>
      <stop offset=".83" stop-color="#d30a14"/><stop offset="1" stop-color="#810315"/>
    </radialGradient>
    <g id="lantern">
      <path d="M0 0V13" stroke="#a82412" stroke-width="1.5"/>
      <circle cy="8" r="2" fill="url(#brass)"/>
      <use href="#tassel" y="39" transform="scale(1 1.04)"/>
      <rect x="-7" y="11" width="14" height="33" rx="2" fill="url(#brass)"/>
      <ellipse cy="27" rx="17" ry="13.5" fill="url(#lamp)" stroke="#be2915" stroke-width=".65"/>
      <path d="M0 14V40M3 14C11 20 11 34 3 40M-3 14C-11 20 -11 34 -3 40M6 14.5C17 21 17 33 6 39.5M-6 14.5C-17 21 -17 33 -6 39.5"
        stroke="#ffd063" stroke-width=".74" opacity=".8" fill="none"/>
      <path d="M-11 17Q0 14 11 17M-11 37Q0 40 11 37" fill="none" stroke="#ffda7e" stroke-width=".8"/>
    </g>
    <path id="panel" d="M48 6H192Q192 13 201 13V48Q192 48 192 55H48Q48 48 39 48V13Q48 13 48 6Z"/>
  </defs>
  <rect x="14" y="4" width="212" height="5" rx="2.5" fill="url(#brass)"/>
  <use href="#lantern" x="19" y="2"/><use href="#lantern" x="221" y="2"/>
  <use href="#panel" fill="url(#silk)" stroke="url(#brass)" stroke-width="3"/>
  <use href="#panel" fill="url(#brocade)"/>
  <path d="M51 10H189Q189 15 197 16V45Q189 46 189 51H51Q51 46 43 45V16Q51 15 51 10Z"
    fill="none" stroke="#ffda72" stroke-width=".85"/>
  <use href="#knot" transform="translate(50 31) rotate(90)"/>
  <use href="#knot" transform="translate(190 31) rotate(-90)"/>`

export function couplet(part: 'left' | 'right' | 'top'): string {
  const top = part === 'top'
  return `<style>
    .couplet { width:100%; height:100%; display:block; filter:drop-shadow(0 1px 1px #42140552) }
    .couplet text { font-family:"Xingkai SC","STXingkai","Kaiti SC","KaiTi","Songti SC",serif;
      font-weight:700; fill:url(#leaf); stroke:#80190b; stroke-width:.8px; paint-order:stroke fill;
      filter:drop-shadow(0 1px .45px #740e14a8) }
  </style>
  <svg class="couplet" viewBox="0 0 ${top ? '240 72' : '48 280'}" preserveAspectRatio="none" xmlns="http://www.w3.org/2000/svg">
    <defs>${materials}</defs>
    ${top ? lintel : scroll}
    <text x="${top ? '72 104 136 168' : '24 24 24 24 24 24 24'}" y="${top ? '41' : '49 78 107 136 165 194 223'}"
      font-size="${top ? '28' : '24'}" text-anchor="middle">${verses[part]}</text>
  </svg>`
}
