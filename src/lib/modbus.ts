// Modbus RTU protocol helpers: a port of the helper and receive code in Form1.cs.

/** CRC-16/Modbus (poly 0xA001 reflected, init 0xFFFF). */
export function computeCRC16(data: ArrayLike<number>, length: number): number {
  let crc = 0xffff;
  for (let i = 0; i < length; i++) {
    crc ^= data[i];
    for (let j = 0; j < 8; j++) crc = crc & 1 ? (crc >>> 1) ^ 0xa001 : crc >>> 1;
  }
  return crc & 0xffff;
}

export function checkModbusCRC(frame: Uint8Array): boolean {
  if (frame.length < 4) return false;
  const calc = computeCRC16(frame, frame.length - 2);
  const recv = frame[frame.length - 2] | (frame[frame.length - 1] << 8);
  return calc === recv;
}

/** Builds an 8-byte read request (function 0x03 or 0x04). */
export function buildReadRequest(
  slaveId: number,
  fn: number,
  startAddr: number,
  numRegs: number,
): Uint8Array {
  const frame = new Uint8Array(8);
  frame[0] = slaveId;
  frame[1] = fn;
  frame[2] = (startAddr >> 8) & 0xff;
  frame[3] = startAddr & 0xff;
  frame[4] = (numRegs >> 8) & 0xff;
  frame[5] = numRegs & 0xff;
  const crc = computeCRC16(frame, 6);
  frame[6] = crc & 0xff; // CRC Lo
  frame[7] = crc >> 8; // CRC Hi
  return frame;
}

/** Bytes as upper-case hex pairs separated by spaces, like BitConverter.ToString(...).Replace("-", " "). */
export function hex(bytes: ArrayLike<number>): string {
  return Array.from(bytes, (b) => b.toString(16).toUpperCase().padStart(2, '0')).join(' ');
}

/** Upper-case hex with a fixed number of digits, like C#'s ":X2" / ":X4". */
export function hexN(value: number, digits: number): string {
  return value.toString(16).toUpperCase().padStart(digits, '0');
}

export function exceptionName(code: number): string {
  switch (code) {
    case 0x01: return 'illegal function';
    case 0x02: return 'illegal data address';
    case 0x03: return 'illegal data value';
    case 0x04: return 'slave device failure';
    case 0x05: return 'acknowledge';
    case 0x06: return 'slave device busy';
    case 0x08: return 'memory parity error';
    case 0x0a: return 'gateway path unavailable';
    case 0x0b: return 'gateway target failed to respond';
    default: return 'unknown';
  }
}

/**
 * Receive buffer. Frames are cut by their expected length, not by timing.
 * Complete, CRC-valid frames are cut off the front; anything else stays
 * buffered (and is flagged) until the poll timer sees the line go quiet.
 */
export class RxBuffer {
  private bytes: number[] = [];
  /** Set once the buffered bytes can't be a valid frame. */
  badReason: string | null = null;

  get count(): number {
    return this.bytes.length;
  }

  clear(): void {
    this.bytes = [];
    this.badReason = null;
  }

  /** Takes everything still buffered (used for logging discarded data). */
  drain(): Uint8Array {
    const all = Uint8Array.from(this.bytes);
    this.bytes = [];
    this.badReason = null;
    return all;
  }

  /** Appends a chunk and returns the complete frames now available. */
  push(chunk: ArrayLike<number>): Uint8Array[] {
    for (let i = 0; i < chunk.length; i++) this.bytes.push(chunk[i]);
    return this.extractFrames();
  }

  private extractFrames(): Uint8Array[] {
    const frames: Uint8Array[] = [];
    const buf = this.bytes;
    while (this.badReason === null && buf.length >= 2) {
      const fc = buf[1];
      let length: number;
      if (fc & 0x80) length = 5; // exception response
      else if (fc === 0x03 || fc === 0x04) {
        if (buf.length < 3) break;
        length = 5 + buf[2]; // id, fc, count, data, crc
      } else if (fc === 0x06 || fc === 0x10) length = 8;
      else {
        this.badReason = `unsupported function 0x${hexN(fc, 2)}`;
        break;
      }

      if (buf.length < length) break; // wait for more bytes

      const frame = Uint8Array.from(buf.slice(0, length));
      if (!checkModbusCRC(frame)) {
        this.badReason = 'CRC FAIL';
        break;
      }
      buf.splice(0, length);
      frames.push(frame);
    }
    return frames;
  }
}
