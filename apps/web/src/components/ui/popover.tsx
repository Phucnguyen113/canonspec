'use client';

import { useEffect, useId, useRef, useState, type ReactNode } from 'react';

type TriggerProps = {
  'aria-expanded': boolean;
  'aria-controls': string;
  onClick: () => void;
};

/**
 * The one popover every picker and row menu builds on: a trigger, a panel anchored under it,
 * closed by Escape, an outside click, or the content calling `close`. Positioned with plain
 * `absolute` -- every caller sits in a list row, where a portal would buy nothing but a
 * positioning library.
 */
export function Popover({
  trigger,
  children,
  align = 'end',
  className = '',
  panelClassName = 'w-64',
  onOpenChange,
}: {
  trigger: (props: TriggerProps) => ReactNode;
  children: (close: () => void) => ReactNode;
  align?: 'start' | 'end';
  className?: string;
  panelClassName?: string;
  onOpenChange?: (open: boolean) => void;
}) {
  const [open, setOpenState] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const panelId = useId();

  const setOpen = (next: boolean) => {
    setOpenState(next);
    onOpenChange?.(next);
  };

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) {
        setOpenState(false);
        onOpenChange?.(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpenState(false);
        onOpenChange?.(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open, onOpenChange]);

  return (
    <div ref={rootRef} className={`relative ${className}`}>
      {trigger({ 'aria-expanded': open, 'aria-controls': panelId, onClick: () => setOpen(!open) })}
      {open && (
        <div
          id={panelId}
          className={`animate-pop-in absolute top-full z-40 mt-1.5 rounded-lg border border-line bg-surface p-1 shadow-pop ${align === 'end' ? 'right-0 origin-top-right' : 'left-0 origin-top-left'} ${panelClassName}`}
        >
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
}
