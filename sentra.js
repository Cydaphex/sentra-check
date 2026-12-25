// Read-only check of a 2018 Nissan Sentra through an OBDLink EX, from a web page. Same steps as sentra_scan.py.
// ask() refuses anything not in ALLOWED: no clearing codes (04, 14), actuator tests (08, 2F, 31), diagnostic
// sessions (10), resets (11), security access (27) or writing (2E, 3B, 34-37), and nothing Honda-only.
export const ALLOWED = /^(AT(D|I|E0|L0|S1|H1|M0|AL|CAF1|SP0|RV|DP)|STI|ATSH(7DF|7E0|7E1)|01[0-9A-F]{2}|02[0-9A-F]{2}00|03|07|0A|06[0-9A-F]{2}|09[0-9A-F]{2}|1902FF|17FF00|1800FF00|21(01|03|10|30)|2211(0[1-3A-F]|10))$/;
const allowed = c => ALLOWED.test(c) && !/\s/.test(c);
// The parked "read everything" sweep. 740, 707, 723 and 758 are published by OBDb for sibling Nissans; the rest are usual Nissan
// addresses that nobody has confirmed on a 2018 Sentra. Each gets one plain read, and only the ones that answer get more.
export const OTHERS = ['740', '742', '743', '744', '745', '746', '747', '752', '707', '723', '758'];
// Pages of 256 Nissan values to try with service 22. Page 20 stays out: it is where the Honda keeps its hybrid data.
const PAGES = ['F1', '11', '12', '10', '13', '00', '01', '02', '03', '04', '05', '0E'], AT = `7DF|7E[0-7]|${OTHERS.join('|')}`;
// Used only while sweep() runs. Still reads only: 19 lists codes, 21 and 22 read one value. No sessions, tests, clearing or writing.
export const SWEEP_ALLOWED = new RegExp(`^(ATSH(${AT})|ATFCSH(${AT})|ATFCSD300000|ATFCSM[01]|ATCF700|ATCM700|ATCRA(7[0-9A-F]{2})?|1901FF|1903|190A|21[0-9A-F]{2}|22(${PAGES.join('|')})[0-9A-F]{2})$`);
const sweepable = c => SWEEP_ALLOWED.test(c) && !/\s/.test(c);
export const CVT_READS = ['2101', '2103', '2110', '2130', '221103', '22110A', '22110B', '22110C', '22110D', '22110E'];
// Codes Nissan bulletin NTB20-035 ties to CVT judder on the 2018-2019 Sentra 1.8
const JUDDER = new Set('P0746 P0846 P0868 P0965 P17F0 P17F1 P17F2 P17F3 P17F4 P2857 P2858 P2859 P285A'.split(' '));
const W = (d, i = 0) => d[i] * 256 + d[i + 1], S = (d, i = 0) => (W(d, i) << 16) >> 16;
const pct = d => d[0] / 2.55, trim = d => (d[0] - 128) / 1.28, temp = d => d[0] - 40;
export const PIDS = {
  0x04: ['Engine load', pct, '%'], 0x05: ['Coolant', temp, 'C'], 0x06: ['Short fuel correction', trim, '%'], 0x07: ['Long fuel correction', trim, '%'],
  0x0B: ['Intake pressure', d => d[0], 'kPa'], 0x0C: ['Engine speed', d => W(d) / 4, 'rpm'], 0x0D: ['Speed', d => d[0], 'km/h'], 0x0E: ['Ignition timing', d => d[0] / 2 - 64, 'deg'],
  0x0F: ['Intake air', temp, 'C'], 0x10: ['Air flow', d => W(d) / 100, 'g/s'], 0x11: ['Throttle', pct, '%'], 0x21: ['Distance with engine light on', d => W(d), 'km'],
  0x2F: ['Fuel level', pct, '%'], 0x30: ['Warm-ups since codes cleared', d => d[0], ''], 0x31: ['Distance since codes cleared', d => W(d), 'km'],
  0x42: ['12V system', d => W(d) / 1000, 'V'], 0x44: ['Target mixture (lambda)', d => W(d) / 32768, ''], 0x46: ['Outside air', temp, 'C'], 0x49: ['Accelerator pedal', pct, '%'], 0x5C: ['Oil temperature', temp, 'C']
};
// Layouts published for sibling Nissans by OBDb (CC BY-SA 4.0), unconfirmed on a 2018 Sentra. Offsets count from after the id.
const CVT = {
  '2101': [['Turbine speed', d => W(d, 7), 'rpm'], ['Torque converter slip', d => S(d, 15), 'rpm'], ['Fluid temperature, reading 1', d => d[19] - 55, 'C'], ['Fluid temperature, reading 2', d => d[20] - 55, 'C']],
  '2110': [['Work hours', d => W(d, 4) / 6, 'h']], '2130': [['Fluid temperature (2130)', d => d[11] - 50, 'C']], '22110C': [['Fluid temperature (110C)', d => d[0] - 40, 'C']]
};
const WHO = { '7E8': 'engine', '7E9': 'transmission' }, IDLE = [0x0C, 0x0D, 0x04, 0x05, 0x06, 0x07, 0x0B, 0x0E, 0x0F, 0x10, 0x11, 0x42, 0x44];
const FAST = [0x0C, 0x0D, 0x04, 0x11, 0x49, 0x10, 0x0E], SLOW = [0x05, 0x06, 0x07, 0x0B, 0x0F, 0x2F, 0x42, 0x44, 0x46, 0x5C];
const hex = p => p.toString(16).toUpperCase().padStart(2, '0'), sleep = ms => new Promise(r => setTimeout(r, ms));
const far = c => Math.round(c * 9 / 5 + 32), miles = km => Math.round(km * .621371);
export const dtc = (a, b) => 'PCBU'[a >> 6] + (a >> 4 & 3) + (a & 15).toString(16).toUpperCase() + hex(b);
export class Stop extends Error {}

