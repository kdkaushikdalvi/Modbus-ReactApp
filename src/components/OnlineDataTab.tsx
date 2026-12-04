// tabPage1 "ONLINE DATA": groupBox1 (Port Configuration) and groupBox2 (Online Parameters).

import {
  BAUD_RATES,
  CELL_COUNT_MAX,
  DATA_BITS,
  PARITIES,
  STOP_BITS,
  type BmsMonitor,
  type MonitorState,
} from '../lib/bmsMonitor';
import { WinButton, WinComboBox, WinGroupBox, WinLabel, WinTextBox } from './WinControls';

const ROW_PITCH = 50;
const cells = Array.from({ length: CELL_COUNT_MAX }, (_, i) => i);

export function OnlineDataTab({ state, monitor }: { state: MonitorState; monitor: BmsMonitor }) {
  const open = state.isOpen;

  return (
    <>
      <WinGroupBox x={8} y={15} w={339} h={339} text="Port Configuration">
        <WinLabel x={44} y={30}>COM Port</WinLabel>
        <WinLabel x={44} y={70}>Baud Rate</WinLabel>
        <WinLabel x={44} y={110}>Data Bits </WinLabel>
        <WinLabel x={44} y={150}>Stop Bits </WinLabel>
        <WinLabel x={44} y={190}>Parity Bits</WinLabel>

        <WinComboBox x={153} y={22} label="COM Port" items={state.ports} value={state.port}
          disabled={open} onChange={monitor.selectPort} />
        <WinComboBox x={153} y={62} label="Baud Rate" items={BAUD_RATES} value={state.baud}
          disabled={open} onChange={monitor.selectBaud} />
        <WinComboBox x={153} y={102} label="Data Bits" items={DATA_BITS} value={state.dataBits}
          disabled={open} onChange={monitor.selectDataBits} />
        <WinComboBox x={153} y={142} label="Stop Bits" items={STOP_BITS} value={state.stopBits}
          disabled={open} onChange={monitor.selectStopBits} />
        <WinComboBox x={153} y={182} label="Parity Bits" items={PARITIES} value={state.parity}
          disabled={open} onChange={monitor.selectParity} />

        <WinButton x={25} y={270} disabled={open} onClick={monitor.refreshClick}>Refresh</WinButton>
        <WinButton x={127} y={270} disabled={open} onClick={monitor.openClick}>Open</WinButton>
        <WinButton x={230} y={270} disabled={!open} onClick={monitor.closeClick}>Close</WinButton>
      </WinGroupBox>

      <WinGroupBox x={353} y={15} w={1148} h={820} text="Online Parameters ">
        {cells.map((i) => {
          const n = i + 1;
          const dy = i * ROW_PITCH;
          return (
            <div key={n}>
              <WinLabel x={45} y={38 + dy}>{`Cell ${n} voltage (mV)`}</WinLabel>
              <WinTextBox x={192} y={30 + dy} w={100} label={`Cell ${n} voltage (mV)`}
                value={state.cells[i].text} color={state.cells[i].color} />
              <WinTextBox x={408} y={32 + dy} w={17} label={`Cell ${n} balancing`}
                color={state.lamps[i]} />
              <WinLabel x={449} y={38 + dy}>{`Cell ${n} Bal status`}</WinLabel>
            </div>
          );
        })}
      </WinGroupBox>
    </>
  );
}
