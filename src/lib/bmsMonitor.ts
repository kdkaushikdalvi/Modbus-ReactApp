// BMS monitor: a port of the logic in Form1.cs (Modbus RTU master, frame
// handling, cell display, terminal log). UI-independent; React subscribes to it.

import {
  RxBuffer,
  buildReadRequest,
  exceptionName,
  hex,
  hexN,
} from './modbus';
import type {
  ParityName,
  PortHandle,
  PortProvider,
  SerialSettings,
  SerialTransport,
  StopBitsName,
} from './serial';

// ------------------------------------------------------------------
// BMS register map (slave 0x11, read with READ_FUNCTION below).
// ASSUMPTION: verify these addresses against the BMS firmware.
// Status words use bit n for cell n+1 (bit 0 = cell 1 ... bit 15 = cell 16).
// ------------------------------------------------------------------
export const BMS_SLAVE_ID = 0x11;
export const READ_FUNCTION = 0x04; // Read Input Registers (0x03 = Read Holding Registers)
export const BMS_REG_BASE = 0x1000; // first register of the BMS block
export const CELL_COUNT_MAX = 16;
const REG_CELL_VOLTAGE_BASE = BMS_REG_BASE + 0; // 16 registers, cell voltage in mV
const REG_CELL_CONNECTED = BMS_REG_BASE + 16; // bitmask: cell connected
const REG_CELL_HI_FAULT = BMS_REG_BASE + 17; // bitmask: over-voltage fault
const REG_CELL_LO_FAULT = BMS_REG_BASE + 18; // bitmask: under-voltage fault
const REG_CELL_BALANCING = BMS_REG_BASE + 19; // bitmask: balancing enabled

// Requests sent in turn, one transaction at a time.
export const POLL_SEQUENCE: ReadonlyArray<readonly [slaveId: number, start: number, count: number]> = [
  [0x11, 0x1000, 0x0037],
  [0x12, 0x1000, 0x0010],
  [0x13, 0x1000, 0x0002],
  [0x14, 0x1000, 0x0002],
  [0x15, 0x1000, 0x0002],
  [0x16, 0x1000, 0x0002],
  [0x17, 0x1000, 0x0002],
  [0x18, 0x1000, 0x0002],
  [0x19, 0x1000, 0x0002],
  [0x1a, 0x1000, 0x0002],
];

export const RESPONSE_TIMEOUT_MS = 500; // wait this long for a reply
export const POLL_GAP_MS = 100; // pause between transactions
export const RX_SILENCE_MS = 100; // a silence this long ends an unparsed reply
export const MAX_LOG_CHARS = 200_000; // terminal is trimmed past this size
export const TIMER_INTERVAL_MS = 50; // timer1.Interval

// Pack is "lost" when the BMS hasn't answered for two full poll cycles.
export const PACK_LOST_TIMEOUT_MS = 2 * POLL_SEQUENCE.length * (RESPONSE_TIMEOUT_MS + POLL_GAP_MS);

// System.Drawing.Color values used by the original.
export const Colors = {
  LightGoldenrodYellow: '#FAFAD2',
  Gainsboro: '#DCDCDC',
  Tomato: '#FF6347',
  LightSkyBlue: '#87CEFA',
  WhiteSmoke: '#F5F5F5',
  LimeGreen: '#32CD32',
} as const;

export const BAUD_RATES = ['4800', '9600', '19200', '38400', '57600', '115200', '230400', '460800', '921600'];
export const DATA_BITS = ['8'];
export const STOP_BITS: StopBitsName[] = ['One', 'Two'];
export const PARITIES: ParityName[] = ['None', 'Even', 'Odd'];

export interface CellView {
  text: string;
  color: string;
}

export interface DialogInfo {
  title: string;
  text: string;
  icon: 'warning' | 'error';
}

export interface MonitorState {
  ports: string[];
  port: string | null;
  baud: string;
  dataBits: string;
  stopBits: StopBitsName;
  parity: ParityName;
  isOpen: boolean;
  cells: CellView[];
  lamps: string[];
  dialog: DialogInfo | null;
}

interface PendingRequest {
  slaveId: number;
  start: number;
  count: number;
  sentAt: number;
}

export interface MonitorOptions {
  provider: PortProvider;
  now?: () => number; // monotonic ms (Environment.TickCount64)
  clock?: () => Date; // wall clock for log timestamps (DateTime.Now)
  setInterval?: (fn: () => void, ms: number) => unknown;
  clearInterval?: (handle: unknown) => void;
}

const noPackCells = (): CellView[] =>
  Array.from({ length: CELL_COUNT_MAX }, () => ({ text: 'N/A', color: Colors.LightGoldenrodYellow }));
