// Form1: "BMS Monitor (Modbus RTU)", client area 1517 × 881.

import { useEffect, useState, useSyncExternalStore } from 'react';
import { BmsMonitor } from './lib/bmsMonitor';
import { WebSerialProvider } from './lib/serial';
import { TabControl } from './components/TabControl';
import { OnlineDataTab } from './components/OnlineDataTab';
import { TerminalTab } from './components/TerminalTab';
import { MessageBox } from './components/MessageBox';

const monitor = new BmsMonitor({ provider: new WebSerialProvider() });

export default function App() {
  const state = useSyncExternalStore(monitor.subscribe, monitor.getState);
  const [tab, setTab] = useState(0);

  useEffect(() => {
    void monitor.init(); // RefreshPorts() at startup
    const onUnload = () => monitor.dispose(); // OnFormClosing: ClosePort()
    window.addEventListener('pagehide', onUnload);
    return () => window.removeEventListener('pagehide', onUnload);
  }, []);

  return (
    <div className="relative h-full min-h-[881px] w-full min-w-[1517px] bg-control">
      <div inert={state.dialog !== null} className="contents">
        <TabControl
          selected={tab}
          onSelect={setTab}
          pages={[
            { id: 'online', text: 'ONLINE DATA', content: <OnlineDataTab state={state} monitor={monitor} /> },
            { id: 'terminal', text: 'TERMINAL', content: <TerminalTab monitor={monitor} visible={tab === 1} /> },
          ]}
        />
      </div>
      {state.dialog && <MessageBox dialog={state.dialog} onClose={monitor.dismissDialog} />}
    </div>
  );
}
