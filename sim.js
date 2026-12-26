// Practice car for tests and ?practice=... in the address. All values are made up. Never touches a cable.
const FORBIDDEN = /^(04|14.*|08.*|1[01].*|2[7EF].*|3.*|ATZ|ATPP.*|ATMA|STP(?!31$).*|STMA|ATSHD.*|222.*)$/, sleep = ms => new Promise(r => setTimeout(r, ms));
const hx = b => b.map(x => x.toString(16).toUpperCase().padStart(2, '0')).join(' ');
function frames(id, d) {
  if (d.length < 8) return [`${id} ${hx([d.length, ...d])}`];
  const out = [`${id} ${hx([0x10 | d.length >> 8, d.length & 255, ...d.slice(0, 6)])}`];
  for (let i = 6, k = 1; i < d.length; i += 7, k++) out.push(`${id} ${hx([0x20 | k & 15, ...[...d.slice(i, i + 7), 0, 0, 0, 0, 0, 0, 0].slice(0, 7)])}`);
  return out;
}
const LIVE = { 1: [0, 7, 0x65, 0], 4: [60], 5: [128], 6: [130], 7: [131], 11: [34], 12: [0x0A, 0xF0], 13: [0], 14: [140], 15: [60], 16: [0, 210], 17: [40], 33: [0, 0], 47: [128], 48: [200], 49: [0x20, 0], 66: [0x36, 0xB0], 68: [0x80, 0], 73: [38] };
const bitmap = base => { const b = [0, 0, 0, 0]; for (const p of [...Object.keys(LIVE).map(Number), 0x20, 0x40]) { const i = p - base - 1; if (i >= 0 && i < 32) b[i >> 3] |= 0x80 >> i % 8; } return b; };
export class SimPort {
  constructor(kind) { Object.assign(this, { kind, text: '', header: '7DF', sent: [], rpm: 0, delay: 0, baud: 115200 }); }
  clear() { this.text = ''; } async close() { clearInterval(this.timer); } async setBaud(b) { this.baud = b; } async until() { await sleep(this.delay); return this.text; }
  async write(s) {
    const c = s.trim(); if (this.timer) { clearInterval(this.timer); this.timer = null; this.text += this.queue + 'STOPPED\r\r>'; } if (!c) return;
    if (FORBIDDEN.test(c)) throw new Error('FORBIDDEN COMMAND REACHED THE CAR: ' + c);
    this.sent.push(c); if (this.kind === 'unplug' && this.sent.length > 40) throw new Error('unplugged');
    if (c === 'STM') return this.broadcast();
    this.text = this.reply(c).join('\r') + '\r\r>';
  }
  // One moment of a made-up drive, n hundredths of a second in: pull away, cruise with a lane change, slow down
  drive(n) {
    const t = n / 100 % 40, w = x => { const v = Math.round(x) & 65535; return [v >> 8, v & 255]; };
    const kmh = t < 3 ? 0 : t < 13 ? (t - 3) * 6 : t < 28 ? 60 : Math.max(0, 60 - (t - 28) * 6), pull = t > 3 && t < 13, slow = t > 28 && t < 39, out = kmh * 33.7;
    const input = kmh < 4 ? 0 : Math.max(pull ? 1900 : 1150, out * .6), rpm = kmh < 4 ? 700 : input + 8, turn = t > 18 && t < 22 ? 30 * Math.sin((t - 18) * Math.PI / 2) : 0, st = w(-turn * 10);
    return [['180', [...w(rpm * 8), 0, 0, 0, 0, 0, 0]], ['284', [...w(kmh * 200), ...w(kmh * 200), ...w(kmh * 100), n & 255, 0]], ['002', [st[1], st[0], 0, 7, n & 15]], ['239', [pull ? 90 : slow || !kmh ? 0 : 35, 0, 0, 0, 0, 0, 0, 0]],
      ['292', [...w((16.5 + (pull ? 1.7 : slow ? -1.7 : 0)) / .0005), 0, 0, 0, 0, 0, 0]], ['176', [...w(out), ...w(input), 0, 0, 0, 0]], ['354', [0, 0, 0, 0, 0, 0, slow || t < 3 ? 0x14 : 4, 0]], ['421', [32, 0, 0]],
      ['60D', [0, 6 | (t > 17 && t < 20 && t * 1.5 % 1 < .5 ? 32 : 0), 0, 0, 0, 0, 0, 0]], ['280', [1, 0, 0, 0, 0, 0, 0, 0]], ['5C5', [64, 0, 0, 0, 0, 0, 0, 0]], ['551', [125, 0, 0, 0, 0, 0, 0, 0]], ['385', [0, 0, 132, 132, 100, 131, 240]]];
  }
  // Made-up broadcasts, delivered in pieces that cut messages in half the way USB does
  broadcast() {
    let n = 0; this.queue = '';
    this.timer = setInterval(() => {
      if (this.kind === 'off') return;
      for (const [id, bytes] of this.drive(n)) this.queue += id + hx(bytes).replaceAll(' ', '') + '\r';
      const cut = this.queue.length - n % 11; this.text += this.queue.slice(0, cut); this.queue = this.queue.slice(cut); n++;
      if (this.kind === 'full' && n % 20 === 0) { clearInterval(this.timer); this.timer = null; this.text += this.queue + 'BUFFER FULL\r\r>'; }
    }, 10);
  }
  reply(c) {
    if (c.startsWith('ATSH')) { this.header = c.slice(4); return ['OK']; }
    if (c.startsWith('ATCRA')) { this.filter = c.slice(5); return ['OK']; } if (c === 'ATCF700') { this.filter = '7XX'; return ['OK']; }
    if (c === 'ATD') { this.header = '7DF'; return ['OK']; }
    if (c === 'ATI') return ['ELM327 v1.4b']; if (c === 'STI') return ['STN2232 v5.0.0']; if (c === 'ATRV') return ['12.3V']; if (/^(AT|ST)/.test(c)) return ['OK'];
    if (this.kind === 'off') return ['SEARCHING...', 'UNABLE TO CONNECT'];
    if (this.kind === 'honda') return ['18 DA F1 11 06 41 00 BE 3F A8 13'];
    const d = c.match(/../g).map(x => parseInt(x, 16)), out = [];
    if (!/^7(DF|E0|E1)$/.test(this.header)) return this.header === '743' && (this.filter === '763' || this.filter === '7XX') ? frames('763', this.meter(d)) : ['NO DATA'];
    if (this.header !== '7E0') { const a = this.cvt(c, d); if (a) out.push(...frames('7E9', a)); }
    if (this.header !== '7E1') { const a = this.engine(d); if (a) out.push(...frames('7E8', a)); }
    return out.length ? out : ['NO DATA'];
  }
  cvt(c, d) {
    if (c === '0100') return [0x41, 0, 0x80, 0, 0, 0]; if (['03', '07', '0A'].includes(c)) return [d[0] + 0x40, 0];
    if (this.header !== '7E1') return null; if (this.kind === 'noread') return [0x7F, d[0], 0x11];
    if (c === '1902FF') return [0x59, 2, 0xFF, 7, 0x10, 0, 0x50, ...(this.kind === 'judder' ? [0x17, 0xF1, 0, 0x2F] : [])];
    if (c === '2101') { const v = Array(24).fill(0); v[7] = 2; v[8] = 188; v[19] = v[20] = 125; return [0x61, 1, ...v]; }
    if (c === '22110C') return [0x62, 0x11, 0x0C, 110];
    return [0x7F, d[0], 0x12];
  }
  // A made-up dashboard computer that shares two long values and refuses the rest
  meter([s, p, q]) { return s === 0x22 && p === 0x0E && q < 2 ? [0x62, p, q, 1, 2, 3, 4, 5, 6, 7, 8] : [0x7F, s, s === 0x22 ? 0x31 : 0x11]; }
  engine([s, p]) {
    if ([3, 7, 10].includes(s)) return [s + 0x40, 0];
    if (s === 1) { if (p % 32 === 0) return p <= 0x40 ? [0x41, p, ...bitmap(p)] : null; if (p === 12 && ++this.rpm < 3) return [0x41, 12, 0, 0]; return p === 13 && this.kind === 'moving' && this.sent.length > 200 ? [0x41, 13, 9] : LIVE[p] ? [0x41, p, ...LIVE[p]] : null; }
    if (s === 2) return p === 0 ? [0x42, 0, 0, 0x40, 0, 0, 0] : p === 2 ? [0x42, 2, 0, 0, 0] : null;
    if (s === 9) return p === 0 ? [0x49, 0, 0x40, 0, 0, 0] : p === 2 ? [0x49, 2, 1, ...[...'3N1SIMULATED00000'].map(x => x.charCodeAt())] : null;
    if (s === 6) return p === 0 ? [0x46, 0, 0x80, 0, 0, 0] : p === 1 ? [0x46, 1, 0x81, 0x0B, 0, 100, 0, 0, 0, 200] : null;
    return [0x7F, s, 0x11];
  }
}