const noPackLamps = (): string[] => Array.from({ length: CELL_COUNT_MAX }, () => Colors.Gainsboro);

export class BmsMonitor {
  private state: MonitorState = {
    ports: [],
    port: null,
    baud: '9600',
    dataBits: '8',
    stopBits: 'One',
    parity: 'None', // 0x3F bytes in replies at Even parity point to a no-parity (8N1) device
    isOpen: false,
    cells: noPackCells(),
    lamps: noPackLamps(),
    dialog: null,
  };
  private stateListeners = new Set<() => void>();

  private logText = '';
  private logListeners = new Set<(text: string) => void>();

  private readonly provider: PortProvider;
  private readonly now: () => number;
  private readonly clock: () => Date;
  private readonly setIntervalFn: (fn: () => void, ms: number) => unknown;
  private readonly clearIntervalFn: (handle: unknown) => void;

  private handles = new Map<string, PortHandle>();
  private transport: SerialTransport | null = null;
  private transportClosing: Promise<void> | null = null;
  private opening = false;
  private timer: unknown = null;

  private readonly rx = new RxBuffer();
  private lastRxAt = 0;

  // Modbus master state.
  private pending: PendingRequest | null = null;
  private pollIndex = 0;
  private nextPollAt = 0;
  private lastBmsResponseAt = 0;
  private packDetected = false;

  constructor(opts: MonitorOptions) {
    this.provider = opts.provider;
    this.now = opts.now ?? (() => performance.now());
    this.clock = opts.clock ?? (() => new Date());
    this.setIntervalFn = opts.setInterval ?? ((fn, ms) => setInterval(fn, ms));
    this.clearIntervalFn = opts.clearInterval ?? ((h) => clearInterval(h as ReturnType<typeof setInterval>));
  }

  // ------------------------------------------------------------------
  // Store plumbing (for useSyncExternalStore)
  // ------------------------------------------------------------------

  getState = (): MonitorState => this.state;

  subscribe = (fn: () => void): (() => void) => {
    this.stateListeners.add(fn);
    return () => this.stateListeners.delete(fn);
  };

  getLog = (): string => this.logText;

  subscribeLog = (fn: (text: string) => void): (() => void) => {
    this.logListeners.add(fn);
    return () => this.logListeners.delete(fn);
  };

  private set(patch: Partial<MonitorState>): void {
    this.state = { ...this.state, ...patch };
    this.stateListeners.forEach((fn) => fn());
  }

  /** Startup: same as the Form1 constructor's RefreshPorts(). */
  async init(): Promise<void> {
    await this.loadPorts();
  }

  // ------------------------------------------------------------------
  // Port configuration
  // ------------------------------------------------------------------

  selectPort = (port: string) => this.set({ port });
  selectBaud = (baud: string) => this.set({ baud });
  selectDataBits = (dataBits: string) => this.set({ dataBits });
  selectStopBits = (stopBits: StopBitsName) => this.set({ stopBits });
  selectParity = (parity: ParityName) => this.set({ parity });

  dismissDialog = () => this.set({ dialog: null });

  /** Refresh button: lets the user grant another port, then re-lists the ports. */
  refreshClick = async (): Promise<void> => {
    if (!this.provider.supported) {
      this.set({
        dialog: {
          title: 'Refresh',
          text: 'This browser cannot access serial ports.\nUse Google Chrome or Microsoft Edge (Web Serial API).',
          icon: 'warning',
        },
      });
      return;
    }
    try {
      await this.provider.requestPort();
    } catch {
      /* picker blocked: just list what we have */
    }
    await this.loadPorts();
  };

  private async loadPorts(): Promise<void> {
    const current = this.state.port;
    const list = await this.provider.getPorts();
    this.handles = new Map(list.map((h) => [h.name, h]));
    const ports = [...new Set(list.map((h) => h.name))];

    let port: string | null = null;
    if (current !== null && ports.includes(current)) port = current;
    else if (ports.length > 0) port = ports[0];
    this.set({ ports, port });
  }

