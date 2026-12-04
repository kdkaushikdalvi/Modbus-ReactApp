# BMS Monitor (Modbus RTU): behaviour specification and React replica

This document describes in full how the original C# Windows Forms app in `../Fixed Final Trial GUI/` works, so that the React app in this folder can reproduce it exactly. It covers architecture, UI layout, the Modbus protocol, timing, state machines, every log message, and how each part maps to the React code.

The C# source is the reference. If this document and `Form1.cs` disagree, `Form1.cs` wins: fix this document.

---

## Contents

1. [What the app does](#1-what-the-app-does)
2. [Source application at a glance](#2-source-application-at-a-glance)
3. [Architecture](#3-architecture)
4. [User interface](#4-user-interface)
5. [Port configuration workflow](#5-port-configuration-workflow)
6. [Modbus RTU protocol](#6-modbus-rtu-protocol)
7. [Polling engine (the timer tick)](#7-polling-engine-the-timer-tick)
8. [Receiving and frame splitting](#8-receiving-and-frame-splitting)
9. [Frame handling](#9-frame-handling)
10. [Cell display logic](#10-cell-display-logic)
11. [Pack detection](#11-pack-detection)
12. [Terminal log](#12-terminal-log)
13. [Constants reference](#13-constants-reference)
14. [Edge cases and quirks to reproduce](#14-edge-cases-and-quirks-to-reproduce)
15. [Worked examples](#15-worked-examples)
16. [Troubleshooting with real hardware](#16-troubleshooting-with-real-hardware)
17. [Setup: original C# app](#17-setup-original-c-app)
18. [Setup: React app](#18-setup-react-app)
19. [C# to React mapping](#19-c-to-react-mapping)
20. [Differences forced by the browser](#20-differences-forced-by-the-browser)
21. [Replication checklist](#21-replication-checklist)

---

## 1. What the app does

BMS Monitor is a **Modbus RTU master** for a battery management system (BMS) connected through a serial or USB-to-RS485 adapter. It:

- opens a serial port with user-chosen baud rate, data bits, stop bits and parity;
- polls ten slave addresses (0x11 to 0x1A) in turn with *Read Input Registers* (function 0x04), one transaction at a time, with a 500 ms response timeout;
- checks the CRC of every reply and splits replies by their expected length, not by timing;
- decodes slave 0x11's reply into the voltage, fault state and balancing state of 16 cells and shows them with colour coding;
- notices when the pack first answers and when it goes silent;
- logs every transmitted and received frame, decoded register values, timeouts and errors, with timestamps, in a terminal tab.

---

## 2. Source application at a glance

| Item | Value |
|---|---|
| Location | `../Fixed Final Trial GUI/Final Trial GUI/WinFormsApp1/` |
| Type | Windows Forms desktop app (`OutputType` `WinExe`) |
| Framework | .NET 9 (`net9.0-windows`), C# with nullable reference types and implicit usings |
| NuGet dependency | `System.IO.Ports` 9.0.9 (the only one) |
| Window title | `BMS Monitor (Modbus RTU)` |
| Forms | One: `Form1` |

### Files

| File | Purpose |
|---|---|
| `WinFormsApp1.sln` | Visual Studio solution |
| `WinFormsApp1/Program.cs` | Entry point: `ApplicationConfiguration.Initialize()` then `Application.Run(new Form1())` |
| `WinFormsApp1/Form1.cs` | All behaviour: port handling, Modbus master, frame parsing, cell display, logging (about 560 lines) |
| `WinFormsApp1/Form1.Designer.cs` | Designer-generated control tree and pixel layout |
| `WinFormsApp1/Form1.resx` | Default resource file; holds nothing but the `timer1` tray location |
| `WinFormsApp1/WinFormsApp1.csproj` | Project file |
| `../README.md` | Short user README for the desktop app |
| `../screenshots/home-ui.png` | Screenshot of the ONLINE DATA tab |
| `../sample-responses/terminal-log-2026-12-03.png` | TERMINAL tab captured against real hardware with the wrong parity |

---

## 3. Architecture

Everything lives in one class, `Form1`. Inside it are five logical layers:

```
┌─────────────────────────────────────────────────────────────────────┐
│ UI (Form1.Designer.cs)                                              │
│  TabControl ─ ONLINE DATA: Port Configuration + Online Parameters   │
│             └ TERMINAL:    log text box                             │
└──────────────┬────────────────────────────────▲─────────────────────┘
               │ button clicks                  │ cell text/colours, log lines
┌──────────────▼────────────────────────────────┴─────────────────────┐
│ Port management      RefreshPorts / OpenPort / ClosePort            │
│                      UpdateConnectionUi                             │
├─────────────────────────────────────────────────────────────────────┤
│ Polling engine       Timer1_Tick (every 50 ms, UI thread)           │
│ (Modbus master)      SendReadRequest, pending request, timeouts     │
├─────────────────────────────────────────────────────────────────────┤
│ Receive path         SerialPort_DataReceived (serial thread)        │
│                      rxBuffer + ExtractFrames, guarded by rxLock    │
│                      → BeginInvoke → HandleFrame (UI thread)        │
├─────────────────────────────────────────────────────────────────────┤
│ Decoding / display   HandleFrame, ApplyBmsRegisters, ShowNoPack     │
├─────────────────────────────────────────────────────────────────────┤
│ Helpers              Log, Hex, ExceptionName, ComputeCRC16,         │
│                      CheckModbusCRC                                 │
└─────────────────────────────────────────────────────────────────────┘
```

### Threading model

There are two threads:

| Thread | Runs | Touches |
|---|---|---|
| **UI thread** | Button handlers, `Timer1_Tick`, `HandleFrame`, `ApplyBmsRegisters`, `Log` | All controls; Modbus master state (`pending`, `pollIndex`, `nextPollAt`, `lastBmsResponseAt`, `packDetected`) |
| **Serial thread** (`SerialPort.DataReceived`) | Reads available bytes, appends them to `rxBuffer`, cuts out complete valid frames | Only `rxBuffer`, `lastRxAt`, `rxBadReason`, all under `rxLock` |

Complete frames are handed to the UI thread with `BeginInvoke` (in `PostToUi`), which is skipped if the form is disposed, disposing, or has no handle.

In the browser there is one thread, so the lock disappears. The ordering still matters: bytes are buffered and frames cut as data arrives, and frame handling and timer ticks run as separate event-loop tasks.

### State

| Field | Type | Meaning |
|---|---|---|
| `serialPort` | `SerialPort` | The port. `ReadTimeout` = `WriteTimeout` = 500 ms |
| `rxBuffer` | `List<byte>` | Received bytes not yet consumed as a frame |
| `lastRxAt` | `long` (ms) | `Environment.TickCount64` when the last chunk arrived |
| `rxBadReason` | `string?` | Set once the buffer front cannot be a valid frame (`"unsupported function 0xNN"` or `"CRC FAIL"`). While set, extraction stops |
| `pending` | `PendingRequest?` | The outstanding request: `(SlaveId, Start, Count, SentAt)`. `null` means idle |
| `pollIndex` | `int` | Next index into `PollSequence` (wraps) |
| `nextPollAt` | `long` (ms) | Earliest time the next request may be sent |
| `lastBmsResponseAt` | `long` (ms) | When slave 0x11 last delivered a usable cell block |
| `packDetected` | `bool` | Whether the pack is currently considered present |
| `cellBoxes[16]`, `lampBoxes[16]` | `TextBox[]` | Cell value boxes and balancing lamps, index 0 = cell 1 |

All times come from a monotonic millisecond clock (`Environment.TickCount64`). Use `performance.now()` in the browser, not `Date.now()`. Only the log timestamp uses wall-clock time.

---

## 4. User interface

Reference: `../screenshots/home-ui.png`. The screenshot was taken at a display scale above 100 %, so rows look further apart and the window is clipped. The coordinates below are the designer values at 100 % (96 DPI).

### Global

- Default WinForms font: **Segoe UI 9 pt** (`AutoScaleMode.Font`, `AutoScaleDimensions` 7×15).
- Form `ClientSize`: **1517 × 881** px. Window title `BMS Monitor (Modbus RTU)`.
- Standard Windows visual styles: grey `Control` background, light system buttons and combo boxes.

### Control tree

```
Form1  (client 1517×881)
└── tabControl1  @ (0,0)  1517×869, anchored to all four sides
    ├── tabPage1 "ONLINE DATA"  @ (4,24) 1509×841, padding 3
    │   ├── groupBox1 "Port Configuration"   @ (8,15)   339×339
    │   └── groupBox2 "Online Parameters "   @ (353,15) 1148×820
    └── tabPage2 "TERMINAL"     @ (4,24) 1509×841, padding 3
        ├── label1 "SEND & RECEIVE DATA "    @ (71,8)
        └── ReceiveBox1 (log)                @ (6,27)   1497×808, anchored to all four sides
```

All coordinates are relative to the parent control.

### Tab 1: ONLINE DATA, "Port Configuration" group (groupBox1)

| Control | Kind | Location | Size | Content |
|---|---|---|---|---|
| label2 | Label | (44, 30) | auto | `COM Port` |
| label3 | Label | (44, 70) | auto | `Baud Rate` |
| label4 | Label | (44, 110) | auto | `Data Bits ` (trailing space) |
| label7 | Label | (44, 150) | auto | `Stop Bits ` (trailing space) |
| label6 | Label | (44, 190) | auto | `Parity Bits` |
| cmbPort | ComboBox (DropDownList) | (153, 22) | 121×23 | Filled by **Refresh** |
| cmbBaud | ComboBox (DropDownList) | (153, 62) | 121×23 | `4800 9600 19200 38400 57600 115200 230400 460800 921600`, default **9600** |
| cmbDataBits | ComboBox (DropDownList) | (153, 102) | 121×23 | `8` only, default **8** |
| cmbStopBits | ComboBox (DropDownList) | (153, 142) | 121×23 | `One Two`, default **One** |
| cmbParity | ComboBox (DropDownList) | (153, 182) | 121×23 | `None Even Odd`, default **None** |
| btnRefresh | Button | (25, 270) | 75×23 | `Refresh` |
| btnOpen | Button | (127, 270) | 75×23 | `Open` |
| btnClose | Button | (230, 270) | 75×23 | `Close` |

`DropDownList` means the user can only pick from the list; no free text.

> The screenshot shows parity `Even` and port `COM5`. It is older than the "fixed response" commit, which changed the default parity to **None** (see section 16).

### Tab 1: ONLINE DATA, "Online Parameters " group (groupBox2)

Sixteen identical rows, one per cell. Row *n* (1 to 16) has vertical offset `dy = 50 × (n − 1)`:

| Element | Kind | Location | Size | Content |
|---|---|---|---|---|
| Voltage label | Label | (45, 38 + dy) | auto | `Cell n voltage (mV)` |
| Value box (`Cell_n_value`) | TextBox, read-only, not a tab stop | (192, 30 + dy) | 100×23 | Voltage in mV, or `N/A` |
| Balancing lamp (`Lampn`) | TextBox, read-only, not a tab stop, always empty | (408, 32 + dy) | 17×23 | Shows status by background colour only |
| Lamp label | Label | (449, 38 + dy) | auto | `Cell n Bal status` (cell 1's label has a trailing space) |

Row 16's value box ends at y = 803, inside the group's 820 px height. The group does not scroll.

Text boxes have the standard sunken single-line border. Their background colour is set in code (section 10), which overrides the grey that read-only text boxes normally get.

### Tab 2: TERMINAL

| Control | Details |
|---|---|
| label1 | Text `SEND & RECEIVE DATA `. WinForms treats `&` as a mnemonic prefix, so the label **renders as `SEND _RECEIVE DATA`** (the space after `&` is underlined). See `../sample-responses/terminal-log-2026-12-03.png` |
| ReceiveBox1 | Multiline, read-only TextBox; **Consolas 9 pt**; vertical scrollbar only; **no word wrap** (long lines scroll horizontally); grows with the window |

Each new line is appended at the end and the box scrolls to show it (`TextBox.AppendText` behaviour).

### Resizing

Only `tabControl1` and `ReceiveBox1` are anchored to all four sides, so they grow and shrink with the window. Everything else has a fixed position.

### Enabled and disabled states (`UpdateConnectionUi`)

| Control | Port closed | Port open |
|---|---|---|
| Refresh | enabled | disabled |
| Open | enabled | disabled |
| Close | **disabled** | enabled |
| All five combo boxes | enabled | disabled |

Disabled controls get the standard greyed-out look, as in the screenshot.

---

## 5. Port configuration workflow

### Start-up (constructor)

1. Build the controls (`InitializeComponent`).
2. Collect the 16 value boxes and 16 lamps into arrays; set them `ReadOnly = true`, `TabStop = false`.
3. Select the defaults: baud `9600`, data bits `8`, stop bits `One`, parity `None`.
4. Set `ReadTimeout` and `WriteTimeout` to 500 ms; subscribe to `DataReceived`.
5. `RefreshPorts()`: fill the port list.
6. `ShowNoPack()`: all cells `N/A`, all lamps grey (section 10).
7. `UpdateConnectionUi()`: closed state.

Nothing is logged at start-up. The terminal starts empty.

### Refresh (`RefreshPorts`)

1. Remember the selected port name, if any.
2. Read `SerialPort.GetPortNames()`, remove duplicates, sort **by string length first, then case-insensitively**, so `COM2` comes before `COM10`.
3. Replace the combo box items.
4. Re-select the remembered port if it still exists; otherwise select the first item if the list is not empty; otherwise select nothing.

No log message and no dialog, even when there are no ports.

### Open (`OpenPort`)

1. If already open, do nothing.
2. If no port is selected, show a **warning** dialog:
   - title `Open port`
   - text `Select a COM port first (press Refresh if the list is empty).`
   - OK button, warning icon; then stop.
3. Apply port name, baud, data bits, stop bits (`One`/`Two`) and parity (`None`/`Even`/`Odd`) from the combo boxes, open the port, then discard both the input and output buffers.
4. If that fails (access denied, I/O error, bad argument, invalid operation), show an **error** dialog:
   - title `Open port`
   - text `Could not open {portName}:` + newline + the exception message
   - OK button, error icon; then stop. The UI stays in the closed state.
5. On success, reset the engine: clear the receive buffer, `pending = null`, `pollIndex = 0`, `nextPollAt = 0`, `packDetected = false`.
6. Start `timer1` (50 ms), switch the UI to the open state, and log:
   `Port {name} opened: {baud} baud, {dataBits} data bits, parity {Parity}, stop bits {StopBits}.`
   e.g. `Port COM5 opened: 9600 baud, 8 data bits, parity None, stop bits One.`

Because `nextPollAt` is 0, the first request goes out on the first tick, within 50 ms of opening.

### Close (`BtnClose_Click` → `ClosePort`, then log)

`ClosePort()`:

1. Stop the timer; `pending = null`; `packDetected = false`.
2. Close the port if it is open, ignoring I/O errors (the device may already be gone).
3. Clear the receive buffer.
4. `ShowNoPack()`.
5. Switch the UI to the closed state.

The **Close button** then logs `Port closed.`. `ClosePort` itself logs nothing, so the other callers (a failed write and closing the window) produce no `Port closed.` line.

### Window closing

`OnFormClosing` calls `ClosePort()`. `OnFormClosed` unsubscribes from `DataReceived` and disposes the port. In the browser, do the same on unmount or `pagehide`.

---

## 6. Modbus RTU protocol

### Request: Read Input Registers (function 0x04), always 8 bytes

| Byte | Content |
|---:|---|
| 0 | Slave ID |
| 1 | Function code `0x04` (`ReadFunction`; `0x03` would be Read Holding Registers) |
| 2–3 | Start address, big-endian |
| 4–5 | Register count, big-endian |
| 6 | CRC low byte |
| 7 | CRC high byte |

Example: `11 04 10 00 00 37 B7 8C` reads 55 (0x37) registers from 0x1000 on slave 0x11.

The app only ever sends 0x04 requests. Its parser also understands 0x03, 0x06 and 0x10 replies.

### CRC-16/Modbus

Polynomial 0xA001 (reflected 0x8005), initial value 0xFFFF, no final XOR. **The low byte is sent first.**

```
crc = 0xFFFF
for each byte b:
    crc ^= b
    repeat 8 times:
        crc = (crc & 1) ? (crc >> 1) ^ 0xA001 : crc >> 1
```

`CheckModbusCRC(frame)`: false if the frame is shorter than 4 bytes; otherwise compute the CRC over all bytes except the last two and compare it with `frame[len-2] | frame[len-1] << 8`.

### Expected reply lengths (used to split the byte stream)

| Function code (byte 1) | Reply | Length |
|---|---|---|
| Bit 7 set (`fc & 0x80`) | Exception: id, fc, code, CRC×2 | **5** |
| `0x03` or `0x04` | id, fc, byteCount, data[byteCount], CRC×2 | **5 + byteCount** (needs byte 2 to be known) |
| `0x06` or `0x10` | Write echo: id, fc, addr×2, value/count×2, CRC×2 | **8** |
| anything else | not supported | buffer marked bad |

### Exception codes (`ExceptionName`)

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
| other | unknown |

### Poll sequence

Sent in this order, then repeated:

| # | Slave | Start | Count | Request frame |
|--:|--:|--:|--:|---|
| 0 | 0x11 | 0x1000 | 55 (0x37) | `11 04 10 00 00 37 B7 8C` |
| 1 | 0x12 | 0x1000 | 16 (0x10) | `12 04 10 00 00 10 F7 A5` |
| 2–9 | 0x13 … 0x1A | 0x1000 | 2 | e.g. `13 04 10 00 00 02 76 79` |

Only slave 0x11 drives the display. The others are decoded and logged only.

### BMS register map (slave 0x11)

> **Assumption in the original code.** Check it against the BMS firmware. The constants are at the top of `Form1.cs` and `src/lib/bmsMonitor.ts`.

| Address | Contents |
|---|---|
| 0x1000 – 0x100F | Cell 1–16 voltage, mV (unsigned 16-bit) |
| 0x1010 | Cell connected bitmask |
| 0x1011 | Over-voltage (high) fault bitmask |
| 0x1012 | Under-voltage (low) fault bitmask |
| 0x1013 | Balancing enabled bitmask |
| 0x1014 – 0x1036 | Read but not used |

In each bitmask, bit *i* is cell *i + 1* (bit 0 = cell 1, bit 15 = cell 16).

---

## 7. Polling engine (the timer tick)

`timer1` fires every **50 ms** on the UI thread while the port is open. Each tick runs these steps **in this order**:

```
Timer1_Tick:
  if port not open: return
  now = monotonic ms

  ① Pack-lost check
     if packDetected and now − lastBmsResponseAt > PackLostTimeoutMs (12 000):
        packDetected = false
        ShowNoPack()
        log "Pack lost: no valid data from slave 17 for 12 s."

  ② Flush junk (under rxLock)
     if rxBuffer not empty and now − lastRxAt ≥ RxSilenceMs (100):
        junk   = copy of rxBuffer
        reason = rxBadReason ?? "incomplete frame"
        clear rxBuffer, rxBadReason = null
     (outside the lock)
     if junk:
        log "Rx: {hex(junk)} [DISCARDED: {reason}]"
        if pending:
           log "Invalid response from slave {pending.SlaveId}."
           pending = null
           nextPollAt = now + PollGapMs (100)

  ③ Response timeout
     if pending:
        if now − pending.SentAt < ResponseTimeoutMs (500): return   ← still waiting
        log "Timeout: no response from slave {pending.SlaveId}."
        pending = null
        nextPollAt = now + PollGapMs

  ④ Gap between transactions
     if now < nextPollAt: return

  ⑤ Send next request
     (slave, start, count) = PollSequence[pollIndex]
     pollIndex = (pollIndex + 1) mod 10
     SendReadRequest(slave, start, count)
```

### `SendReadRequest`

1. Return if the port is closed.
2. Build the 8-byte frame (section 6).
3. **Clear the receive buffer**, dropping leftovers from the previous transaction.
4. Write the frame. If the write fails (I/O error, invalid operation, timeout, access denied):
   log `Tx failed: {message}. Closing port.`, call `ClosePort()`, return.
5. `pending = (slave, start, count, now)`.
6. Log `Tx: {hex(frame)}`.

The `Tx:` line is logged **after** the write succeeds.

### Transaction state machine

```
          ┌──────────── tick: now ≥ nextPollAt ────────────┐
          │                                                ▼
     ┌─────────┐                                    ┌────────────┐
     │  IDLE   │◄─── matching reply handled ────────│  PENDING   │
     │(pending │◄─── 500 ms timeout ────────────────│ (waiting   │
     │ = null) │◄─── junk flushed while pending ────│  for reply)│
     └─────────┘   (each sets nextPollAt=now+100)   └────────────┘
```

Timing therefore works out as:

- Reply received: next request about 100 ms after the reply is handled (rounded up to the next 50 ms tick).
- No reply: next request about 600 ms after the previous one (500 ms timeout, then 100 ms gap, on 50 ms ticks).
- A full cycle of 10 silent slaves takes about 6 s. Matches the capture: `Tx` lines about 620 ms apart.

---

## 8. Receiving and frame splitting

### `DataReceived` handler (serial thread)

1. Read all `BytesToRead` bytes. If reading throws (port closed meanwhile), drop the chunk silently.
2. Under the lock: `lastRxAt = now`, append the chunk to `rxBuffer`, run `ExtractFrames`.
3. Post any extracted frames to the UI thread, which handles them in order with `HandleFrame`.

### `ExtractFrames` (frames are cut by expected length, not by timing)

```
while rxBadReason is null and rxBuffer.length ≥ 2:
    fc = rxBuffer[1]
    if fc & 0x80:            length = 5
    elif fc in (0x03, 0x04):
        if rxBuffer.length < 3: return          # need byte count
        length = 5 + rxBuffer[2]
    elif fc in (0x06, 0x10): length = 8
    else:
        rxBadReason = "unsupported function 0x{fc:X2}"
        return
    if rxBuffer.length < length: return          # wait for more bytes
    frame = rxBuffer[0 : length]
    if not CheckModbusCRC(frame):
        rxBadReason = "CRC FAIL"
        return                                   # bytes stay in the buffer
    remove frame from rxBuffer
    emit frame
```

Key properties to keep:

- Several frames in one chunk are all extracted. A frame split across chunks waits for the rest.
- **No resynchronisation.** Once `rxBadReason` is set, nothing more is extracted and every following byte piles up in the buffer until the line has been quiet for 100 ms. The timer then logs the whole lot as **one** `DISCARDED` line (section 7 ②). The capture's long lines of `3F` bytes come from this.
- If bytes stop arriving before a frame is complete, the timer discards them with reason `incomplete frame`.
- `ClearRx()` (clear the buffer and reset `rxBadReason`) runs before every send, on open and on close.

---

## 9. Frame handling

`HandleFrame(frame)` runs on the UI thread for each CRC-valid frame:

1. Log `Rx: {hex(frame)} [CRC OK]`.
2. **Match against the pending request.** The frame counts as the reply only if `pending != null` **and** `frame[0] == pending.SlaveId` **and** `(fc & 0x7F) == 0x04`. Otherwise `request = null`.
3. Decode by function code. Detail lines start with **four spaces**:

| fc | Log | Other action |
|---|---|---|
| bit 7 set | `    Slave {id}: exception for FC 0x{fc&0x7F:X2}, code 0x{code:X2} ({name})` | — |
| 0x03 / 0x04 | `    Slave {id}, FC 0x{fc:X2}: R{base+0}={v0} R{base+1}={v1} …` where `base = request.Start` if matched, else **0**. Addresses and values are **decimal** (e.g. `R4096=3312`) | Registers are big-endian 16-bit, count = `byteCount / 2` (rounded down) |
| | If matched and the count differs from the request: `    Warning: asked for {req} registers, got {n}.` | |
| | | If matched **and** slave is 0x11: `ApplyBmsRegisters(request.Start, regs)` |
| 0x06 | `    Slave {id}: wrote register 0x{addr:X4} = {value}` (value in decimal) | — |
| 0x10 | `    Slave {id}: wrote {count} registers from 0x{addr:X4}` | — |

4. If matched: `pending = null`, `nextPollAt = now + 100`.

Slave IDs in log text are **decimal** (`slave 17`, not `0x11`). Function and exception codes are two-digit uppercase hex.

---

## 10. Cell display logic

### Colours (.NET named colours)

| Use | .NET name | Hex |
|---|---|---|
| Cell not connected, or no pack | `LightGoldenrodYellow` | `#FAFAD2` |
| Over-voltage fault | `Tomato` | `#FF6347` |
| Under-voltage fault | `LightSkyBlue` | `#87CEFA` |
| Normal | `WhiteSmoke` | `#F5F5F5` |
| Lamp: balancing on | `LimeGreen` | `#32CD32` |
| Lamp: off / unknown | `Gainsboro` | `#DCDCDC` |

### `ShowNoPack()`

All 16 value boxes: text `N/A`, background `LightGoldenrodYellow`. All 16 lamps: `Gainsboro`.

Called at start-up, on close, and when the pack is lost.

### `ApplyBmsRegisters(start, regs)`

`Reg(addr)` returns `regs[addr − start]` if `start ≤ addr < start + regs.length`, otherwise nothing.

1. The connected, high-fault, low-fault and balancing words, **and** cell 16's voltage register (0x100F), must all be inside the reply. If any is missing, log
   `    Warning: BMS response does not cover the cell registers; display not updated.`
   and stop. Pack detection is not updated either.
2. If `!packDetected`, log `Pack detected on slave 17.` Then `packDetected = true`, `lastBmsResponseAt = now`.
3. For each cell *i* = 0…15, with `bit = 1 << i`:

```
if connected & bit == 0:
    text = "N/A";  bg = LightGoldenrodYellow;  lamp = Gainsboro
else:
    text = voltage[i] as decimal string
    bg   = Tomato        if hiFault & bit
           LightSkyBlue  elif loFault & bit
           WhiteSmoke    otherwise
    lamp = LimeGreen if balancing & bit else Gainsboro
```

The high fault takes priority over the low fault. A disconnected cell ignores its fault and balancing bits. Voltages are shown raw: no scaling, no units in the box.

---

## 11. Pack detection

| Event | Condition | Effect | Log |
|---|---|---|---|
| Detected | First usable 0x11 cell block while `packDetected` is false | `packDetected = true` | `Pack detected on slave 17.` |
| Refreshed | Every usable 0x11 cell block | `lastBmsResponseAt = now` | — |
| Lost | On a tick: `packDetected` and more than **12 000 ms** since `lastBmsResponseAt` | `packDetected = false`, `ShowNoPack()` | `Pack lost: no valid data from slave 17 for 12 s.` |
| Reset | Open or close | `packDetected = false` (close also calls `ShowNoPack()`) | — |

`PackLostTimeoutMs = 2 × PollSequence.Length × (ResponseTimeoutMs + PollGapMs) = 2 × 10 × 600 = 12 000`, i.e. two full worst-case poll cycles. The `12` in the message is `12000 / 1000` with integer division.

Until the pack is first detected the cells just keep showing `N/A`. No message is logged.

---

## 12. Terminal log

### Line format

```
[HH:mm:ss.fff] {text}\r\n
```

- The timestamp is **local wall-clock time**, 24-hour, with milliseconds, e.g. `[16:05:20.036]`.
- Hex dumps are uppercase byte pairs separated by single spaces (`BitConverter.ToString` with `-` replaced by a space), e.g. `11 04 10 00 00 37 B7 8C`.

### Trimming

Before appending, if the box already holds **more than 200 000 characters**, find the first newline at or after the midpoint and keep only the text after it. Roughly the older half is dropped, on a line boundary. If no newline is found, clear everything.

### Complete message catalogue

| Message | When |
|---|---|
| `Port {name} opened: {baud} baud, {bits} data bits, parity {None/Even/Odd}, stop bits {One/Two}.` | Open succeeded |
| `Port closed.` | Close button |
| `Tx: {hex}` | Request written |
| `Tx failed: {message}. Closing port.` | Write threw |
| `Rx: {hex} [CRC OK]` | Valid frame cut from the stream |
| `Rx: {hex} [DISCARDED: unsupported function 0xNN]` | Byte 1 of the buffer is not a known function code |
| `Rx: {hex} [DISCARDED: CRC FAIL]` | A complete-length frame failed its CRC |
| `Rx: {hex} [DISCARDED: incomplete frame]` | Line went quiet before the frame was complete |
| `Invalid response from slave {id}.` | Junk was flushed while a request was pending |
| `Timeout: no response from slave {id}.` | 500 ms passed with no matching reply |
| `    Slave {id}, FC 0x{fc}: R{addr}={val} …` | 0x03/0x04 reply decoded |
| `    Warning: asked for {n} registers, got {m}.` | Register count mismatch (matched replies only) |
| `    Warning: BMS response does not cover the cell registers; display not updated.` | 0x11 reply too short for the cell block |
| `    Slave {id}: exception for FC 0x{fc}, code 0x{cc} ({name})` | Exception reply |
| `    Slave {id}: wrote register 0x{addr} = {value}` | 0x06 echo |
| `    Slave {id}: wrote {n} registers from 0x{addr}` | 0x10 echo |
| `Pack detected on slave 17.` | First good BMS block |
| `Pack lost: no valid data from slave 17 for 12 s.` | Pack silent for 12 s |

Dialogs (not logged): `Select a COM port first (press Refresh if the list is empty).` (warning) and `Could not open {port}:\n{message}` (error), both titled `Open port`.

---

## 13. Constants reference

| C# constant | Value | Purpose |
|---|---|---|
| `BmsSlaveId` | `0x11` (17) | Slave whose reply drives the display |
| `ReadFunction` | `0x04` | Read Input Registers |
| `BmsRegBase` | `0x1000` | First register of the BMS block |
| `CellCountMax` | `16` | Number of cells shown |
| `RegCellVoltageBase` | `0x1000` | Cell 1 voltage |
| `RegCellConnected` | `0x1010` | Connected bitmask |
| `RegCellHiFault` | `0x1011` | Over-voltage bitmask |
| `RegCellLoFault` | `0x1012` | Under-voltage bitmask |
| `RegCellBalancing` | `0x1013` | Balancing bitmask |
| `PollSequence` | 10 entries | See section 6 |
| `ResponseTimeoutMs` | `500` | Reply timeout |
| `PollGapMs` | `100` | Pause after each transaction |
| `RxSilenceMs` | `100` | Quiet time before unparsed bytes are discarded |
| `MaxLogChars` | `200000` | Terminal trimming threshold |
| `PackLostTimeoutMs` | `12000` (derived) | Pack-lost timeout |
| `timer1.Interval` | `50` | Engine tick |
| `serialPort.ReadTimeout` / `WriteTimeout` | `500` | Serial I/O timeouts |

---

## 14. Edge cases and quirks to reproduce

These are easy to "fix" by accident. The replica should behave the same way.

1. **Unmatched frames don't end the transaction.** A valid frame from the wrong slave, or with function 0x03, 0x06 or 0x10 while a 0x04 request is pending, is logged (0x03/0x04 with base address `R0…`) but leaves `pending` alone. The request still times out.
2. **A matched exception reply ends the transaction.** `0x84` from the pending slave matches (`0x84 & 0x7F == 0x04`), so `pending` is cleared and the next poll follows after 100 ms.
3. **Late replies.** If a reply arrives after the timeout, `pending` is already null or belongs to another slave, so the reply is logged but not applied. The buffer is also cleared before every send, so bytes received before a send are lost.
4. **No resync after bad data** (section 8). A leading garbage byte ruins the whole burst.
5. **A short 0x11 reply** (fewer than 20 registers from 0x1000) logs the warning and doesn't touch the display or the pack timer.
6. **Odd byte counts.** The register count is `byteCount / 2` rounded down. The frame length still uses the full `byteCount`.
7. **`Port closed.`** is logged only by the Close button, not when a write failure or window close closes the port.
8. **Close discards everything**, including partial buffers, without logging them.
9. **The first poll is immediate** after Open (on the next tick).
10. **Refresh keeps the current selection** if that port still exists.
11. **The settings combos are locked** while the port is open. Settings take effect only on the next Open.
12. **The label `&`** renders as an underlined space: `SEND _RECEIVE DATA`.
13. **The log uses wall-clock time; timeouts use the monotonic clock.**

---

## 15. Worked examples

### Healthy BMS transaction

```
[10:00:00.050] Port COM5 opened: 9600 baud, 8 data bits, parity None, stop bits One.
[10:00:00.100] Tx: 11 04 10 00 00 37 B7 8C
[10:00:00.240] Rx: 11 04 6E 0C F0 0C F2 … (115 bytes) … [CRC OK]
[10:00:00.240]     Slave 17, FC 0x04: R4096=3312 R4097=3314 … R4150=0
[10:00:00.240] Pack detected on slave 17.
[10:00:00.350] Tx: 12 04 10 00 00 10 F7 A5
```

The reply to a 55-register read is `5 + 110 = 115` bytes (byte count `0x6E`).

### Small slave reply

Request `13 04 10 00 00 02 76 79`, reply `13 04 04 00 01 00 02 19 84` logs:

```
Rx: 13 04 04 00 01 00 02 19 84 [CRC OK]
    Slave 19, FC 0x04: R4096=1 R4097=2
```

### Exception reply

Reply `11 84 02 C3 04` to the 0x11 request logs:

```
Rx: 11 84 02 C3 04 [CRC OK]
    Slave 17: exception for FC 0x04, code 0x02 (illegal data address)
```

### Absent slave

```
[16:05:23.106] Tx: 17 04 10 00 00 02 77 FD
[16:05:23.621] Timeout: no response from slave 23.
[16:05:23.741] Tx: 18 04 10 00 00 02 77 02
```

### Cell decoding

Connected `0x00FF` (cells 1–8), high fault `0x0004` (cell 3), low fault `0x0010` (cell 5), balancing `0x0003` (cells 1–2):

| Cell | Box | Lamp |
|---|---|---|
| 1, 2 | voltage, WhiteSmoke | LimeGreen |
| 3 | voltage, Tomato | Gainsboro |
| 4, 6, 7, 8 | voltage, WhiteSmoke | Gainsboro |
| 5 | voltage, LightSkyBlue | Gainsboro |
| 9–16 | `N/A`, LightGoldenrodYellow | Gainsboro |

---

## 16. Troubleshooting with real hardware

`../sample-responses/terminal-log-2026-12-03.png` shows the app talking to the device with **parity Even** while the device used **no parity**. .NET's `SerialPort` replaces every byte that fails the parity check with `0x3F` (`?`, the default `ParityReplace`), so replies arrive full of `3F` and are discarded as `unsupported function 0x3F` or `CRC FAIL`, followed by timeouts. The fix commit ("fixed response") changed the default parity to **None** (8N1).

General rules:

- Mostly `3F` bytes: wrong parity (desktop app only; see section 20).
- Only `Timeout` lines: wrong baud rate, wiring (A/B swapped), wrong slave IDs, or the device is not powered.
- `CRC FAIL`: noise, wrong baud rate, or a bus without termination.
- `Warning: BMS response does not cover…`: the device returned fewer registers than requested.

---

## 17. Setup: original C# app

Requirements: Windows 10/11, the [.NET 9 SDK](https://dotnet.microsoft.com/download/dotnet/9.0) (or Visual Studio 2022 17.12+ with the .NET desktop workload), and a serial or USB-RS485 adapter.

```powershell
cd "..\Fixed Final Trial GUI\Final Trial GUI\WinFormsApp1"
dotnet run --project WinFormsApp1
```

Or open `WinFormsApp1.sln` in Visual Studio and press F5.

---

## 18. Setup: React app

### Requirements

- Node.js 20+
- **Google Chrome or Microsoft Edge** on desktop. The app uses the Web Serial API, which other browsers don't support.
- Served from `localhost` or over HTTPS. Web Serial only works in a secure context.

### Commands

```bash
npm install
npm run dev        # http://localhost:5173
npm run build      # type-check, then production build in dist/
npm run preview    # serve the production build
npm test           # Vitest: protocol and engine tests against a simulated slave
```

### Dependencies

| Package | Role |
|---|---|
| `react`, `react-dom` 19 | UI |
| `vite` 8, `@vitejs/plugin-react` | Dev server and bundler |
| `tailwindcss` 4, `@tailwindcss/vite` | Styling |
| `typescript` 5.9 | Types (`tsc -b` runs during the build) |
| `@types/w3c-web-serial` | Web Serial API types |
| `vitest` 5 | Tests |

### Usage

1. Press **Refresh**. The browser shows its serial-port picker: choose the USB-RS485 adapter. Ports you have already allowed are listed straight away the next time the page loads.
2. Choose the serial settings (defaults 9600, 8, One, None).
3. Press **Open**. Polling starts straight away.
4. **ONLINE DATA** shows the 16 cells; **TERMINAL** shows the traffic.
5. Press **Close** to stop polling and release the port.

---

## 19. C# to React mapping

```
src/
├── main.tsx                 # React root
├── App.tsx                  # Form1 window: title, TabControl, MessageBox
├── index.css                # Tailwind theme: WinForms fonts (Segoe UI, Consolas) and system colours
├── lib/
│   ├── modbus.ts            # CRC-16, request frames, RxBuffer (frame splitting), hex helpers, exception names
│   ├── serial.ts            # Web Serial transport: open, read loop, write with 500 ms timeout, close
│   ├── bmsMonitor.ts        # Form1 logic: constants, poll timer, frame handling, cell state, log
│   └── bmsMonitor.test.ts   # Tests against a simulated slave
└── components/
    ├── WinControls.tsx      # Label, GroupBox, Button, ComboBox, TextBox with WinForms styling
    ├── TabControl.tsx       # TabControl / TabPage
    ├── OnlineDataTab.tsx    # Port Configuration + Online Parameters (50 px row pitch)
    ├── TerminalTab.tsx      # SEND & RECEIVE DATA log
    └── MessageBox.tsx       # Warning/error dialog
```

| C# (`Form1.cs` / Designer) | React |
|---|---|
| Constants at the top of `Form1` | Exported constants at the top of `src/lib/bmsMonitor.ts` (`BMS_SLAVE_ID`, `POLL_SEQUENCE`, `RESPONSE_TIMEOUT_MS`, …, `TIMER_INTERVAL_MS`) |
| `ComputeCRC16`, `CheckModbusCRC` | `computeCRC16`, `checkModbusCRC` in `modbus.ts` |
| Frame building in `SendReadRequest` | `buildReadRequest` in `modbus.ts` |
| `rxBuffer` + `ExtractFrames` + `ClearRx` | `RxBuffer` class (`push`, `drain`, `clear`) in `modbus.ts` |
| `Hex`, `ExceptionName` | `hex`, `hexN`, `exceptionName` in `modbus.ts` |
| `SerialPort` (open/write/`DataReceived`/close) | `SerialTransport` / `WebSerialProvider` in `serial.ts` |
| `SerialPort.GetPortNames()` | `PortProvider.getPorts()` / `requestPort()` |
| `Form1` state + `Timer1_Tick` + `HandleFrame` + `ApplyBmsRegisters` | `BmsMonitor` class (`tick()`, `log()`, `MonitorState`) in `bmsMonitor.ts` |
| `MessageBox.Show` | `DialogInfo` in state → `MessageBox.tsx` |
| `Color.*` named colours | `Colors` in `bmsMonitor.ts` |
| `cmbBaud` etc. items | `BAUD_RATES`, `DATA_BITS`, `STOP_BITS`, `PARITIES` |
| `Form1.Designer.cs` layout | Absolute-positioned components using the designer coordinates |

---

## 20. Differences forced by the browser

| Desktop app | Browser version |
|---|---|
| `SerialPort.GetPortNames()` lists every COM port | Browsers hide COM names and only show ports the user allowed. **Refresh** opens the picker; ports are named `PORT1 (USB vid:pid)` and so on |
| `SerialPort` replaces bytes that fail the parity check with `0x3F` | Web Serial has no replacement byte, so the `3F` pattern from a parity mismatch won't appear |
| Separate serial thread with a lock | Single event loop; a read loop feeds `RxBuffer` |
| `Environment.TickCount64` | `performance.now()` |
| Native Windows controls | Styled to look like them |

Everything else (sequence, timeouts, frame splitting, colours, messages, layout) should be identical.

---

## 21. Replication checklist

- [ ] Window 1517×881, title `BMS Monitor (Modbus RTU)`, tabs `ONLINE DATA` and `TERMINAL`
- [ ] Port group: labels, combos and buttons at the designer coordinates; correct items and defaults (9600 / 8 / One / None)
- [ ] 16 cell rows at a 50 px pitch; value box 100×23, lamp 17×23, both read-only
- [ ] Terminal: Consolas 9 pt, no wrap, vertical scrollbar, auto-scroll, `SEND _RECEIVE DATA` label
- [ ] Refresh/Open/Close and combo enabled states follow the open/closed state
- [ ] Open dialogs (no port selected, open failure) with the exact text
- [ ] 50 ms tick with steps in the order: pack-lost, junk flush, timeout, gap, send
- [ ] Poll sequence 0x11…0x1A, function 0x04, from 0x1000, counts 55 / 16 / 2
- [ ] Buffer cleared before each send; `Tx:` logged after the write succeeds
- [ ] Length-based splitting; no resync after `unsupported function` or `CRC FAIL`; 100 ms silence flush
- [ ] Reply matching on slave ID **and** `fc & 0x7F == 0x04`
- [ ] Register log in decimal with base address (or 0 if unmatched)
- [ ] Cell colours and priority: disconnected → hi → lo → normal; lamp green when balancing
- [ ] Pack detected / lost (12 s) messages; `ShowNoPack` on lost and close
- [ ] Log format `[HH:mm:ss.fff] text`, uppercase hex; trimmed at 200 000 chars
- [ ] Write failure logs `Tx failed: …. Closing port.` and closes the port
- [ ] `npm test` passes
