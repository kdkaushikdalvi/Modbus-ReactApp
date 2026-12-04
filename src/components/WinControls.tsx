// Small React equivalents of the WinForms controls used by Form1, positioned
// absolutely with the designer's Location/Size values (in pixels at 96 DPI).

import type { CSSProperties, ReactNode } from 'react';

interface Box {
  x: number;
  y: number;
  w?: number;
  h?: number;
}

const boxStyle = ({ x, y, w, h }: Box): CSSProperties => ({ left: x, top: y, width: w, height: h });

/** System.Windows.Forms.Label (AutoSize). */
export function WinLabel({ x, y, children }: Box & { children: ReactNode }) {
  return (
    <span className="absolute whitespace-pre leading-[15px] select-none" style={boxStyle({ x, y })}>
      {children}
    </span>
  );
}

/** System.Windows.Forms.GroupBox: children are positioned relative to the box. */
export function WinGroupBox({ x, y, w, h, text, children }: Required<Box> & { text: string; children: ReactNode }) {
  return (
    <div className="absolute" style={boxStyle({ x, y, w, h })}>
      <div className="absolute inset-x-0 top-[7px] bottom-0 border border-win-border" />
      <span className="absolute left-[6px] top-0 whitespace-pre bg-white px-[2px] leading-[15px] select-none">
        {text}
      </span>
      {children}
    </div>
  );
}

/** System.Windows.Forms.Button (75 × 23). */
export function WinButton({
  x,
  y,
  w = 75,
  h = 23,
  disabled,
  onClick,
  children,
}: Box & { disabled?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      style={boxStyle({ x, y, w, h })}
      className="absolute rounded-[3px] border border-[#d0d0d0] border-b-[#a8a8a8] bg-[#fdfdfd] p-0 text-[12px] leading-none text-black
        hover:bg-[#f5f5f5] active:border-b-[#d0d0d0] active:bg-[#ebebeb] active:text-[#5d5d5d]
        focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-win-accent
        disabled:border-[#e5e5e5] disabled:bg-[#f5f5f5] disabled:text-win-gray"
    >
      {children}
    </button>
  );
}

/** System.Windows.Forms.ComboBox with DropDownStyle = DropDownList (121 × 23). */
export function WinComboBox<T extends string>({
  x,
  y,
  w = 121,
  h = 23,
  items,
  value,
  disabled,
  onChange,
  label,
}: Box & {
  items: readonly T[];
  value: T | null;
  disabled?: boolean;
  onChange: (v: T) => void;
  label: string;
}) {
  return (
    <div className="absolute" style={boxStyle({ x, y, w, h })}>
      <select
        aria-label={label}
        disabled={disabled}
        value={value ?? ''}
        onChange={(e) => onChange(e.target.value as T)}
        className="peer h-full w-full appearance-none rounded-[3px] border border-[#d0d0d0] border-b-[#a8a8a8] bg-white py-0 pr-[22px] pl-[3px]
          text-[12px] text-black outline-none
          hover:bg-[#fafafa] focus-visible:border-b-2 focus-visible:border-b-win-accent
          disabled:border-[#e5e5e5] disabled:bg-[#fafafa] disabled:text-win-gray"
      >
        {value === null && <option value="" hidden />}
        {items.map((item) => (
          <option key={item} value={item}>
            {item}
          </option>
        ))}
      </select>
      <svg
        aria-hidden
        viewBox="0 0 10 6"
        className="pointer-events-none absolute top-[9px] right-[7px] h-[6px] w-[10px] stroke-[#606060] peer-disabled:stroke-[#c0c0c0]"
        fill="none"
        strokeWidth="1"
      >
        <path d="M0.5 0.5 L5 5 L9.5 0.5" />
      </svg>
    </div>
  );
}

/** Read-only System.Windows.Forms.TextBox used for the cell values and balancing lamps. */
export function WinTextBox({
  x,
  y,
  w,
  h = 23,
  value = '',
  color,
  label,
}: Box & { value?: string; color: string; label: string }) {
  return (
    <input
      readOnly
      tabIndex={-1}
      aria-label={label}
      value={value}
      style={{ ...boxStyle({ x, y, w, h }), backgroundColor: color }}
      className="absolute rounded-[3px] border border-[#d0d0d0] border-b-[#8a8a8a] px-[2px] py-0 text-[12px] leading-none text-black outline-none"
    />
  );
}