  openClick = async (): Promise<void> => {
    if (this.state.isOpen || this.opening) return;

    const portName = this.state.port;
    const handle = portName !== null ? this.handles.get(portName) : undefined;
    if (portName === null || !handle) {
      this.set({
        dialog: {
          title: 'Open port',
          text: 'Select a COM port first (press Refresh if the list is empty).',
          icon: 'warning',
        },
      });
      return;
    }

    const settings: SerialSettings = {
      baudRate: parseInt(this.state.baud, 10),
      dataBits: parseInt(this.state.dataBits, 10),
      stopBits: this.state.stopBits,
      parity: this.state.parity,
    };

    this.opening = true;
    const transport = handle.createTransport();
    try {
      if (this.transportClosing) await this.transportClosing;
      transport.onData = (chunk) => this.onData(transport, chunk);
      await transport.open(settings);
    } catch (e) {
      this.set({
        dialog: { title: 'Open port', text: `Could not open ${portName}:\n${errorMessage(e)}`, icon: 'error' },
      });
      return;
    } finally {
      this.opening = false;
    }

    this.transport = transport;
    this.rx.clear();
    this.pending = null;
    this.pollIndex = 0;
    this.nextPollAt = 0;
    this.packDetected = false;

    this.timer = this.setIntervalFn(() => this.tick(), TIMER_INTERVAL_MS);
    this.set({ isOpen: true });
    this.log(
      `Port ${portName} opened: ${settings.baudRate} baud, ${settings.dataBits} data bits, ` +
        `parity ${settings.parity}, stop bits ${settings.stopBits}.`,
    );
  };

  closeClick = (): void => {
    this.closePort();
    this.log('Port closed.');
  };

  private closePort(): void {
    if (this.timer !== null) {
      this.clearIntervalFn(this.timer);
      this.timer = null;
    }
    this.pending = null;
    this.packDetected = false;

    const t = this.transport;
    this.transport = null;
    if (t) {
      t.onData = null;
      this.transportClosing = t
        .close()
        .catch(() => {
          /* device already gone */
        })
        .finally(() => {
          this.transportClosing = null;
        });
    }

    this.rx.clear();
    this.set({ isOpen: false, cells: noPackCells(), lamps: noPackLamps() });
  }

  /** Window closing (OnFormClosing). */
  dispose(): void {
    if (this.transport) this.closePort();
  }

  // ------------------------------------------------------------------
  // Polling (Modbus master): one request at a time, with timeout
  // ------------------------------------------------------------------

  /** timer1.Tick. Public so tests can drive it. */
  tick(): void {
    if (!this.transport) return;
    const now = this.now();

    if (this.packDetected && now - this.lastBmsResponseAt > PACK_LOST_TIMEOUT_MS) {
      this.packDetected = false;
      this.showNoPack();
      this.log(
        `Pack lost: no valid data from slave ${BMS_SLAVE_ID} for ${Math.trunc(PACK_LOST_TIMEOUT_MS / 1000)} s.`,
      );
    }

    // Bytes that never formed a valid frame: once the line goes quiet,
    // log them as one reply instead of fragment by fragment.
    if (this.rx.count > 0 && now - this.lastRxAt >= RX_SILENCE_MS) {
      const reason = this.rx.badReason ?? 'incomplete frame';
      const junk = this.rx.drain();
      this.log(`Rx: ${hex(junk)} [DISCARDED: ${reason}]`);
      if (this.pending) {
        this.log(`Invalid response from slave ${this.pending.slaveId}.`);
        this.pending = null;
        this.nextPollAt = now + POLL_GAP_MS;
      }
    }

    if (this.pending) {
      if (now - this.pending.sentAt < RESPONSE_TIMEOUT_MS) return;
      this.log(`Timeout: no response from slave ${this.pending.slaveId}.`);
      this.pending = null;
      this.nextPollAt = now + POLL_GAP_MS;
    }

    if (now < this.nextPollAt) return;

    const [slaveId, start, count] = POLL_SEQUENCE[this.pollIndex];
    this.pollIndex = (this.pollIndex + 1) % POLL_SEQUENCE.length;
    void this.sendReadRequest(slaveId, start, count);
  }

  private async sendReadRequest(slaveId: number, startAddr: number, numRegs: number): Promise<void> {
    const transport = this.transport;
    if (!transport) return;

    const frame = buildReadRequest(slaveId, READ_FUNCTION, startAddr, numRegs);
    this.rx.clear(); // drop leftovers from the previous transaction

    // Marked pending before the (asynchronous) write so the timer can't send another request meanwhile.
    const request: PendingRequest = { slaveId, start: startAddr, count: numRegs, sentAt: this.now() };
    this.pending = request;
    try {
      await transport.write(frame);
    } catch (e) {
      if (this.transport !== transport) return; // closed meanwhile
      if (this.pending === request) this.pending = null;
      this.log(`Tx failed: ${errorMessage(e)}. Closing port.`);
      this.closePort();
      return;
    }
    if (this.transport !== transport) return;
    this.log(`Tx: ${hex(frame)}`);
  }

  // ------------------------------------------------------------------
  // Receiving: frames are cut by their expected length, not by timing
  // ------------------------------------------------------------------

