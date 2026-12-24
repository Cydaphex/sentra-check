// Cable drivers, copied unchanged from the CR-Z phone dashboard
// Text buffer shared by both kinds of connection
class Port {
  constructor() { this.text = ''; this.dead = null; this.wake = () => {}; }
  got(bytes) { this.text += String.fromCharCode(...bytes); this.wake(); }
  fail(e) { this.dead = e; this.wake(); }
  clear() { this.text = ''; }
  async until(mark, ms) {
    const end = Date.now() + ms;
    while (!this.text.includes(mark)) {
      if (this.dead) throw this.dead;
      const left = end - Date.now(); if (left <= 0) break;
      await new Promise(r => { const k = setTimeout(r, left); this.wake = () => { clearTimeout(k); r(); }; });
    }
    return this.text;
  }
}

// FTDI FT-X chip over WebUSB. Vendor requests: 0 reset, 2 flow control, 3 baud, 4 data format, 9 latency timer.
// Every 64-byte packet from the chip starts with two status bytes, which are dropped.
export class UsbPort extends Port {
  static async open(dev) {
    const p = new UsbPort(); p.dev = dev;
    if (!dev.opened) await dev.open();
    if (!dev.configuration) await dev.selectConfiguration(1);
    const i = dev.configuration.interfaces[0]; await dev.claimInterface(i.interfaceNumber);
    const ep = i.alternates[0].endpoints; p.in = ep.find(e => e.direction === 'in').endpointNumber; p.out = ep.find(e => e.direction === 'out').endpointNumber;
    const ctl = (request, value, index = 0) => dev.controlTransferOut({ requestType: 'vendor', recipient: 'device', request, value, index });
    await ctl(0, 0); await ctl(3, 0x001A); await ctl(4, 8); await ctl(2, 0); await ctl(9, 2); await ctl(0, 1); await ctl(0, 2);   // 115200, 8N1
    p.pump(); return p;
  }
  async pump() {
    try {
      for (;;) {
        const r = await this.dev.transferIn(this.in, 512);
        if (r.status === 'stall') { await this.dev.clearHalt('in', this.in); continue; }
        const b = new Uint8Array(r.data.buffer, r.data.byteOffset, r.data.byteLength);
        for (let o = 0; o < b.length; o += 64) if (b.length - o > 2) this.got(b.subarray(o + 2, Math.min(o + 64, b.length)));
      }
    } catch (e) { this.fail(e); }
  }
  async write(s) { await this.dev.transferOut(this.out, new TextEncoder().encode(s)); }
  async close() { try { await this.dev.close(); } catch { /* already gone */ } }
}

export class SerialPort_ extends Port {
  static async open(sp) {
    const p = new SerialPort_(); p.sp = sp; await sp.open({ baudRate: 115200, bufferSize: 8192 }); p.w = sp.writable.getWriter(); p.pump(); return p;
  }
  async pump() {
    try { this.r = this.sp.readable.getReader(); for (;;) { const { value, done } = await this.r.read(); if (done) break; this.got(value); } throw new Error('port closed'); } catch (e) { this.fail(e); }
  }
  async write(s) { await this.w.write(new TextEncoder().encode(s)); }
  async close() { try { await this.r.cancel(); this.w.releaseLock(); await this.sp.close(); } catch { /* already gone */ } }
}

// ask = true shows the browser's device chooser (needs a tap); otherwise reuse a cable allowed before
export async function connect(ask) {
  const android = /Android/i.test(navigator.userAgent), ftdi = [{ vendorId: 0x0403 }];
  if (android && navigator.usb) {
    const d = (await navigator.usb.getDevices()).find(x => x.vendorId === 0x0403) || (ask && await navigator.usb.requestDevice({ filters: ftdi }));
    return d ? UsbPort.open(d) : null;
  }
  if (navigator.serial) {
    const d = (await navigator.serial.getPorts())[0] || (ask && await navigator.serial.requestPort({ filters: [{ usbVendorId: 0x0403 }] }));
    return d ? SerialPort_.open(d) : null;
  }
  throw new Error('This browser cannot reach a USB cable. Use Chrome on Android.');
}
