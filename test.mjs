// node test.mjs: read-only list, decoding, practice runs, and the USB driver through a stand-in chip
import assert from 'node:assert';
import { ALLOWED, SWEEP_ALLOWED, CVT_READS, Sentra, messages, makerCodes } from './sentra.js';
import { SimPort } from './sim.js';
import { UsbPort } from './usb.js';
import { decode, Trip } from './live.js';
import { Listener, RAW_ALLOWED, sync } from './listen.js';
for (const c of ['04', '14FFFFFF', '0801', '2F0101', '31010203', '2701', '1101', '1003', '10C0', '1081', '2EF190', '3B01', 'ATZ', 'ATPP2CSV81', 'ATMA', 'ATSP7', 'ATSHDBEFF1', 'ATSHDA11F1', '222010', '222012', '221201', '0100;04', '03\r04', ' 04']) assert(!ALLOWED.test(c), c);
for (const c of ['0100', '03', '020200', '1902FF', '17FF00', 'ATSH7E1', 'ATD', ...CVT_READS]) assert(ALLOWED.test(c), c);
assert.deepEqual(messages('7E8 10 0A 43 04 01 01\r7E8 22 01'), {}, 'lost frames are dropped');
assert.deepEqual(makerCodes('1902FF', [0x59, 2, 0xFF, 0x17, 0xF1, 0, 0x2F, 7, 0x10, 0, 0x50]), { P17F1: 'confirmed' });
assert.deepEqual(makerCodes('17FF00', [0x57, 1, 8, 0x68, 0x60]), { P0868: 'stored and failing now' });
const blocked = new Sentra(new SimPort('healthy')); await assert.rejects(blocked.ask('04'), /Blocked/); assert.equal(blocked.port.sent.length, 0);
const run = async (kind, what = 'check', port = new SimPort(kind)) => {
  const log = [], car = new Sentra(port, { idleMs: 300, waitMs: 20000, quietMs: 300, record: l => log.push(JSON.parse(l)) }); let text;
  if (what === 'drive') setTimeout(() => { car.stopped = true; }, 1500);
  try { text = (await car[what]()).flatMap(p => [p.title, ...p.lines.map(l => l.text)]).join('\n'); } catch (e) { text = 'ERROR ' + e.message; }
  await car.finish(); if (port.sent) assert(port.sent.every(c => ALLOWED.test(c) || what === 'sweep' && SWEEP_ALLOWED.test(c))); return { text, log, port };
};
const want = { healthy: ['None found.', 'All finished.', 'Fuel correction +3.9%, normal', 'Charging 14.0 V, normal', '5090 miles', 'Fluid temperature (110C): 158 °F'], judder: ['P17F1: confirmed, transmission', 'judder list'], noread: ['would not share its own code list', 'did not share extra data'], honda: ['ERROR This car answers like the Honda'], off: ['ERROR The cable works but the car is not answering'], unplug: ['ERROR unplugged'] };
await Promise.all(Object.entries(want).map(async ([k, texts]) => { const { text, port } = await run(k); for (const t of texts) assert(text.includes(t), `${k}: ${t}\n${text}`); assert(!text.includes('P0710')); if (k !== 'unplug') assert.equal(port.sent.at(-1), 'ATD'); }));
const d = await run('healthy', 'drive'); assert(d.text.includes('Engine speed') && d.log.length > 50, d.text);
// the real USB driver, with 64-byte packets that each start with two status bytes
const sim = new SimPort('judder'), q = [], dev = { opened: false, configuration: null, async open() {}, async close() {}, async claimInterface() {}, async controlTransferOut() {},
  async selectConfiguration() { this.configuration = { interfaces: [{ interfaceNumber: 0, alternates: [{ endpoints: [{ endpointNumber: 1, direction: 'in' }, { endpointNumber: 2, direction: 'out' }] }] }] }; },
  async transferOut(e, b) { sim.clear(); await sim.write(new TextDecoder().decode(b)); q.push(...new TextEncoder().encode(sim.text)); },
  async transferIn() { await new Promise(r => setTimeout(r, 1)); return { status: 'ok', data: new DataView(Uint8Array.from([1, 96, ...q.splice(0, 62)]).buffer) }; } };