// Reassemble replies with 11-bit ids into {ecu: bytes}. A reply with a lost frame is dropped, never guessed.
export function messages(raw) {
  const out = {}, need = {};
  for (const line of raw.split(/[\r\n]+/)) {
    const tok = line.trim().split(/\s+/), ecu = tok[0];
    if (tok.length < 2 || !/^[0-9A-F]{3}$/.test(ecu) || !tok.slice(1).every(t => /^[0-9A-F]{2}$/.test(t))) continue;
    const d = tok.slice(1).map(t => parseInt(t, 16)), kind = d[0] >> 4;
    if (kind === 0 && d.length > d[0]) out[ecu] = d.slice(1, 1 + d[0]);
    else if (kind === 1) need[ecu] = { len: (d[0] & 15) * 256 + d[1], data: d.slice(2), next: 1 };
    else if (kind === 2 && need[ecu]) {
      const n = need[ecu];
      if ((d[0] & 15) !== (n.next & 15)) { delete need[ecu]; continue; }
      n.data.push(...d.slice(1)); n.next++;
    }
  }
  for (const [ecu, n] of Object.entries(need)) if (n.data.length >= n.len) out[ecu] = n.data.slice(0, n.len);
  return out;
}
// A module's own fault list. Entries that only mean "test not run yet" are left out.
export function makerCodes(cmd, d) {
  const out = {};
  if (cmd.startsWith('19')) for (let i = 3; i + 3 < d.length; i += 4) {
    const s = d[i + 3], state = s & 8 ? 'confirmed' : s & 1 ? 'failing now' : s & 4 ? 'pending' : s & 32 ? 'failed since last clear' : null;
    if (state && (d[i] || d[i + 1])) out[dtc(d[i], d[i + 1])] = state;
  } else for (let i = 2; i + 2 < d.length; i += 3) {
    const state = { 0x20: 'stored, not failing now', 0x40: 'pending', 0x60: 'stored and failing now' }[d[i + 2] & 0x60];
    if (state && (d[i] || d[i + 1])) out[dtc(d[i], d[i + 1])] = state;
  }
  return out;
}
export function monitors(d) {
  const [a, b, c, e] = d, rows = [['Misfire', b & 1, b & 16], ['Fuel system', b & 2, b & 32], ['Components', b & 4, b & 64]];
  ['Catalyst', 'Heated catalyst', 'EVAP', 'Secondary air', 'A/C refrigerant', 'O2 sensor', 'O2 heater', 'EGR/VVT'].forEach((n, i) => rows.push([n, c >> i & 1, e >> i & 1]));
  return { light: !!(a & 128), count: a & 127, waiting: rows.filter(r => r[1] && r[2]).map(r => r[0]) };
}

