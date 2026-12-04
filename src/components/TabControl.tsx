// System.Windows.Forms.TabControl. Both pages stay mounted (as in WinForms);
// only the selected one is shown.

import { useRef, type KeyboardEvent, type ReactNode } from 'react';

export interface TabPageDef {
  id: string;
  text: string;
  content: ReactNode;
}

export function TabControl({
  pages,
  selected,
  onSelect,
}: {
  pages: TabPageDef[];
  selected: number;
  onSelect: (index: number) => void;
}) {
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);

  const move = (index: number) => {
    const next = (index + pages.length) % pages.length;
    onSelect(next);
    tabRefs.current[next]?.focus();
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') move(selected + 1);
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') move(selected - 1);
    else if (e.key === 'Home') move(0);
    else if (e.key === 'End') move(pages.length - 1);
    else return;
    e.preventDefault();
  };

  return (
    // Anchored on all sides: tabControl1 is 1517 × 869 in a 1517 × 881 client area.
    <div className="absolute inset-x-0 top-0 bottom-[12px]">
      {/* Tab strip */}
      <div role="tablist" className="absolute top-0 left-[2px] z-10 flex h-[22px] items-end" onKeyDown={onKeyDown}>
        {pages.map((p, i) => {
          const active = i === selected;
          return (
            <button
              key={p.id}
              ref={(el) => {
                tabRefs.current[i] = el;
              }}
              role="tab"
              id={`tab-${p.id}`}
              aria-selected={active}
              aria-controls={`page-${p.id}`}
              tabIndex={active ? 0 : -1}
              onMouseDown={() => onSelect(i)}
              onClick={() => onSelect(i)}
              className={
                'relative -mr-px border border-[#d9d9d9] px-[6px] text-[12px] leading-none whitespace-pre text-black select-none outline-none ' +
                (active
                  ? '-mx-[2px] h-[22px] border-b-white bg-white px-[8px] pb-[2px] focus-visible:[&>span]:outline-1 focus-visible:[&>span]:outline-dotted focus-visible:[&>span]:outline-black'
                  : 'h-[20px] border-b-0 bg-control hover:bg-[#e5f1fb]')
              }
            >
              <span className="px-px">{p.text}</span>
            </button>
          );
        })}
      </div>

      {/* Page frame; the page itself sits at (4, 24) and is 8 px narrower and 28 px shorter than the control */}
      <div className="absolute inset-x-[2px] top-[21px] bottom-[2px] border border-[#d9d9d9] bg-white">
        {pages.map((p, i) => (
          <div
            key={p.id}
            role="tabpanel"
            id={`page-${p.id}`}
            aria-labelledby={`tab-${p.id}`}
            hidden={i !== selected}
            className="absolute inset-x-[1px] top-[2px] bottom-[1px] overflow-hidden bg-white"
          >
            {p.content}
          </div>
        ))}
      </div>
    </div>
  );
}
