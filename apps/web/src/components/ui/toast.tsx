'use client';

import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';

type Tone = 'success' | 'error' | 'info';
type Toast = { id: number; message: string; tone: Tone; action?: { label: string; onClick: () => void } };
type Show = (message: string, options?: { tone?: Tone; action?: Toast['action'] }) => void;

const ToastContext = createContext<Show>(() => {});

/**
 * Feedback for saves that happen in place. Most list edits (a role, a lead, a member) save the
 * moment they are clicked, and before this nothing said whether they had -- the only signal was
 * a red line at the top of the section when one failed.
 */
export function ToastProvider({ children }: { children: ReactNode }) {
  const t = useTranslations('Common');
  const [toasts, setToasts] = useState<Toast[]>([]);
  const seq = useRef(0);

  const dismiss = useCallback((id: number) => setToasts((prev) => prev.filter((toast) => toast.id !== id)), []);

  const show = useCallback<Show>(
    (message, options) => {
      const id = ++seq.current;
      const toast: Toast = { id, message, tone: options?.tone ?? 'success', action: options?.action };
      // Newest last, at most three: a burst of saves should not stack into a column.
      setToasts((prev) => [...prev.slice(-2), toast]);
      // Errors and undo offers stay longer: they ask the reader to read or act.
      setTimeout(() => dismiss(id), toast.tone === 'error' || toast.action ? 7000 : toast.tone === 'info' ? 4000 : 3000);
    },
    [dismiss],
  );

  return (
    <ToastContext.Provider value={show}>
      {children}
      <div aria-live="polite" className="pointer-events-none fixed right-4 bottom-4 z-[60] flex w-[min(24rem,calc(100vw-2rem))] flex-col gap-2">
        {toasts.map((toast) => (
          <div
            key={toast.id}
            role={toast.tone === 'error' ? 'alert' : 'status'}
            className="animate-pop-in pointer-events-auto flex origin-bottom-right items-center gap-3 rounded-lg border border-line bg-surface px-3.5 py-2.5 text-sm shadow-pop"
          >
            <span aria-hidden className={`h-2 w-2 shrink-0 rounded-full ${toast.tone === 'error' ? 'bg-danger-text' : toast.tone === 'info' ? 'bg-accent-text' : 'bg-positive-text'}`} />
            <span className="min-w-0 flex-1">{toast.message}</span>
            {toast.action && (
              <button
                type="button"
                className="link text-sm"
                onClick={() => {
                  toast.action!.onClick();
                  dismiss(toast.id);
                }}
              >
                {toast.action.label}
              </button>
            )}
            <button type="button" aria-label={t('close')} className="text-ink-faint hover:text-ink" onClick={() => dismiss(toast.id)}>
              <svg viewBox="0 0 16 16" aria-hidden className="h-3.5 w-3.5" fill="none">
                <path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
              </svg>
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export const useToast = () => useContext(ToastContext);