export class Sentra {
  constructor(port, { say = () => {}, live = () => {}, record = () => {}, idleMs = 60000, waitMs = 300000, quietMs = 60000 } = {}) {
    Object.assign(this, { port, say, onLive: live, onRecord: record, idleMs, waitMs, quietMs, header: null, sweeping: false, stopped: false, answers: {}, now: {} });
  }
  async ask(cmd, timeout = 1500) {
    if (!allowed(cmd) && !(this.sweeping && sweepable(cmd))) throw new Error('Blocked, not on the read-only list: ' + cmd);
    const t = new Date(); this.port.clear(); await this.port.write(cmd + '\r');
    const raw = (await this.port.until('>', timeout)).replace(/[\0>]/g, '').trim();
    this.onRecord(JSON.stringify({ t: t.toISOString(), to: this.header, cmd, raw }) + '\n');
    return this.answers[cmd] = raw;
  }
  async to(h) { if (this.header !== h) { await this.ask('ATSH' + h); this.header = h; } }
  async get(cmd, header = '7DF', timeout) {
    await this.to(header); const ok = parseInt(cmd.slice(0, 2), 16) + 0x40;
    return Object.fromEntries(Object.entries(messages(await this.ask(cmd, timeout))).filter(([, d]) => d[0] === ok));
  }
  async value(pid) {
    const d = (await this.get('01' + hex(pid), '7E0'))['7E8'], v = d && PIDS[pid] ? PIDS[pid][1](d.slice(2)) : NaN;
    if (!Number.isFinite(v)) return null;
    this.now[pid] = v; this.onLive(this.now); return v;
  }
  async supported(mode) {
    const found = new Set();
    for (let base = 0; base < 0x100 && (!base || found.has(base)); base += 0x20)
      for (const d of Object.values(await this.get(mode + hex(base) + (mode === '02' ? '00' : ''), '7DF', 5000)))
        d.slice(mode === '02' ? 3 : 2).slice(0, 4).forEach((b, i) => { for (let j = 0; j < 8; j++) if (b & 0x80 >> j) found.add(base + i * 8 + j + 1); });
    return [...found].filter(p => p % 0x20).sort((a, b) => a - b);
  }
  async connect() {
    await this.port.write('\r'); await sleep(200);
    for (const c of ['ATD', 'ATE0', 'ATM0', 'ATL0', 'ATS1', 'ATH1', 'ATAL', 'ATCAF1', 'ATSP0']) await this.ask(c, 3000);
    const volts = parseFloat(await this.ask('ATRV', 3000));
    for (let i = 0; ; i++) {
      const raw = await this.ask('0100', 12000);
      if (raw.includes('18 DA F1')) throw new Stop('This car answers like the Honda, not a Nissan Sentra, so I stopped. Check which car the cable is in.');
      if (/^7E[89] .*41 00/m.test(raw.replace(/\r/g, '\n'))) break;
      if (i === 2) throw new Stop('The cable works but the car is not answering. Push it fully in, turn the ignition ON, then try again.');
      await sleep(1000);
    }
    await this.ask('ATDP'); return volts;
  }
  async codes() {
    const out = {}, answered = { standard: false, '7E0': false, '7E1': false }, who = e => WHO[e] || e;
    for (const [cmd, state] of [['03', 'stored'], ['07', 'pending'], ['0A', 'permanent']]) for (const [ecu, d] of Object.entries(await this.get(cmd, '7DF', 5000))) {
      answered.standard = true;
      for (let i = 2; i + 1 < d.length; i += 2) if (d[i] || d[i + 1]) out[dtc(d[i], d[i + 1])] ??= `${state}, ${who(ecu)}`;
    }
    for (const h of ['7E0', '7E1']) for (const cmd of ['1902FF', '17FF00', '1800FF00']) {
      const got = Object.entries(await this.get(cmd, h, 5000));
      for (const [ecu, d] of got) { answered[h] = true; for (const [c, s] of Object.entries(makerCodes(cmd, d))) out[c] ??= `${s}, ${who(ecu)}, module's own list`; }
      if (got.length) break;
    }
    return { out, answered };
  }
  // Report: [{title, lines: [{text, bad}]}]
  async check() {
    const r = [], part = title => { const p = { title, lines: [] }; r.push(p); return (text, bad = false) => p.lines.push({ text, bad }); };
    this.say('Step 1 of 2. Key on, engine off. Reading for about a minute.');
    const volts = await this.connect(), { out, answered } = await this.codes();
    let note = part('Trouble codes');
    for (const [c, s] of Object.entries(out)) note(`${c}: ${s}${JUDDER.has(c) ? ". On Nissan's CVT judder list (NTB20-035)" : ''}`, true);
    if (!Object.keys(out).length) note('None found.');
    if (!answered.standard) note('The car did not answer the standard code request, so this is NOT a clean result.', true);
    if (!answered['7E1']) note('The transmission would not share its own code list. Judder codes P17F0 to P17F4 never light the engine light, so they could be stored without showing here. A Nissan dealer can read them.', true);
    note = part('Self-tests');
    const mon = (await this.get('0101'))['7E8'], m = mon && monitors(mon.slice(2, 6));
    if (m) { note(`Engine light ${m.light ? 'ON' : 'off'}, ${m.count} codes.`, m.light); note(m.waiting.length ? `Not finished: ${m.waiting.join(', ')}. Codes may have been cleared or the battery disconnected recently, which can hide a problem.` : 'All finished.', !!m.waiting.length); }
    for (const p of [0x30, 0x31, 0x21]) { const v = await this.value(p); if (v !== null) note(`${PIDS[p][0]}: ${p === 0x30 ? v : miles(v) + ' miles'}`); }
    await this.get('020200');
    for (const p of await this.supported('02')) if (p !== 2) await this.get(`02${hex(p)}00`);
    for (const p of await this.supported('09')) await this.get('09' + hex(p), '7DF', 5000);
    const fails = [];
    for (const p of await this.supported('06')) for (const [ecu, d] of Object.entries(await this.get('06' + hex(p), '7DF', 5000)))
      for (let i = 1; i + 8 < d.length; i += 9) { const g = d[i + 2] >= 0x80 ? S : W, [v, lo, hi] = [3, 5, 7].map(k => g(d, i + k)); if (v < lo || v > hi) fails.push(`${WHO[ecu] || ecu} test ${hex(d[i])}/${hex(d[i + 1])}: ${v}, limits ${lo} to ${hi}`); }
    note = part('On-board test results'); fails.forEach(f => note(f, true)); if (!fails.length) note('No test outside its limits.');
    const live = await this.supported('01'), cvt = []; for (const c of CVT_READS) if (Object.keys(await this.get(c, '7E1')).length) cvt.push(c);

    this.say('Step 2 of 2. Start the engine now, in Park with the brake held. I will notice when it runs.');
    note = part('Engine idling'); const end = Date.now() + this.waitMs; let running = false;
    while (Date.now() < end && !(running = (await this.value(0x0C) || 0) >= 400)) { if (this.stopped) throw new Stop('Stopped.'); await sleep(1000); }
    if (!running) note('Skipped, the engine was not started.');
    else {
      this.say('Engine running. Leave it idling for about a minute.');
      for (const p of live) await this.get('01' + hex(p));
      const v = {}, until = Date.now() + this.idleMs;
      while (Date.now() < until) { if (this.stopped) throw new Stop('Stopped.'); for (const p of IDLE) if (live.includes(p)) { const x = await this.value(p); if (x !== null) (v[p] ??= []).push(x); } }
      const avg = p => v[p] ? v[p].reduce((a, b) => a + b) / v[p].length : null, rpm = v[0x0C];
      if (rpm) note(`Idle speed ${avg(0x0C).toFixed(0)} rpm, ranging ${Math.min(...rpm).toFixed(0)} to ${Math.max(...rpm).toFixed(0)}`);
      if (v[5]) { const c = v[5].at(-1); note(`Coolant ${far(c)} °F${c >= 75 ? '' : ', still warming up, so fuel readings are not final'}`); }
      if (v[6] && v[7]) { const t = avg(6) + avg(7), a = Math.abs(t); note(`Fuel correction ${t > 0 ? '+' : ''}${t.toFixed(1)}%, ${a <= 10 ? 'normal' : a <= 15 ? 'worth watching' : 'HIGH: possible air leak, sensor or fuel problem'}`, a > 15); }
      if (v[0x42]) { const x = avg(0x42), ok = x >= 12.9 && x <= 15.1; note(`Charging ${x.toFixed(1)} V, ${ok ? 'normal' : 'outside the usual range, check battery and alternator'}`, !ok); }
      for (const c of cvt) await this.get(c, '7E1');
    }
    note = part('12V battery'); if (volts) note(`${volts} V with the ignition on${volts < 12 ? ', which is low' : ''}`, volts < 12); else note('Not read.');
    note = part('Transmission data');
    for (const c of cvt) for (const d of Object.values(messages(this.answers[c]))) if (d[0] !== 0x7F) for (const [n, f, u] of CVT[c] || []) { const x = f(d.slice(c.length / 2)); if (Number.isFinite(x)) note(`${n}: ${u === 'C' ? far(x) + ' °F' : Math.round(x) + ' ' + u}`); }
    note(cvt.length ? 'These layouts come from sibling Nissans. Trust a number only if it is plausible and changes as the car warms up.' : 'The transmission did not share extra data with plain reads.');
    return r;
  }
  async drive() {
    this.say('Connecting to the car.'); await this.connect();
    const live = await this.supported('01'), cvt = []; for (const c of ['2101', '22110C', '2130']) if (Object.keys(await this.get(c, '7E1')).length) cvt.push(c);
    const fast = FAST.filter(p => live.includes(p)), slow = SLOW.filter(p => live.includes(p)), range = {}; if (!slow.length) slow.push(5);
    this.say('Recording. Put the phone somewhere safe and keep your eyes on the road. It stops by itself about a minute after the car is switched off.');
    let heard = Date.now();
    for (let n = 0; !this.stopped && Date.now() - heard < this.quietMs; n++) {
      for (const p of [...fast, slow[n % slow.length]]) { const v = await this.value(p); if (v !== null) { heard = Date.now(); const q = range[p] ??= [v, v]; q[0] = Math.min(q[0], v); q[1] = Math.max(q[1], v); } }
      if (cvt.length && n % 5 === 0) await this.get(cvt[n / 5 % cvt.length], '7E1');
    }
    const say = (p, v) => PIDS[p][2] === 'C' ? far(v) + ' °F' : PIDS[p][2] === 'km/h' ? miles(v) + ' mph' : `${+v.toFixed(1)} ${PIDS[p][2]}`.trim();
    return [{ title: 'Lowest and highest on this drive', lines: Object.entries(range).map(([p, [a, b]]) => ({ text: `${PIDS[p][0]}: ${say(p, a)} to ${say(p, b)}`, bad: false })) }];
  }
  // Every value the car's computers will share with plain reads. Parked only: it stops unless the car itself keeps saying 0 mph.
  async sweep() {
    const r = [], part = title => { const p = { title, lines: [] }; r.push(p); return (text, bad = false) => p.lines.push({ text, bad }); };
    this.say('Connecting to the car.'); await this.connect(); this.sweeping = true;
    try {
      await this.parked();
      let note = part('Standard values');
      for (const [mode, name] of [['01', 'live values'], ['06', 'on-board tests'], ['09', 'vehicle information']]) {
        this.say(`Reading ${name}. Stay parked.`); const count = {};
        for (const p of await this.supported(mode)) { await this.parked(); for (const ecu of Object.keys(await this.get(mode + hex(p), '7DF', 5000))) count[ecu] = (count[ecu] || 0) + 1; }
        for (const [ecu, n] of Object.entries(count)) note(`${WHO[ecu] || ecu}: ${n} ${name}`);
      }
      for (const c of ['03', '07', '0A']) await this.get(c, '7DF', 5000);
      // Who else is there? One plain read each. Any answer counts, even a refusal.
      const found = []; note = part('Computers that answered');
      for (let i = 0; i < 8 + OTHERS.length; i++) {
        const h = i < 8 ? hex(0x7E0 + i) : OTHERS[i - 8]; this.say(`Looking for other computers, ${i + 1} of ${8 + OTHERS.length}. Stay parked.`); await this.parked();
        await this.ask('ATCM700'); await this.ask('ATCF700'); await this.to(h);
        const hit = Object.entries(messages(await this.ask('22F100'))).find(([, d]) => d[0] === 0x7F && d[1] === 0x22 || d[0] === 0x62 && d[1] === 0xF1 && d[2] === 0);
        await this.ask('ATCRA'); if (hit) { found.push([h, hit[0]]); note(`${WHO[hit[0]] || 'address ' + h}`); }
      }
      if (!found.length) note('None beyond the standard answers.');
      note = part('Nissan values');
      for (const [h, from] of found) {
        const name = WHO[from] || 'address ' + h; let got = 0, session = false;
        const enter = async () => { await this.to(h); for (const c of ['ATCRA' + from, 'ATFCSH' + h, 'ATFCSD300000', 'ATFCSM1']) await this.ask(c); };
        const leave = async () => { await this.ask('ATFCSM0'); await this.ask('ATCRA'); };
        const lists = [['1902FF', '1901FF', '1903', '190A'], ['17FF00', '1800FF00'], Array.from({ length: 256 }, (_, i) => '21' + hex(i)), ...PAGES.map(p => Array.from({ length: 256 }, (_, i) => '22' + p + hex(i)))], dead = new Set();
        let checked = Date.now(); await enter();
        for (const list of lists) {
          let silent = 0;
          for (const [i, cmd] of list.entries()) {
            const service = cmd.slice(0, 2); if (dead.has(service)) continue;
            if (Date.now() - checked > 2000) { await leave(); await this.parked(); await enter(); checked = Date.now(); this.say(`Reading ${name}, ${got} values so far. Stay parked.`); }
            if (this.stopped) throw new Stop('Stopped. What was read so far is saved.');
            const d = messages(await this.ask(cmd))[from];
            if (!d) { if (++silent >= 5) break; continue; }
            silent = 0;
            if (d[0] === parseInt(service, 16) + 0x40) got++;
            else if (d[0] === 0x7F && [0x11, 0x7F].includes(d[2])) { dead.add(service); if (d[2] === 0x7F) session = true; }   // refuses this kind of read altogether
          }
        }
        await leave(); note(`${name}: ${got} answers${session ? '. Some reads need a special diagnostic session, which this page never opens' : ''}`);
      }
      return r;
    } finally { try { await this.ask('ATFCSM0'); await this.ask('ATCRA'); } catch { /* cable already gone */ } this.sweeping = false; }
  }
  async parked() {
    if (this.stopped) throw new Stop('Stopped. What was read so far is saved.');
    if (Date.now() - (this.zeroAt || 0) < 1500) return;
    let v = null; for (let i = 0; i < 3 && v === null; i++) v = await this.value(0x0D);
    if (v === null) throw new Stop('The car stopped reporting its speed, so I stopped. What was read so far is saved.');
    if (v > 0) throw new Stop('The car is moving, so I stopped. Only run this while parked. What was read so far is saved.');
    this.zeroAt = Date.now();
  }
  async finish() { try { await this.ask('ATD', 2000); } catch { /* cable already gone */ } }   // leave no Nissan settings for the CR-Z page
}
