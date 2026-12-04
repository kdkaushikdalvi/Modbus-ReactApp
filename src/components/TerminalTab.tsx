// tabPage2 "TERMINAL": label1 and ReceiveBox1 (read-only, multiline, Consolas 9pt,
// vertical scroll bar, no word wrap, anchored on all sides).

import { useEffect, useRef } from 'react';
import type { BmsMonitor } from '../lib/bmsMonitor';

export function TerminalTab({ monitor, visible }: { monitor: BmsMonitor; visible: boolean }) {
  const boxRef = useRef<HTMLTextAreaElement>(null);

  // AppendText always leaves the caret, and the view, at the end.
  useEffect(() => {
    const box = boxRef.current!;
    const show = (text: string) => {
      box.value = text;
      box.scrollTop = box.scrollHeight;
    };
    show(monitor.getLog());
    return monitor.subscribeLog(show);
  }, [monitor]);

  useEffect(() => {
    const box = boxRef.current!;
    if (visible) box.scrollTop = box.scrollHeight;
  }, [visible]);

  return (
    <>
      {/* "SEND & RECEIVE DATA ": WinForms reads '&' as a mnemonic, so the space after it shows underlined. */}
      <span className="absolute top-[8px] left-[71px] whitespace-pre leading-[15px] select-none">
        SEND <span className="underline">&nbsp;</span>RECEIVE DATA{' '}
      </span>
      <textarea
        ref={boxRef}
        readOnly
        wrap="off"
        spellCheck={false}
        aria-label="Send and receive data"
        className="absolute top-[27px] right-[6px] bottom-[6px] left-[6px] m-0 resize-none overflow-x-hidden overflow-y-scroll
          border border-[#7a7a7a] bg-control px-[1px] py-0 font-mono text-[12px] leading-[14px] whitespace-pre text-black outline-none"
      />
    </>
  );
}
