// node test.mjs: read-only list, decoding, practice runs, and the USB driver through a stand-in chip
import assert from 'node:assert';
import { ALLOWED, CVT_READS, Sentra, messages, makerCodes } from './sentra.js';
import { SimPort } from './sim.js';
import { UsbPort } from './usb.js';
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
  await car.finish(); if (port.sent) assert(port.sent.every(c => ALLOWED.test(c))); return { text, log, port };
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
  for (const x of rows) assert(/^(# start .*|#T \d+|180[0-9A-F]{16}|284[0-9A-F]{16}|551[0-9A-F]{16}|6E2[0-9A-F]{6}|BUFFER FULL|STOPPED)$/.test(x), 'cut message: ' + x);
  assert.equal(r.l.ids.size, 4); assert(r.l.messages > 100); assert.equal(r.l.overflows > 1, kind === 'full'); assert(r.state.hearing);
}
const none = await listen('off'); assert.equal(none.l.messages, 0); assert(none.report[0].lines[1].bad); assert(none.port.sent.filter(c => c === 'STM').length > 1, 'restarts after silence');
console.log('all phone tests ok'); process.exit(0);
