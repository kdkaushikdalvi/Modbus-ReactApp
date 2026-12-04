import { describe, expect, it } from 'vitest';
import { BmsMonitor, Colors, PACK_LOST_TIMEOUT_MS } from './bmsMonitor';
import { RxBuffer, buildReadRequest, computeCRC16, hex } from './modbus';
import type { PortHandle, PortProvider, SerialTransport } from './serial';

function withCrc(bytes: number[]): Uint8Array {
  const crc = computeCRC16(bytes, bytes.length);
  return Uint8Array.from([...bytes, crc & 0xff, crc >> 8]);
}

function readReply(slave: number, regs: number[]): Uint8Array {
  const body = [slave, 0x04, regs.length * 2];
  for (const r of regs) body.push(r >> 8, r & 0xff);
  return withCrc(body);
}

class FakeTransport implements SerialTransport {
  onData: ((chunk: Uint8Array) => void) | null = null;
  written: Uint8Array[] = [];
  failWrites = false;
  async open() {}
  async close() {}
  async write(data: Uint8Array) {
    if (this.failWrites) throw new Error('The device is not connected');
    this.written.push(data);
  }
}

function setup() {
  let t = 0;
  const transport = new FakeTransport();
  const handle: PortHandle = { name: 'PORT1', createTransport: () => transport };
  const provider: PortProvider = {
    supported: true,
    getPorts: async () => [handle],
    requestPort: async () => {},
  };
  const m = new BmsMonitor({
    provider,
    now: () => t,
    clock: () => new Date(2026, 11, 4, 16, 5, 20, 36),
    setInterval: () => 1,
    clearInterval: () => {},
  });
  const advance = async (ms: number) => {
    for (let i = 0; i < ms; i += 50) {
      t += 50;
      m.tick();
      await Promise.resolve();
    }
  };
  return { m, transport, advance, now: () => t };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe('modbus helpers', () => {
  it('builds the same request frames as the C# app (terminal capture)', () => {
    expect(hex(buildReadRequest(0x13, 0x04, 0x1000, 2))).toBe('13 04 10 00 00 02 76 79');
    expect(hex(buildReadRequest(0x14, 0x04, 0x1000, 2))).toBe('14 04 10 00 00 02 77 CE');
    expect(hex(buildReadRequest(0x1a, 0x04, 0x1000, 2))).toBe('1A 04 10 00 00 02 76 E0');
    expect(hex(buildReadRequest(0x11, 0x04, 0x1000, 0x37))).toBe('11 04 10 00 00 37 B7 8C');
  });

  it('splits frames by length and flags bad data', () => {
    const rx = new RxBuffer();
    const f = readReply(0x13, [1, 2]);
    expect(rx.push(f.slice(0, 4))).toHaveLength(0);
    expect(rx.push(f.slice(4))).toHaveLength(1);
    rx.push([0x3f, 0x12]);
    expect(rx.badReason).toBe('unsupported function 0x12');
    rx.clear();
    const bad = readReply(0x13, [1, 2]);
    bad[bad.length - 1] ^= 0xff;
    rx.push(bad);
    expect(rx.badReason).toBe('CRC FAIL');
  });
});

describe('BmsMonitor', () => {
  it('starts with defaults and lists ports', async () => {
    const { m } = setup();
    await m.init();
    const s = m.getState();
    expect(s.ports).toEqual(['PORT1']);
    expect(s.port).toBe('PORT1');
    expect([s.baud, s.dataBits, s.stopBits, s.parity]).toEqual(['9600', '8', 'One', 'None']);
    expect(s.cells.every((c) => c.text === 'N/A' && c.color === Colors.LightGoldenrodYellow)).toBe(true);
  });

  it('warns when no port is selected', async () => {
    const { m } = setup();
    await m.openClick();
    expect(m.getState().dialog?.text).toBe('Select a COM port first (press Refresh if the list is empty).');
  });

  it('polls, decodes slave 0x11 and updates the cells', async () => {
    const { m, transport, advance } = setup();
    await m.init();
    await m.openClick();
    expect(m.getState().isOpen).toBe(true);
    expect(m.getLog()).toContain('Port PORT1 opened: 9600 baud, 8 data bits, parity None, stop bits One.');

    await advance(50);
    expect(hex(transport.written[0])).toBe('11 04 10 00 00 37 B7 8C');
    expect(m.getLog()).toContain('Tx: 11 04 10 00 00 37 B7 8C');

    const regs = new Array(0x37).fill(0);
    for (let i = 0; i < 16; i++) regs[i] = 3300 + i;
    regs[16] = 0b0111_1111_1111_1111; // cell 16 not connected
    regs[17] = 0b0001; // cell 1 over-voltage
    regs[18] = 0b0010; // cell 2 under-voltage
    regs[19] = 0b0100; // cell 3 balancing
    const reply = readReply(0x11, regs);
    transport.onData!(reply.slice(0, 10));
    transport.onData!(reply.slice(10));

    const s = m.getState();
    expect(s.cells[0]).toEqual({ text: '3300', color: Colors.Tomato });
    expect(s.cells[1]).toEqual({ text: '3301', color: Colors.LightSkyBlue });
    expect(s.cells[2]).toEqual({ text: '3302', color: Colors.WhiteSmoke });
    expect(s.cells[15]).toEqual({ text: 'N/A', color: Colors.LightGoldenrodYellow });
    expect(s.lamps[2]).toBe(Colors.LimeGreen);
    expect(s.lamps[0]).toBe(Colors.Gainsboro);
    const log = m.getLog();
    expect(log).toContain('[CRC OK]');
    expect(log).toContain('    Slave 17, FC 0x04: R4096=3300 R4097=3301');
    expect(log).toContain('Pack detected on slave 17.');

    // Next request goes out after the 100 ms gap, to slave 0x12.
    await advance(100);
    expect(hex(transport.written[1]).startsWith('12 04 10 00 00 10')).toBe(true);
  });

  it('times out, discards junk and loses the pack', async () => {
    const { m, transport, advance } = setup();
    await m.init();
    await m.openClick();
    await advance(50);
    await advance(500);
    expect(m.getLog()).toContain('Timeout: no response from slave 17.');

    await advance(100); // sends to slave 18
    transport.onData!(Uint8Array.from([0x3f, 0x12]));
    await advance(100);
    expect(m.getLog()).toContain('Rx: 3F 12 [DISCARDED: unsupported function 0x12]');
    expect(m.getLog()).toContain('Invalid response from slave 18.');
  });

  it('reports pack lost after two silent cycles', async () => {
    const { m, transport, advance } = setup();
    await m.init();
    await m.openClick();
    await advance(50);
    const regs = new Array(0x37).fill(0);
    regs[16] = 0xffff;
    transport.onData!(readReply(0x11, regs));
    expect(m.getState().cells[0].text).toBe('0');
    await advance(PACK_LOST_TIMEOUT_MS + 100);
    expect(m.getLog()).toContain('Pack lost: no valid data from slave 17 for 12 s.');
    expect(m.getState().cells[0].text).toBe('N/A');
  });

  it('logs exception responses', async () => {
    const { m, transport, advance } = setup();
    await m.init();
    await m.openClick();
    await advance(50);
    transport.onData!(withCrc([0x11, 0x84, 0x02]));
    expect(m.getLog()).toContain('    Slave 17: exception for FC 0x04, code 0x02 (illegal data address)');
  });

  it('closes the port when a write fails', async () => {
    const { m, transport, advance } = setup();
    await m.init();
    await m.openClick();
    transport.failWrites = true;
    await advance(50);
    await flush();
    expect(m.getLog()).toContain('Tx failed: The device is not connected. Closing port.');
    expect(m.getState().isOpen).toBe(false);
  });

  it('Close stops polling and logs', async () => {
    const { m } = setup();
    await m.init();
    await m.openClick();
    m.closeClick();
    expect(m.getState().isOpen).toBe(false);
    expect(m.getLog().trimEnd().endsWith('Port closed.')).toBe(true);
    expect(m.getLog()).toMatch(/^\[16:05:20\.036\] /);
  });
});
