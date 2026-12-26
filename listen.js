// Saves every message the car broadcasts, without sending anything to it. Same steps and file format as the CR-Z raw recorder.
// Only adapter settings and "monitor" are allowed here. STCMM0 and ATCSM1 keep the adapter fully silent: it does not even acknowledge.
// ATCAF0 shows every message as received, including ones the adapter would otherwise hide for not looking like diagnostic replies.
import { Stop } from './sentra.js';
import { HIGH } from './usb.js';
export const RAW_ALLOWED = /^(ATI|STI|ATD|AT(E0|L0|S0|H1|M0|CSM1|CAF0)|STP31|STCMM0|STFAC|STFPA 000,000|STM|STSBR (115200|2000000))$/;
const SETUP = ['ATE0', 'ATL0', 'ATS0', 'ATH1', 'ATM0', 'STP31', 'ATCSM1', 'STCMM0', 'ATCAF0', 'STFAC', 'STFPA 000,000'];
const sleep = ms => new Promise(r => setTimeout(r, ms));

export const clock = ms => { const s = Math.round(ms / 1000); return `${Math.floor(s / 60)} min ${s % 60} s`; };

// Make sure the adapter is at 115200: an interrupted recording leaves it at high speed
export async function sync(port) {
  const id = async () => { port.clear(); await port.write('\r'); await sleep(150); port.clear(); await port.write('ATI\r'); return (await port.until('>', 1200)).includes('ELM327'); };
  if (await id()) return;
  await port.setBaud(HIGH);
  if (await id()) { await port.write('STSBR 115200\r'); await sleep(200); }
  await port.setBaud(115200);
  if (!await id()) throw new Stop('The adapter did not answer. Unplug the cable, plug it back in and try again.');
}

export class Listener {
  constructor(port, { say = () => {}, heard = () => {}, record = () => {}, quietMs = 10000 } = {}) {
    Object.assign(this, { port, say, onHeard: heard, onRecord: record, quietMs, stopped: false, fast: false, part: '', messages: 0, ids: new Set(), latest: new Map(), overflows: 0, missed: 0 });
  }
  async send(cmd) {
    if (!RAW_ALLOWED.test(cmd)) throw new Error('Blocked, not on the listening list: ' + cmd);
    this.port.clear(); await this.port.write(cmd + '\r');
  }
  async set(cmd) { await this.send(cmd); return this.port.until('>', 1500); }
  // Whole lines only, so a time mark never lands inside a message. Returns true when the adapter has stopped and shows its prompt.
  take(text) {
    const now = Date.now(), lines = (this.part + text).replace(/\0/g, '').split(/[\r\n]+/), prompt = lines.at(-1).includes('>');
    this.part = prompt ? '' : lines.pop();
    let out = '';
    for (const l of lines) {
      const line = l.replaceAll('>', '').trim(); if (!line) continue;
      out += line + '\n';
      if (/^[0-9A-F]{3,}$/.test(line)) { const id = line.slice(0, line.length % 2 ? 3 : 8); this.messages++; this.ids.add(id); this.latest.set(id, { line, t: now }); }   // 11-bit ids are 3 digits, 29-bit are 8
      else if (line.includes('BUFFER FULL')) this.overflows++;
    }
    if (out) this.onRecord(out);
    return prompt;
  }
  async listen() {
    const p = this.port; this.say('Getting ready.');
    for (const c of SETUP) if (!(await this.set(c)).includes('OK')) throw new Stop('The adapter refused a listening setting (' + c + '), so nothing was recorded.');
    await this.send(`STSBR ${HIGH}`); await sleep(200); this.fast = true; await p.setBaud(HIGH);
    if (!(await this.set('STI')).includes('STN')) throw new Stop('The adapter did not switch to high speed. Unplug the cable, plug it back in and try again.');
    const t0 = Date.now(); let heard = 0, poked = t0, n = 0, last = t0;
    this.onRecord(`# start ${new Date(t0).toISOString()}\n`); await this.send('STM');
    while (!this.stopped) {
      await sleep(100); if (p.dead) { this.take(p.text); throw p.dead; }
      const s = p.text, now = Date.now(); p.clear();
      // Android stops a page that is off screen for a while, and nothing is saved until it is shown again
      if (now - last > 3000) { this.missed += now - last; this.part = ''; this.onRecord(`# missed ${now - last} ms, page was off screen\n`); }
      last = now;
      const idle = s && this.take(s);
      if (this.messages > n) { n = this.messages; heard = now; }
      if (idle) await p.write('STM\r');   // stopped by an overflow or a bus error: carry on listening
      else if (now - Math.max(heard, poked) > this.quietMs) { poked = now; await p.write('\r'); }   // silent: make the adapter show its prompt, which restarts listening
      this.onRecord(`#T ${now - t0}\n`);
      this.onHeard({ seconds: (now - t0) / 1000, messages: this.messages, ids: this.ids.size, overflows: this.overflows, missed: this.missed, hearing: now - heard < 2000, latest: this.latest });
    }
    const lines = [{ text: `${this.messages.toLocaleString('en-US')} messages of ${this.ids.size} different kinds in ${clock(Date.now() - t0)}` }];
    if (!this.messages) lines.push({ text: 'The car sent nothing on its own. If the ignition was on, this port may only pass answers to questions.', bad: true });
    if (this.missed) lines.push({ text: `Nothing was saved for ${clock(this.missed)} because this page was not on the screen.`, bad: true });
    if (this.overflows) lines.push({ text: `The adapter fell behind ${this.overflows} times, so some messages are missing.`, bad: true });
    return [{ title: 'Heard from the car', lines }];
  }
  // Back to normal speed and settings, so the check and the CR-Z page find the adapter as they expect
  async finish() {
    if (this.port.dead) return;
    try {
      this.port.clear(); await this.port.write('\r'); this.take(await this.port.until('>', 500));
      await this.set('ATD'); if (this.fast) { await this.send('STSBR 115200'); await sleep(200); await this.port.setBaud(115200); }
    } catch { /* cable already gone */ }
  }
}
