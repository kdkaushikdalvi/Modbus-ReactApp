// Serial port access. The browser equivalent of System.IO.Ports.SerialPort is the
// Web Serial API (Chrome / Edge). Browsers don't expose COM port names, so each
// port the user has granted gets a stable name for this session.

export type StopBitsName = 'One' | 'Two';
export type ParityName = 'None' | 'Even' | 'Odd';

export interface SerialSettings {
  baudRate: number;
  dataBits: number;
  stopBits: StopBitsName;
  parity: ParityName;
}

/** An open-able serial link. */
export interface SerialTransport {
  open(settings: SerialSettings): Promise<void>;
  close(): Promise<void>;
  /** Rejects on failure or after the write timeout. */
  write(data: Uint8Array): Promise<void>;
  /** Called with every chunk of received bytes while open. */
  onData: ((chunk: Uint8Array) => void) | null;
}

export interface PortHandle {
  name: string;
  createTransport(): SerialTransport;
}

export interface PortProvider {
  readonly supported: boolean;
  /** Ports already granted to this page. */
  getPorts(): Promise<PortHandle[]>;
  /** Shows the browser's port picker so the user can grant another port. */
  requestPort(): Promise<void>;
}

const WRITE_TIMEOUT_MS = 500; // serialPort.WriteTimeout

class WebSerialTransport implements SerialTransport {
  onData: ((chunk: Uint8Array) => void) | null = null;
  private reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  private readLoop: Promise<void> | null = null;
  private closing = false;

  constructor(private readonly port: SerialPort) {}

  async open(s: SerialSettings): Promise<void> {
    await this.port.open({
      baudRate: s.baudRate,
      dataBits: s.dataBits as 7 | 8,
      stopBits: s.stopBits === 'Two' ? 2 : 1,
      parity: s.parity.toLowerCase() as ParityType,
      bufferSize: 4096,
    });
    this.closing = false;
    this.readLoop = this.runReadLoop();
  }

  private async runReadLoop(): Promise<void> {
    while (!this.closing && this.port.readable) {
      const reader = this.port.readable.getReader();
      this.reader = reader;
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          if (value && value.length > 0) this.onData?.(value);
        }
      } catch {
        // Port closed or device gone while reading: same as the C# DataReceived handler, just stop.
        // A non-fatal error (framing, parity, overrun) leaves port.readable set and the loop resumes.
      } finally {
        reader.releaseLock();
        this.reader = null;
      }
    }
  }

  async write(data: Uint8Array): Promise<void> {
    if (!this.port.writable) throw new Error('The port is closed.');
    const writer = this.port.writable.getWriter();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        writer.write(data),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('The write timed out.')), WRITE_TIMEOUT_MS);
        }),
      ]);
    } finally {
      clearTimeout(timer);
      writer.releaseLock();
    }
  }

  async close(): Promise<void> {
    this.closing = true;
    try {
      await this.reader?.cancel();
    } catch {
      /* already gone */
    }
    await this.readLoop;
    this.readLoop = null;
    await this.port.close();
  }
}

/** Port provider backed by navigator.serial. */
export class WebSerialProvider implements PortProvider {
  private names = new WeakMap<SerialPort, string>();
  private counter = 0;

  get supported(): boolean {
    return typeof navigator !== 'undefined' && 'serial' in navigator;
  }

  private nameOf(port: SerialPort): string {
    let name = this.names.get(port);
    if (!name) {
      const info = port.getInfo();
      const id =
        info.usbVendorId !== undefined
          ? ` (USB ${hex4(info.usbVendorId)}:${hex4(info.usbProductId ?? 0)})`
          : '';
      name = `PORT${++this.counter}${id}`;
      this.names.set(port, name);
    }
    return name;
  }

  async getPorts(): Promise<PortHandle[]> {
    if (!this.supported) return [];
    const ports = await navigator.serial.getPorts();
    return ports.map((port) => ({
      name: this.nameOf(port),
      createTransport: () => new WebSerialTransport(port),
    }));
  }

  async requestPort(): Promise<void> {
    if (!this.supported) return;
    try {
      await navigator.serial.requestPort();
    } catch (e) {
      // NotFoundError: the user closed the picker without choosing. Not an error.
      if (!(e instanceof DOMException && e.name === 'NotFoundError')) throw e;
    }
  }
}

function hex4(n: number): string {
  return n.toString(16).toUpperCase().padStart(4, '0');
}