  private onData(source: SerialTransport, chunk: Uint8Array): void {
    if (source !== this.transport) return;
    this.lastRxAt = this.now();
    const frames = this.rx.push(chunk);
    for (const frame of frames) this.handleFrame(frame);
  }

  // ------------------------------------------------------------------
  // Frame handling
  // ------------------------------------------------------------------

  private handleFrame(frame: Uint8Array): void {
    this.log(`Rx: ${hex(frame)} [CRC OK]`);

    const slaveId = frame[0];
    const fc = frame[1];
    const request =
      this.pending !== null && this.pending.slaveId === slaveId && (fc & 0x7f) === READ_FUNCTION
        ? this.pending
        : null;

    if (fc & 0x80) {
      this.log(
        `    Slave ${slaveId}: exception for FC 0x${hexN(fc & 0x7f, 2)}, code 0x${hexN(frame[2], 2)} ` +
          `(${exceptionName(frame[2])})`,
      );
    } else if (fc === 0x03 || fc === 0x04) {
      const regs: number[] = [];
      for (let i = 0; i < Math.trunc(frame[2] / 2); i++) regs.push((frame[3 + 2 * i] << 8) | frame[4 + 2 * i]);

      const baseAddr = request?.start ?? 0;
      this.log(`    Slave ${slaveId}, FC 0x${hexN(fc, 2)}: ` + regs.map((r, i) => `R${baseAddr + i}=${r}`).join(' '));

      if (request && regs.length !== request.count)
        this.log(`    Warning: asked for ${request.count} registers, got ${regs.length}.`);

      if (request && slaveId === BMS_SLAVE_ID) this.applyBmsRegisters(request.start, regs);
    } else if (fc === 0x06) {
      this.log(
        `    Slave ${slaveId}: wrote register 0x${hexN((frame[2] << 8) | frame[3], 4)} ` +
          `= ${(frame[4] << 8) | frame[5]}`,
      );
    } else if (fc === 0x10) {
      this.log(
        `    Slave ${slaveId}: wrote ${(frame[4] << 8) | frame[5]} registers ` +
          `from 0x${hexN((frame[2] << 8) | frame[3], 4)}`,
      );
    }

    if (request) {
      this.pending = null;
      this.nextPollAt = this.now() + POLL_GAP_MS;
    }
  }

  private applyBmsRegisters(start: number, regs: number[]): void {
    const reg = (addr: number): number | null =>
      addr >= start && addr - start < regs.length ? regs[addr - start] : null;

    const connected = reg(REG_CELL_CONNECTED);
    const hiFault = reg(REG_CELL_HI_FAULT);
    const loFault = reg(REG_CELL_LO_FAULT);
    const balancing = reg(REG_CELL_BALANCING);
    if (
      connected === null ||
      hiFault === null ||
      loFault === null ||
      balancing === null ||
      reg(REG_CELL_VOLTAGE_BASE + CELL_COUNT_MAX - 1) === null
    ) {
      this.log('    Warning: BMS response does not cover the cell registers; display not updated.');
      return;
    }

    if (!this.packDetected) this.log(`Pack detected on slave ${BMS_SLAVE_ID}.`);
    this.packDetected = true;
    this.lastBmsResponseAt = this.now();

    const cells: CellView[] = [];
    const lamps: string[] = [];
    for (let i = 0; i < CELL_COUNT_MAX; i++) {
      const bit = 1 << i;
      if ((connected & bit) === 0) {
        cells.push({ text: 'N/A', color: Colors.LightGoldenrodYellow });
        lamps.push(Colors.Gainsboro);
        continue;
      }
      cells.push({
        text: String(reg(REG_CELL_VOLTAGE_BASE + i)),
        color: hiFault & bit ? Colors.Tomato : loFault & bit ? Colors.LightSkyBlue : Colors.WhiteSmoke,
      });
      lamps.push(balancing & bit ? Colors.LimeGreen : Colors.Gainsboro);
    }
    this.set({ cells, lamps });
  }

  private showNoPack(): void {
    this.set({ cells: noPackCells(), lamps: noPackLamps() });
  }

  // ------------------------------------------------------------------
  // Helpers
  // ------------------------------------------------------------------

  log(text: string): void {
    if (this.logText.length > MAX_LOG_CHARS) {
      const all = this.logText;
      const cut = all.indexOf('\n', Math.trunc(all.length / 2));
      this.logText = cut >= 0 ? all.slice(cut + 1) : '';
    }
    this.logText += `[${timestamp(this.clock())}] ${text}\n`;
    const t = this.logText;
    this.logListeners.forEach((fn) => fn(t));
  }
}

function timestamp(d: Date): string {
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`;
}

function errorMessage(e: unknown): string {
  if (e instanceof Error) return e.message;
  return String(e);
}
