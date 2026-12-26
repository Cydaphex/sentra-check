// Turns the car's own broadcasts into dashboard readings. Pure decoding: nothing here talks to the car.
// Checked against a recorded drive of a 2018 Sentra SR. Message ids and left/right agree with opendbc's Nissan definitions
// (github.com/commaai/opendbc, MIT). "sure: false" marks readings that behave correctly but have no published layout.
const W = (d, i) => d[i] * 256 + d[i + 1], GEARS = { 1: 'P', 2: 'R', 3: 'N', 4: 'D' };
const signedLE = d => { const x = d[0] + 256 * d[1]; return x > 32767 ? x - 65536 : x; };
const SIGNALS = {
  mph: ['284', 8, d => W(d, 4) * .01 * .621371], rpm: ['180', 8, d => W(d, 0) / 8], gear: ['421', 3, d => GEARS[d[0] >> 3 & 7] || null],
  steer: ['002', 5, d => signedLE(d) * -.1],                                      // degrees, left is positive
  pedal: ['239', 8, d => d[0] / 255], brake: ['354', 8, d => !!(d[6] & 16)], g: ['292', 8, d => (W(d, 0) * .0005 - 16.5) / 9.81],
  left: ['60D', 8, d => !!(d[1] & 32)], right: ['60D', 8, d => !!(d[1] & 64)], doors: ['60D', 8, d => ['driver', 'front passenger', 'rear left', 'rear right'].filter((_, i) => d[0] & 8 << i)],
  belt: ['280', 8, d => !(d[0] & 2)], parking: ['5C5', 8, d => !!(d[0] & 4)],
  cvtIn: ['176', 8, d => W(d, 2)], cvtOut: ['176', 8, d => W(d, 0)], coolant: ['551', 8, d => (d[0] - 40) * 9 / 5 + 32],
  tires: ['385', 7, d => d[6] >> 4 === 15 ? [2, 3, 4, 5].map(i => d[i] / 4) : null]
};
const STALE = 2000;
// latest: Map of id -> { line, t }. A reading is null when its message is missing, the wrong size, or has gone quiet.
export function decode(latest, now = Date.now()) {
  const out = {};
  for (const [name, [id, size, f]] of Object.entries(SIGNALS)) {
    const m = latest.get(id); out[name] = null;
    if (!m || now - m.t > STALE || m.line.length !== 3 + 2 * size) continue;
    out[name] = f(m.line.slice(3).match(/../g).map(x => parseInt(x, 16)));
  }
  const { rpm, cvtIn, cvtOut } = out;
  out.ratio = cvtIn > 600 && cvtOut > 150 ? cvtIn / cvtOut : null;               // meaningless while stopped or barely rolling
  out.slip = rpm > 300 && cvtIn > 600 ? rpm - cvtIn : null;
  return out;
}
export class Trip {
  constructor() { this.miles = 0; this.topMph = 0; this.topRpm = 0; this.last = 0; }
  add(v, now) {
    const dt = this.last ? now - this.last : 0; this.last = now;
    if (v.mph !== null && dt > 0 && dt < 2000) this.miles += v.mph * dt / 3.6e6;
    this.topMph = Math.max(this.topMph, v.mph || 0); this.topRpm = Math.max(this.topRpm, v.rpm || 0);
    return this;
  }
}
