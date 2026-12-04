# BMS Monitor (Modbus RTU)

A browser-based **Modbus RTU master** for a battery management system (BMS), built with **React 19, TypeScript, Vite and Tailwind CSS**. It talks to the BMS through a USB-to-RS485 (or other serial) adapter using the **Web Serial API**, shows the voltage and status of 16 cells, and logs all serial traffic in a terminal view.

---

## Contents

1. [Features](#1-features)
2. [Tech stack](#2-tech-stack)
3. [Getting started](#3-getting-started)
4. [Using the app](#4-using-the-app)
5. [Project structure](#5-project-structure)
6. [Architecture](#6-architecture)
7. [Components](#7-components)
8. [Core library](#8-core-library)
9. [Modbus RTU protocol](#9-modbus-rtu-protocol)
10. [Polling engine](#10-polling-engine)
11. [Cell display](#11-cell-display)
12. [Terminal log](#12-terminal-log)
13. [Configuration constants](#13-configuration-constants)
14. [Testing](#14-testing)
15. [Browser support and limitations](#15-browser-support-and-limitations)
16. [Troubleshooting](#16-troubleshooting)

---

## 1. Features

- Opens a serial port with user-chosen baud rate, data bits, stop bits and parity.
- Polls ten slave addresses (0x11 to 0x1A) in turn with *Read Input Registers* (function 0x04), one transaction at a time, with a 500 ms response timeout.
- Checks the CRC-16 of every reply and splits the incoming byte stream into frames by expected length.
- Decodes slave 0x11's reply into the voltage, over/under-voltage fault and balancing state of 16 cells, shown with colour coding.
- Detects when the battery pack first answers and when it goes silent for 12 s.
- Logs every transmitted and received frame, decoded register values, timeouts and errors with millisecond timestamps.
- Classic Windows desktop look (Segoe UI and Consolas fonts, system grey, sunken text boxes) built entirely with Tailwind CSS.

---

## 2. Tech stack

| Package | Version | Role |
|---|---|---|
| `react`, `react-dom` | 19 | UI library |
| `typescript` | 5.9 | Static typing; `tsc -b` runs as part of the build |
| `vite` | 8 | Dev server and production bundler |
| `@vitejs/plugin-react` | 6 | React support for Vite (JSX, Fast Refresh) |
| `tailwindcss`, `@tailwindcss/vite` | 4 | Utility-first styling, wired in as a Vite plugin |
| `@types/w3c-web-serial` | 1 | Type definitions for the Web Serial API |
| `@types/react`, `@types/react-dom`, `@types/node` | — | Type definitions |
| `vitest` | 5 | Unit and integration tests |

Only `react` and `react-dom` are runtime dependencies. Everything else is a dev dependency.

### Vite configuration

```ts
// vite.config.ts
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
});
```

### Tailwind theme

`src/index.css` imports Tailwind and defines the theme tokens used across the components:

```css
@import "tailwindcss";

@theme {
  --font-ui: "Segoe UI", "Segoe UI Variable", system-ui, -apple-system, sans-serif;
  --font-mono: Consolas, "Cascadia Mono", "Courier New", monospace;
  --color-control: #f0f0f0;     /* window background */
  --color-win-border: #dcdcdc;
  --color-win-gray: #a0a0a0;
  --color-win-accent: #0078d4;
}
```

These become utilities such as `font-ui`, `font-mono`, `bg-control` and `border-win-border`.

---

## 3. Getting started

### Requirements

- **Node.js 20+** and npm
- **Google Chrome or Microsoft Edge** on desktop (Web Serial is not available in Firefox or Safari)
- A secure context: `http://localhost` during development, or HTTPS in production
- A USB-to-RS485 (or serial) adapter connected to the BMS

### Install and run

```bash
git clone https://github.com/kdkaushikdalvi/Modbus-ReactApp.git
cd Modbus-ReactApp
npm install
npm run dev        # http://localhost:5173
```

### Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Starts the Vite dev server with hot module replacement |
| `npm run build` | Type-checks with `tsc -b`, then builds to `dist/` |
| `npm run preview` | Serves the production build locally |
| `npm test` | Runs the Vitest suite once |

### Deploying

`npm run build` produces a static site in `dist/`. Host it on any static server **over HTTPS**, or Web Serial will be unavailable.

---

## 4. Using the app

1. Press **Refresh**. The browser shows its serial-port picker: choose the adapter. Ports you have already allowed are listed automatically on later visits.
2. Choose the serial settings. Defaults: **9600** baud, **8** data bits, **One** stop bit, **None** parity (8N1).
3. Press **Open**. Polling starts immediately.
4. The **ONLINE DATA** tab shows the 16 cells. The **TERMINAL** tab shows the traffic.
5. Press **Close** to stop polling and release the port.

### Controls

| Control | Options | Default |
|---|---|---|
| COM Port | Ports allowed in the browser, named `PORT1 (USB vid:pid)` etc. | First port |
| Baud Rate | 4800, 9600, 19200, 38400, 57600, 115200, 230400, 460800, 921600 | 9600 |
| Data Bits | 8 | 8 |
| Stop Bits | One, Two | One |
| Parity Bits | None, Even, Odd | None |

| Control | Port closed | Port open |
|---|---|---|
| Refresh, Open, all drop-downs | enabled | disabled |
| Close | disabled | enabled |

Settings are locked while the port is open and take effect on the next **Open**.

### Dialogs

| Situation | Title | Message |
|---|---|---|
| Open with no port selected | `Open port` | `Select a COM port first (press Refresh if the list is empty).` (warning) |
| Port fails to open | `Open port` | `Could not open {port}:` followed by the error message (error) |

While a dialog is shown, the rest of the page is made `inert`.

---

## 5. Project structure

```
Modbus-ReactApp/
├── index.html               # Vite entry HTML (title: BMS Monitor (Modbus RTU))
├── vite.config.ts           # React + Tailwind Vite plugins
├── tsconfig.json            # TypeScript project references
├── tsconfig.app.json        # Compiler options for src/
├── tsconfig.node.json       # Compiler options for vite.config.ts
├── package.json
├── public/
└── src/
    ├── main.tsx             # React root
    ├── App.tsx              # Window shell: tabs, dialog, monitor wiring
    ├── index.css            # Tailwind import and theme tokens
    ├── lib/
    │   ├── modbus.ts        # CRC-16, request builder, RxBuffer frame splitter, hex helpers
    │   ├── serial.ts        # Web Serial transport and port provider
    │   ├── bmsMonitor.ts    # BmsMonitor: polling engine, frame handling, cell state, log
    │   └── bmsMonitor.test.ts  # Vitest suite with a simulated slave
    └── components/
        ├── WinControls.tsx  # WinLabel, WinGroupBox, WinButton, WinComboBox, WinTextBox
        ├── TabControl.tsx   # Tab strip and pages
        ├── OnlineDataTab.tsx  # Port Configuration + Online Parameters
        ├── TerminalTab.tsx  # Traffic log
        └── MessageBox.tsx   # Warning/error dialog
```

---

## 6. Architecture

The app separates **logic** (plain TypeScript in `src/lib/`) from **presentation** (React components in `src/components/`).

```
┌───────────────────────────────────────────────────────────────┐
│ React UI                                                      │
│  App ─ TabControl ─ OnlineDataTab (port settings, 16 cells)   │
│                   └ TerminalTab   (log)                       │
│      └ MessageBox                                             │
└──────────────┬──────────────────────────────▲─────────────────┘
               │ method calls                 │ useSyncExternalStore
               │ (open, close, refresh, …)    │ + log subscription
┌──────────────▼──────────────────────────────┴─────────────────┐
│ BmsMonitor (bmsMonitor.ts)                                    │
│  state store · 50 ms tick · request/response matching ·      │
│  cell decoding · pack detection · log buffer                  │
├───────────────────────────────────────────────────────────────┤
│ modbus.ts        CRC-16, buildReadRequest, RxBuffer           │
├───────────────────────────────────────────────────────────────┤
│ serial.ts        PortProvider / SerialTransport (Web Serial)  │
└───────────────────────────────────────────────────────────────┘
```

### State management

`BmsMonitor` is a framework-independent store. A single instance is created at module level in `App.tsx` and read with React's `useSyncExternalStore`:

```tsx
const monitor = new BmsMonitor({ provider: new WebSerialProvider() });

export default function App() {
  const state = useSyncExternalStore(monitor.subscribe, monitor.getState);
  // ...
  useEffect(() => {
    void monitor.init();                       // list allowed ports
    const onUnload = () => monitor.dispose();  // close the port on page exit
    window.addEventListener('pagehide', onUnload);
    return () => window.removeEventListener('pagehide', onUnload);
  }, []);
}
```

`MonitorState` holds everything the UI renders:

```ts
interface MonitorState {
  ports: string[];
  port: string | null;
  baud: string;
  dataBits: string;
  stopBits: 'One' | 'Two';
  parity: 'None' | 'Even' | 'Odd';
  isOpen: boolean;
  cells: CellView[];        // { text, color } for each of 16 cells
  lamps: string[];          // balancing lamp colour for each cell
  dialog: DialogInfo | null;
}
```

The terminal log is kept **outside** `MonitorState` in its own subscription, so frequent log lines don't re-render the cell view.

### Dependency injection

`BmsMonitor` takes its port provider, clocks and timer functions as options, which lets the tests drive it with a fake serial port and fake time:

```ts
interface MonitorOptions {
  provider: PortProvider;
  now?: () => number;      // monotonic ms, default performance.now()
  clock?: () => Date;      // wall clock for log timestamps
  setInterval?: (fn: () => void, ms: number) => unknown;
  clearInterval?: (handle: unknown) => void;
}
```

### Event flow

1. The Web Serial read loop delivers byte chunks to `BmsMonitor.onData`.
2. Chunks are pushed into `RxBuffer`, which returns any complete, CRC-valid frames.
3. Each frame goes to `handleFrame`, which logs it, matches it to the pending request and, for slave 0x11, updates the cells.
4. A 50 ms interval runs `tick()`, which handles timeouts, discards junk and sends the next request.

---

## 7. Components

All components are function components written in TSX and styled with Tailwind utility classes. Layout uses absolute positioning with fixed pixel coordinates; the window has a minimum size of 1517 × 881 px.

| Component | File | Props | Purpose |
|---|---|---|---|
| `App` | `App.tsx` | — | Creates the monitor, holds the selected tab, renders the tabs and dialog |
| `TabControl` | `TabControl.tsx` | `selected`, `onSelect`, `pages: TabPageDef[]` | Tab strip with `ONLINE DATA` and `TERMINAL` pages |
| `OnlineDataTab` | `OnlineDataTab.tsx` | `state`, `monitor` | Port Configuration group and the 16-row Online Parameters group |
| `TerminalTab` | `TerminalTab.tsx` | `monitor`, `visible` | Subscribes to the log; monospace, no wrap, auto-scrolls to the newest line |
| `MessageBox` | `MessageBox.tsx` | `dialog`, `onClose` | Modal warning/error dialog |
| `WinLabel` | `WinControls.tsx` | `x`, `y`, `children` | Positioned text label |
| `WinGroupBox` | `WinControls.tsx` | `x`, `y`, `w`, `h`, `text`, `children` | Framed group with a caption |
| `WinButton` | `WinControls.tsx` | `x`, `y`, `w`, `h`, `disabled`, `onClick`, `children` | Push button |
| `WinComboBox<T>` | `WinControls.tsx` | `x`, `y`, `w`, `h`, `items`, `value`, `onChange`, `disabled`, `label` | Generic, type-safe drop-down list (`label` is its accessible name) |
| `WinTextBox` | `WinControls.tsx` | `x`, `y`, `w`, `h`, `value`, `color`, `label` | Read-only value box and balancing lamp |

### ONLINE DATA layout

- **Port Configuration** (left): five labelled drop-downs and the **Refresh**, **Open** and **Close** buttons.
- **Online Parameters** (right): 16 rows at a 50 px pitch. Each row has `Cell n voltage (mV)`, a 100 × 23 value box, a 17 × 23 balancing lamp, and `Cell n Bal status`.

### TERMINAL layout

A `SEND & RECEIVE DATA` caption above a read-only, Consolas, non-wrapping log area that fills the tab and scrolls to the bottom on every new line.

---

## 8. Core library

### `src/lib/modbus.ts`

| Export | Description |
|---|---|
| `computeCRC16(data, length)` | CRC-16/Modbus over the first `length` bytes |
| `checkModbusCRC(frame)` | `true` if the frame's last two bytes match its CRC |
| `buildReadRequest(slave, start, count)` | Builds an 8-byte function 0x04 request with CRC |
| `hex(bytes)` | Uppercase, space-separated hex dump, e.g. `11 04 10 00` |
| `hexN(value, digits)` | Zero-padded uppercase hex, e.g. `hexN(4096, 4)` → `1000` |
| `exceptionName(code)` | Human-readable Modbus exception name |
| `RxBuffer` | Byte buffer that splits frames by expected length: `push(chunk)` returns complete frames, `drain()` empties it, `clear()` resets it |

### `src/lib/serial.ts`

| Export | Description |
|---|---|
| `SerialSettings` | `{ baudRate, dataBits, stopBits, parity }` |
| `SerialTransport` | Interface: `open`, `close`, `write` (500 ms timeout), plus a data callback |
| `PortHandle` | A named port that can create a `SerialTransport` |
| `PortProvider` | Interface: `getPorts()` lists allowed ports, `requestPort()` opens the browser picker |
| `WebSerialProvider` | `PortProvider` built on `navigator.serial` |

### `src/lib/bmsMonitor.ts`

| Member | Description |
|---|---|
| `BmsMonitor` | The application controller and state store |
| `subscribe`, `getState` | Store API for `useSyncExternalStore` |
| `subscribeLog` | Separate subscription for the terminal text |
| `init()` | Lists already-allowed ports at start-up |
| `tick()` | One 50 ms polling step (see [Polling engine](#10-polling-engine)) |
| `log(text)` | Appends a timestamped line to the terminal |
| `dismissDialog` | Closes the current dialog |
| `dispose()` | Stops polling and closes the port |
| Constants | `BMS_SLAVE_ID`, `POLL_SEQUENCE`, `RESPONSE_TIMEOUT_MS`, … (see [section 13](#13-configuration-constants)) |
| `Colors` | Named colour values used for cells and lamps |
| `BAUD_RATES`, `DATA_BITS`, `STOP_BITS`, `PARITIES` | Drop-down options |

---

## 9. Modbus RTU protocol

### Request: Read Input Registers (0x04), 8 bytes

| Byte | Content |
|---:|---|
| 0 | Slave ID |
| 1 | Function code `0x04` |
| 2–3 | Start address, big-endian |
| 4–5 | Register count, big-endian |
| 6–7 | CRC, low byte first |

Example: `11 04 10 00 00 37 B7 8C` reads 55 registers from 0x1000 on slave 0x11.

### CRC-16/Modbus

Polynomial 0xA001 (reflected), initial value 0xFFFF, no final XOR, low byte sent first.

```ts
let crc = 0xffff;
for (const b of bytes) {
  crc ^= b;
  for (let i = 0; i < 8; i++) crc = crc & 1 ? (crc >>> 1) ^ 0xa001 : crc >>> 1;
}
```

### Reply lengths (used for frame splitting)

| Function code | Reply | Length |
|---|---|---|
| Bit 7 set | Exception: id, fc, code, CRC | 5 |
| `0x03`, `0x04` | id, fc, byteCount, data, CRC | 5 + byteCount |
| `0x06`, `0x10` | Write echo | 8 |
| Other | Unsupported; buffer marked bad | — |

### Exception codes

| Code | Name |
|---|---|
| 0x01 | illegal function |
| 0x02 | illegal data address |
| 0x03 | illegal data value |
| 0x04 | slave device failure |
| 0x05 | acknowledge |
| 0x06 | slave device busy |
| 0x08 | memory parity error |
| 0x0A | gateway path unavailable |
| 0x0B | gateway target failed to respond |

### Poll sequence

| # | Slave | Start | Count | Request frame |
|--:|--:|--:|--:|---|
| 0 | 0x11 | 0x1000 | 55 | `11 04 10 00 00 37 B7 8C` |
| 1 | 0x12 | 0x1000 | 16 | `12 04 10 00 00 10 F7 A5` |
| 2–9 | 0x13 … 0x1A | 0x1000 | 2 | e.g. `13 04 10 00 00 02 76 79` |

Only slave 0x11 drives the display. Replies from the other slaves are decoded and logged.

### BMS register map (slave 0x11)

> Check this map against your BMS firmware. The addresses are constants at the top of `src/lib/bmsMonitor.ts`.

| Address | Contents |
|---|---|
| 0x1000 – 0x100F | Cell 1–16 voltage, mV (unsigned 16-bit) |
| 0x1010 | Cell connected bitmask |
| 0x1011 | Over-voltage fault bitmask |
| 0x1012 | Under-voltage fault bitmask |
| 0x1013 | Balancing enabled bitmask |
| 0x1014 – 0x1036 | Read but not used |

Bit *i* of each bitmask is cell *i + 1*.

---

## 10. Polling engine

While the port is open, `tick()` runs every **50 ms** and performs these steps in order:

1. **Pack lost:** if the pack was detected and slave 0x11 has sent no usable data for 12 s, reset the cells to `N/A` and log it.
2. **Flush junk:** if unparsed bytes have sat in the buffer for 100 ms of silence, log them as `DISCARDED` with the reason. If a request was pending, log `Invalid response` and end the transaction.
3. **Timeout:** if a request has been pending for 500 ms, log a timeout and end the transaction. If it is still within 500 ms, stop here.
4. **Gap:** wait until 100 ms after the last transaction ended.
5. **Send:** clear the receive buffer, write the next request from `POLL_SEQUENCE`, record it as pending, and log `Tx:`.

```
          ┌──────────── tick: gap elapsed ─────────────────┐
          │                                                ▼
     ┌─────────┐                                    ┌────────────┐
     │  IDLE   │◄─── matching reply handled ────────│  PENDING   │
     │         │◄─── 500 ms timeout ────────────────│            │
     │         │◄─── junk flushed ──────────────────│            │
     └─────────┘     (each waits 100 ms)            └────────────┘
```

A reply **matches** the pending request only if its slave ID is the same and `(fc & 0x7F) === 0x04`, so an exception reply from the right slave also ends the transaction. Unmatched frames are logged but don't end it.

If a write fails, the app logs `Tx failed: {message}. Closing port.` and closes the port.

### Frame splitting

`RxBuffer` cuts frames by expected length, not by timing. Several frames in one chunk are all extracted, and a frame split across chunks waits for the rest. When the front of the buffer has an unknown function code or fails its CRC, extraction stops, and the bytes are discarded together after 100 ms of silence.

Timing: about 100 ms between transactions when slaves reply, and about 600 ms per silent slave, so a cycle of ten silent slaves takes about 6 s.

---

## 11. Cell display

### Colours

| Use | `Colors` key | Hex |
|---|---|---|
| Not connected / no pack | `LightGoldenrodYellow` | `#FAFAD2` |
| Over-voltage fault | `Tomato` | `#FF6347` |
| Under-voltage fault | `LightSkyBlue` | `#87CEFA` |
| Normal | `WhiteSmoke` | `#F5F5F5` |
| Lamp: balancing | `LimeGreen` | `#32CD32` |
| Lamp: off | `Gainsboro` | `#DCDCDC` |

### Rules for each cell

```ts
if (!(connected & bit))      { text = 'N/A'; bg = LightGoldenrodYellow; lamp = Gainsboro; }
else {
  text = String(voltage);                       // raw mV
  bg   = hiFault & bit ? Tomato
       : loFault & bit ? LightSkyBlue
       : WhiteSmoke;
  lamp = balancing & bit ? LimeGreen : Gainsboro;
}
```

Over-voltage takes priority over under-voltage. A disconnected cell ignores its fault and balancing bits.

If the 0x11 reply doesn't cover registers 0x1000–0x1013, the app logs `Warning: BMS response does not cover the cell registers; display not updated.` and leaves the display alone.

### Pack detection

| Event | Log |
|---|---|
| First usable 0x11 reply | `Pack detected on slave 17.` |
| No usable 0x11 reply for 12 s | `Pack lost: no valid data from slave 17 for 12 s.` (cells reset to `N/A`) |

Opening or closing the port resets detection. Closing also resets the cells.

---

## 12. Terminal log

Each line is `[HH:mm:ss.fff] text`, using local time. Hex dumps are uppercase and space-separated. Once the log passes 200 000 characters, roughly the older half is dropped on a line boundary.

| Message | When |
|---|---|
| `Port {name} opened: {baud} baud, {bits} data bits, parity {parity}, stop bits {stop}.` | Port opened |
| `Port closed.` | Close button |
| `Tx: {hex}` | Request written |
| `Tx failed: {message}. Closing port.` | Write failed |
| `Rx: {hex} [CRC OK]` | Valid frame received |
| `Rx: {hex} [DISCARDED: unsupported function 0xNN]` | Unknown function code |
| `Rx: {hex} [DISCARDED: CRC FAIL]` | CRC mismatch |
| `Rx: {hex} [DISCARDED: incomplete frame]` | Line went quiet mid-frame |
| `Invalid response from slave {id}.` | Junk flushed while a request was pending |
| `Timeout: no response from slave {id}.` | No reply within 500 ms |
| `    Slave {id}, FC 0x04: R4096=3312 R4097=3314 …` | Registers decoded (decimal addresses and values) |
| `    Warning: asked for {n} registers, got {m}.` | Register count mismatch |
| `    Slave {id}: exception for FC 0x04, code 0x02 (illegal data address)` | Exception reply |
| `    Slave {id}: wrote register 0x{addr} = {value}` | 0x06 echo |
| `    Slave {id}: wrote {n} registers from 0x{addr}` | 0x10 echo |
| `Pack detected on slave 17.` / `Pack lost: …` | Pack state changes |

Slave IDs in the log are decimal (`slave 17` = 0x11).

### Example

```
[10:00:00.050] Port PORT1 (USB 1a86:7523) opened: 9600 baud, 8 data bits, parity None, stop bits One.
[10:00:00.100] Tx: 11 04 10 00 00 37 B7 8C
[10:00:00.240] Rx: 11 04 6E 0C F0 0C F2 … [CRC OK]
[10:00:00.240]     Slave 17, FC 0x04: R4096=3312 R4097=3314 … R4150=0
[10:00:00.240] Pack detected on slave 17.
[10:00:00.350] Tx: 12 04 10 00 00 10 F7 A5
[10:00:00.850] Timeout: no response from slave 18.
```

---

## 13. Configuration constants

Defined and exported at the top of `src/lib/bmsMonitor.ts`:

| Constant | Value | Purpose |
|---|---|---|
| `BMS_SLAVE_ID` | `0x11` | Slave whose reply drives the display |
| `READ_FUNCTION` | `0x04` | Read Input Registers |
| `BMS_REG_BASE` | `0x1000` | First register of the BMS block |
| `CELL_COUNT_MAX` | `16` | Number of cells shown |
| `POLL_SEQUENCE` | 10 entries | `[slaveId, start, count]` tuples (section 9) |
| `RESPONSE_TIMEOUT_MS` | `500` | Reply timeout |
| `POLL_GAP_MS` | `100` | Pause after each transaction |
| `RX_SILENCE_MS` | `100` | Silence before unparsed bytes are discarded |
| `MAX_LOG_CHARS` | `200000` | Terminal trimming threshold |
| `TIMER_INTERVAL_MS` | `50` | Engine tick |
| `PACK_LOST_TIMEOUT_MS` | `12000` | `2 × POLL_SEQUENCE.length × (RESPONSE_TIMEOUT_MS + POLL_GAP_MS)` |

Edit these to match a different BMS layout or polling plan.

---

## 14. Testing

```bash
npm test
```

`src/lib/bmsMonitor.test.ts` uses Vitest with a simulated serial port and fake clocks injected through `MonitorOptions`, so it runs without hardware. It covers:

- request frames and CRCs
- length-based frame splitting and bad-data detection
- start-up defaults and port listing
- the "no port selected" warning
- polling, decoding slave 0x11 and updating the cells
- timeouts, junk discarding and pack loss
- exception replies
- closing the port after a write failure
- **Close** stopping polling and logging

---

## 15. Browser support and limitations

| Topic | Detail |
|---|---|
| Browsers | Chrome and Edge on desktop. Not Firefox, Safari or mobile browsers |
| Secure context | `localhost` or HTTPS only |
| Port names | Browsers hide OS port names (such as `COM5`). Ports appear as `PORT1 (USB vid:pid)`, `PORT2 …` |
| Permissions | The user must pick a port once through **Refresh**; after that it is remembered for the site |
| Parity errors | Web Serial doesn't substitute bytes that fail the parity check, so a parity mismatch shows up as CRC failures or timeouts |
| Timing | Uses `performance.now()` for timeouts and `Date` only for log timestamps |

---

## 16. Troubleshooting

| Symptom | Likely cause |
|---|---|
| Refresh does nothing / no picker | Unsupported browser or not on `localhost`/HTTPS |
| `Could not open …` dialog | Port in use by another program or tab, or adapter unplugged |
| Only `Timeout` lines | Wrong baud rate, A/B wires swapped, wrong slave IDs, or device not powered |
| `CRC FAIL` / `unsupported function` | Wrong parity or baud rate, electrical noise, or missing bus termination |
| `Warning: BMS response does not cover …` | Device returned fewer registers than requested |
| Cells stay `N/A` | Slave 0x11 isn't replying, or the connected bitmask (0x1010) is 0 |
