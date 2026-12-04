// Modal equivalent of MessageBox.Show(owner, text, caption, OK, Warning|Error).

import { useEffect, useRef } from 'react';
import type { DialogInfo } from '../lib/bmsMonitor';

function WarningIcon() {
  return (
    <svg viewBox="0 0 32 32" className="h-8 w-8 shrink-0" aria-hidden>
      <path d="M16 2.5 L30.5 28.5 H1.5 Z" fill="#FFC83D" stroke="#C99A1F" strokeWidth="1" strokeLinejoin="round" />
      <rect x="14.6" y="10.5" width="2.8" height="10" rx="1.2" fill="#000" />
      <circle cx="16" cy="24.2" r="1.6" fill="#000" />
    </svg>
  );
}

function ErrorIcon() {
  return (
    <svg viewBox="0 0 32 32" className="h-8 w-8 shrink-0" aria-hidden>
      <circle cx="16" cy="16" r="15" fill="#E81123" stroke="#B50D1B" strokeWidth="1" />
      <path d="M10.5 10.5 L21.5 21.5 M21.5 10.5 L10.5 21.5" stroke="#fff" strokeWidth="2.6" strokeLinecap="round" />
    </svg>
  );
}

export function MessageBox({ dialog, onClose }: { dialog: DialogInfo; onClose: () => void }) {
  const okRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    okRef.current?.focus();
    return () => prev?.focus?.();
  }, []);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center"
      onKeyDown={(e) => {
        if (e.key === 'Escape' || e.key === 'Enter') {
          e.preventDefault();
          onClose();
        } else if (e.key === 'Tab') {
          e.preventDefault(); // the OK button is the only focusable control
        }
      }}
    >
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="msgbox-title"
        aria-describedby="msgbox-text"
        className="min-w-[180px] max-w-[460px] border border-[#8a8a8a] bg-white shadow-[0_8px_24px_rgba(0,0,0,0.28)]"
      >
        {/* Title bar */}
        <div className="flex h-[30px] items-center justify-between pl-[10px] select-none">
          <span id="msgbox-title">{dialog.title}</span>
          <button
            type="button"
            tabIndex={-1}
            aria-label="Close"
            onClick={onClose}
            className="flex h-[30px] w-[46px] items-center justify-center hover:bg-[#e81123] hover:text-white"
          >
            <svg viewBox="0 0 10 10" className="h-[10px] w-[10px]" stroke="currentColor" strokeWidth="1" aria-hidden>
              <path d="M0 0 L10 10 M10 0 L0 10" />
            </svg>
          </button>
        </div>
        {/* Body */}
        <div className="flex items-start gap-[10px] px-[25px] pt-[16px] pb-[28px]">
          {dialog.icon === 'warning' ? <WarningIcon /> : <ErrorIcon />}
          <p id="msgbox-text" className="m-0 pt-[7px] whitespace-pre-line">
            {dialog.text}
          </p>
        </div>
        {/* Button area */}
        <div className="flex justify-end bg-control px-[12px] py-[11px]">
          <button
            ref={okRef}
            type="button"
            onClick={onClose}
            className="h-[26px] w-[88px] rounded-[3px] border border-win-accent bg-[#fdfdfd] text-[12px] hover:bg-[#e5f1fb] active:bg-[#cce4f7]
              outline-none focus-visible:outline-1 focus-visible:outline-offset-[-4px] focus-visible:outline-dotted focus-visible:outline-black"
          >
            OK
          </button>
        </div>
      </div>
    </div>
  );
}
