'use strict';
// The ghost, filled with what is left. The same drawing as buddySvg() in QuotaBoo's insights.js, and a test compares the two.
function ghostSvg({ level, mood: m }) {
  const body = 'M128 44C176 44 204 76 204 122V190C204 206 190 216 176 208L164 200C156 195 148 196 142 202L138 206C132 212 124 212 118 206L114 202C108 196 100 195 92 200L80 208C66 216 52 206 52 190V122C52 76 80 44 128 44Z';
  const top = 206 - level * 1.5; // the surface, from the feet to the crown
  const mid = top + (212 - top) * 0.5;
  const wave = (y, a) => `M40 ${y + a * 0.2}C70 ${y - a} 98 ${y - a} 128 ${y}S188 ${y + a} 216 ${y - a * 0.2}V230H40Z`;
  // Signs have a dark edge and sit on the corner, so they can be read at every level, on dark and light backgrounds.
  const edge = 'stroke="#27194c" stroke-width="7" stroke-linejoin="round"';
  const badge = (fill, sign) => `<circle cx="200" cy="55" r="22" fill="${fill}" ${edge}/><path d="${sign}" fill="none" stroke="#27194c" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/>`;
  const expression = {
    waiting: `<circle cx="128" cy="149" r="7" fill="white"/>${badge('#ffce57', 'M192 50q0-8 8-8t8 7q0 5-5 8-3 2-3 5M200 69v.1')}`,
    working: `<path d="M118 147q10 8 20 0" fill="none" stroke="white" stroke-width="6" stroke-linecap="round"/>${badge('white', 'M190 55v.1M200 55v.1M210 55v.1')}`,
    celebrating: `<path d="M108 143q20 30 40 0Z" fill="white"/><g fill="#ffce57" paint-order="stroke" ${edge}><path d="M200 32l6.5 17 17 6.5-17 6.5-6.5 17-6.5-17-17-6.5 17-6.5Z"/><path d="M50 40l4 10 10 4-10 4-4 10-4-10-10-4 10-4Z"/></g>`,
  }[m] || '';
  const eyes = m === 'asleep'
    ? '<g fill="none" stroke="white" stroke-width="7" stroke-linecap="round"><path d="M89 114Q102 126 115 114"/><path d="M141 114Q154 126 167 114"/></g><g fill="none" stroke="white" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"><path d="M150 66H166L150 84H166"/><path d="M174 80H184L174 92H184" stroke-width="5"/></g>'
    : `<g class="eyes"><g fill="white"><ellipse cx="102" cy="112" rx="13" ry="18"/><ellipse cx="154" cy="112" rx="13" ry="18"/></g><g class="look" fill="#14102b"><circle cx="${m === 'worried' ? 102 : 106}" cy="${m === 'worried' ? 119 : 116}" r="7.5"/><circle cx="${m === 'worried' ? 154 : 158}" cy="${m === 'worried' ? 119 : 116}" r="7.5"/></g></g>`
      + (m === 'worried' ? '<g fill="none" stroke="white" stroke-width="7" stroke-linecap="round"><path d="M86 88L108 80"/><path d="M170 88L148 80"/><path d="M118 152Q128 142 138 152"/></g><path d="M183 82C189 93 191 97 187 102C183 107 176 104 176 97C176 93 179 89 183 82Z" fill="#d6f3ff" stroke="#27194c" stroke-width="5" stroke-linejoin="round" paint-order="stroke"/>' : '');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="28 27 200 200" width="200" height="200"><defs>`
    + '<linearGradient id="qb-glass" x1="0" y1="0" x2=".8" y2="1"><stop offset="0" stop-color="#5a5083"/><stop offset=".64" stop-color="#3d355f"/></linearGradient>'
    + '<linearGradient id="qb-blue" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#3bbfff"/><stop offset="1" stop-color="#1787fa"/></linearGradient>'
    + '<linearGradient id="qb-orange" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffb450"/><stop offset="1" stop-color="#ff731c"/></linearGradient>'
    + `<clipPath id="qb-tank"><path d="${body}"/></clipPath></defs>`
    + `<path d="${body}" fill="url(#qb-glass)" stroke="#27194c" stroke-width="17" stroke-linejoin="round"/>`
    + (level > 0 ? `<g clip-path="url(#qb-tank)"><path d="${wave(top, 12)}" fill="url(#qb-blue)"/><path d="${wave(mid, -10)}" fill="url(#qb-orange)"/></g>` : '')
    + `<path d="${body}" fill="none" stroke="white" stroke-width="9" stroke-linejoin="round"/>${eyes}${expression}</svg>`;
}
if (typeof module !== 'undefined') module.exports = { ghostSvg };