const u = await run('judder', 'check', await UsbPort.open(dev)); assert(u.text.includes('P17F1: confirmed'), u.text);
// record everything: silent settings only, whole messages, survives overflows, leaves the adapter as it was
for (const c of ['0100', '03', '22F190', 'STMA', 'ATMA', 'STP33', 'STCMM1', 'ATCSM0', 'ATSH7DF', 'STM\r0100', 'STPX']) assert(!RAW_ALLOWED.test(c), c);
const listen = async (kind, ms = 1500) => {
  const port = new SimPort(kind); let text = '', state; await sync(port); port.sent = [];
  const l = new Listener(port, { record: t => { text += t; }, heard: h => { state = h; }, quietMs: 300 }); setTimeout(() => { l.stopped = true; }, ms);
  const report = await l.listen(); await l.finish(); await port.close();
  for (const c of port.sent) assert(RAW_ALLOWED.test(c), 'sent ' + c);
  assert.equal(port.baud, 115200); return { port, text, state, l, report };
};
for (const kind of ['healthy', 'full']) {
  const r = await listen(kind), rows = r.text.trim().split('\n');
  for (const x of rows) assert(/^(# start .*|#T \d+|(180|284|239|292|176|354|60D|280|5C5|551)[0-9A-F]{16}|385[0-9A-F]{14}|002[0-9A-F]{10}|421[0-9A-F]{6}|BUFFER FULL|STOPPED)$/.test(x), 'cut message: ' + x);
  assert.equal(r.l.ids.size, 13); assert(r.l.messages > 100); assert.equal(r.l.overflows > 1, kind === 'full'); assert(r.state.hearing);
}
const none = await listen('off'); assert.equal(none.l.messages, 0); assert(none.report[0].lines[1].bad); assert(none.port.sent.filter(c => c === 'STM').length > 1, 'restarts after silence');
// parked sweep: reads only, finds the extra computer, skips services a computer refuses, stops if the car moves
for (const c of ['04', '14FFFFFF', '1003', '10C0', '1101', '2701', '2EF190', '2F0101', '3101FF00', '3B01', '3E00', '222010', '222012', '23000000', 'ATSHDBEFF1', 'ATSH760', 'ATCRA7', '2101\r04', '22F190 ', '1904']) assert(!SWEEP_ALLOWED.test(c) || /\s/.test(c), c);
await assert.rejects(new Sentra(new SimPort('healthy')).ask('22F190'), /Blocked/, 'sweep reads are off outside the sweep');
const sweep = await run('noread', 'sweep'), asked = sweep.log.filter(x => !/^(AT|ST)/.test(x.cmd));
assert(asked.every(x => ALLOWED.test(x.cmd) || SWEEP_ALLOWED.test(x.cmd))); assert(sweep.text.includes('address 743: 2 answers'), sweep.text);
assert(asked.some(x => x.to === '743' && x.cmd === '220E01' && x.raw.includes('763 21')), 'long answers arrive whole');
assert.equal(asked.filter(x => x.to === '7E1' && x.cmd.startsWith('21')).length, 1, 'a refused service is asked once');
assert(!asked.some(x => /^(04|08|1[014]|2[3-9A-F]|3)/.test(x.cmd)));
const moved = await run('moving', 'sweep', Object.assign(new SimPort('moving'), { delay: 3 })); assert(/moving/.test(moved.text), moved.text); assert(moved.log.at(-1).cmd === 'ATD');
// dashboard decoding, with made-up messages
const seen = o => new Map(Object.entries(o).map(([id, hex]) => [id, { line: id + hex, t: 1000 }]));
const v = decode(seen({ 180: '1F40000000000000', 284: '3200320019000000', '002': '6AFF000700', 421: '200000', '60D': '0826000000000000', 280: '0300000000000000', '5C5': '4400000000000000', 354: '0000000000001400', 292: '80E8000000000000', 551: '7D00000000000000', 176: '0640032000000000', 385: '000384846483F0' }), 1500);
assert.equal(v.rpm, 1000); assert.equal(v.mph.toFixed(1), '39.8'); assert.equal(v.gear, 'D'); assert.equal(v.steer, 15); assert(v.left && !v.right && v.brake && v.parking && !v.belt);
assert.deepEqual(v.doors, ['driver']); assert(Math.abs(v.g) < .001); assert.equal(v.coolant, 185); assert.equal(v.ratio, .5); assert.equal(v.slip, 200); assert.deepEqual(v.tires, [33, 33, 25, 32.75]); assert.equal(v.pedal, null);
assert(Object.values(decode(seen({ 180: '1F40000000000000', 284: '32' }), 9000)).every(x => x === null), 'old or short messages show nothing');
const trip = new Trip(); for (let t = 1; t <= 3600e3 / 100; t++) trip.add({ mph: 30, rpm: 900 }, t * 100); assert.equal(trip.miles.toFixed(1), '30.0'); assert.equal(trip.topRpm, 900);
// a page that was off the screen says how much it missed, and never joins the pieces on either side
{ const port = new SimPort('healthy'), real = Date.now; let skew = 0, text = '', state; Date.now = () => real() + skew; await sync(port);
  const l = new Listener(port, { record: t => { text += t; }, heard: h => { state = h; } }); setTimeout(() => { skew = 60000; }, 500); setTimeout(() => { l.stopped = true; }, 1000);
  const report = await l.listen(); Date.now = real; await l.finish(); await port.close();
  assert(state.missed > 59000 && state.missed < 62000 && /# missed 60\d{3} ms/.test(text) && report[0].lines.some(x => x.bad && /1 min 0 s/.test(x.text)), JSON.stringify(report)); }
console.log('all phone tests ok'); process.exit(0);
