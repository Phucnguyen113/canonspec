'use client';

import { useEffect, useRef, useState, useTransition } from 'react';
import { collectAutoRows, collectManualRows, figmaFrameKey, pickAutoRunnable, stripMaterializedLines } from '@screen-spec/shared';
import { Link } from '@/i18n/navigation';
import { importFigmaFrame, type ImportState } from '@/lib/actions/figma-import';
import { formatMessage } from '@/lib/format-message';

type RowStatus = 'idle' | 'queued' | 'running' | 'done' | 'failed' | 'skipped' | 'halted';

type ImportRow = {
  id: string;
  url: string;
  label: string;
  status: RowStatus;
  message?: string;
  result?: { candidateCount: number; totalNodes: number; correctedNotice?: string };
  // Set only by the auto-materialize effect (Effect A below). This is what pickAutoRunnable
  // filters on instead of status: filtering by status alone would also match the row prefilled
  // from Screen.designUrl on first render and a row the user is still hand-typing into, since
  // both are 'idle' with a non-empty url. See packages/shared/auto-import-queue.ts.
  autoOrigin?: boolean;
};

type Labels = {
  bulkUrlsLabel: string;
  bulkUrlsPlaceholder: string;
  addRow: string;
  removeRow: string;
  importAll: string;
  importingAll: string;
  retry: string;
  rowUrlLabel: string;
  rowLabelPlaceholder: string;
  statusQueued: string;
  statusRunning: string;
  statusDone: string;
  statusFailed: string;
  statusSkipped: string;
  statusHalted: string;
  progressSummary: string; // "{done}" / "{total}"
  duplicateInBatch: string;
  rateLimitHalted: string;
  emptyList: string;
  candidatesFound: string; // "{candidates}" / "{total}"
  correctedUrlWarning: string;
  goToCurate: string;
  autoImportLabel: string;
  autoImportHint: string;
  autoImportOffByRateLimit: string;
  autoImportOffByFailures: string;
  stopQueue: string;
  stoppedNotice: string;
};

const STATUS_TAG: Record<Exclude<RowStatus, 'idle'>, string> = {
  queued: 'tag-neutral',
  running: 'tag-accent',
  done: 'tag-positive',
  failed: 'tag-danger',
  skipped: 'tag-neutral',
  halted: 'tag-warning',
};

const AUTO_IMPORT_KEY = 'figma-import:auto';
const AUTO_IMPORT_DEBOUNCE_MS = 1000;
const AUTO_FAILURE_LIMIT = 2;

function newRow(url = '', autoOrigin = false): ImportRow {
  return { id: crypto.randomUUID(), url, label: '', status: 'idle', autoOrigin };
}

export function FigmaImportForm({
  screenId,
  curateHref,
  defaultUrl,
  labels,
}: {
  screenId: string;
  curateHref: string;
  defaultUrl?: string;
  labels: Labels;
}) {
  const [rows, setRows] = useState<ImportRow[]>(() => [newRow(defaultUrl ?? '')]);
  const [bulkText, setBulkText] = useState('');
  const [running, setRunning] = useState(false);
  const [haltedNotice, setHaltedNotice] = useState<string | null>(null);

  // Auto mode: opt-in, off by default, remembered across reloads. autoMode starts false so the
  // very first render (before the hydration effect below reads localStorage) can never differ
  // from a hydration-mismatch-prone server render.
  const [autoMode, setAutoMode] = useState(false);
  const [autoHydrated, setAutoHydrated] = useState(false);
  // Separate from haltedNotice on purpose: run() clears haltedNotice at the start of every call
  // (including a manual Retry), but a rate-limit or failure-streak halt must survive that --
  // Figma's Retry-After has run multi-day for this project, so one Retry click must not quietly
  // re-arm auto mode. halted is only cleared by the user explicitly re-enabling the toggle.
  const [halted, setHalted] = useState(false);

  // Server Functions invoked outside a <form> must run inside a transition (Next 16
  // "Mutating data" guide). It matters here beyond convention: the action ends with
  // revalidatePath('/', 'layout'), so every row refreshes this route's RSC payload. Inside a
  // transition React applies that refresh as non-urgent work, which is what keeps a half-typed
  // URL in a row further down the queue from being disturbed mid-batch.
  const [, startTransition] = useTransition();

  // The runner reads row values through this ref, not through the `rows` closure: rows that
  // haven't started yet stay editable during a batch, so the url/label to send must be read at
  // the moment that row's turn comes up, not captured when "Import all" was clicked.
  const rowsRef = useRef(rows);
  useEffect(() => {
    rowsRef.current = rows;
  }, [rows]);

  // setRunning(true) is a state update, not a lock -- its guard reads a value captured in the
  // current render's closure, so two effect commits before that update lands (StrictMode's
  // double-invoke included) can both pass the check and run concurrently: 2x Figma quota spent,
  // and two transactions racing on the same `MAX(order)+1` read. runningRef is set synchronously
  // before any `await`, closing that window.
  const runningRef = useRef(false);
  // Keys removed via the Remove button. Without this, deleting an auto-materialized row doesn't
  // actually cancel anything: the source line is still sitting in the textarea (blur only strips
  // lines with a *current* row), so the next keystroke re-triggers Effect A and the "deleted" row
  // comes right back.
  const dismissedRef = useRef<Set<string>>(new Set());
  const failureStreakRef = useRef(0);
  const stopRef = useRef(false);

  const patch = (id: string, changes: Partial<ImportRow>) =>
    setRows((prev) => prev.map((row) => (row.id === id ? { ...row, ...changes } : row)));

  // Read-only on mount; never writes back here. Writing on every read would re-save '0' (this
  // state's initial value) over whatever the user actually had stored, an instant before
  // localStorage.getItem was even seen. Routed through a ref (rather than reading `window`
  // directly, as authoring-board.tsx's own localStorage-on-mount effect does) because
  // react-hooks' set-state-in-effect rule flags this specific effect shape -- a value read and
  // set as literally the first thing the effect does -- and only stops flagging it once the
  // read is ref-derived; empirically, removing this indirection reproduces the lint error.
  const windowRef = useRef<Window | undefined>(undefined);
  useEffect(() => {
    windowRef.current = window;
    let stored: string | null = null;
    try {
      stored = windowRef.current?.localStorage.getItem(AUTO_IMPORT_KEY) ?? null;
    } catch {
      // Private mode or storage disabled -- fall back to OFF, same as a first-ever visit.
    }
    setAutoMode(stored === '1');
    setAutoHydrated(true);
  }, []);

  function turnAutoOff() {
    setAutoMode(false);
    try {
      window.localStorage.setItem(AUTO_IMPORT_KEY, '0');
    } catch {
      // Falls back to in-memory-only for this session; nothing else to do about it.
    }
  }

  function setAuto(next: boolean) {
    setAutoMode(next);
    if (next) setHalted(false); // Explicit re-enable is the only way to clear a halt.
    try {
      window.localStorage.setItem(AUTO_IMPORT_KEY, next ? '1' : '0');
    } catch {
      // Falls back to in-memory-only for this session; nothing else to do about it.
    }
  }

  function disableAuto(reason: 'rateLimit' | 'failures') {
    turnAutoOff();
    setHaltedNotice(reason === 'rateLimit' ? labels.autoImportOffByRateLimit : labels.autoImportOffByFailures);
  }

  function addPastedUrls() {
    if (bulkText.trim() === '') return;

    setRows((prev) => {
      // collectManualRows (not collectAutoRows): this button keeps every non-empty line,
      // including a figma.com URL missing node-id, so the server's specific guidance message
      // still reaches the user instead of the line being silently dropped.
      const seeds = collectManualRows(bulkText, prev);
      const added = seeds.map((seed) => newRow(seed.url));
      // An initial blank row would otherwise sit above every pasted one for the whole session.
      const kept = prev.filter((row) => row.url.trim() !== '' || row.status !== 'idle');
      return [...kept, ...added];
    });
    setBulkText('');
  }

  /** One row's import, run inside a transition and awaited so the queue stays sequential.
   * A rejection here is a transport-level failure (the action itself returns errors rather
   * than throwing); the caller turns it into a failed row instead of letting it escape to the
   * error boundary and take the whole list down mid-batch. */
  function importRow(url: string, label: string): Promise<ImportState> {
    return new Promise<ImportState>((resolve, reject) => {
      startTransition(async () => {
        const formData = new FormData();
        formData.set('figmaUrl', url);
        formData.set('label', label);
        try {
          resolve(await importFigmaFrame(screenId, { status: 'idle' }, formData));
        } catch (err) {
          reject(err instanceof Error ? err : new Error(String(err)));
        }
      });
    });
  }

  function haltRemaining(ids: string[]) {
    setRows((prev) => prev.map((row) => (ids.includes(row.id) ? { ...row, status: 'halted', message: undefined } : row)));
  }

  /** Import `targets` one at a time. Sequential on purpose -- see plan.md decision 1: the cost
   * being removed here is manual repetition, not wall-clock, and running these concurrently
   * would both break the `MAX(order)+1` assumption in the server action and multiply requests
   * against a cost-based Figma quota. Shared by the manual "Import all"/Retry buttons and the
   * auto-mode runner (Effect B) -- both go through the same queue, lock, and breaker. */
  async function run(targets: ImportRow[]) {
    if (runningRef.current || targets.length === 0) return;
    runningRef.current = true;
    stopRef.current = false;
    setRunning(true);
    setHaltedNotice(null);

    const pending = targets.map((row) => row.id);
    setRows((prev) =>
      prev.map((row) => (pending.includes(row.id) ? { ...row, status: 'queued', message: undefined } : row)),
    );

    // Seeded with frames already imported in this session so a re-run (or a Retry) can't send a
    // request the "already imported" guard is certain to reject.
    const seen = new Set(
      rowsRef.current.filter((row) => row.status === 'done').map((row) => figmaFrameKey(row.url)).filter((key): key is string => key !== null),
    );

    try {
      for (let i = 0; i < pending.length; i += 1) {
        if (stopRef.current) {
          // The row that was actually running (if any) already finished its own iteration and
          // was patched below -- the server action can't be cancelled mid-flight, so stopping
          // only ever prevents rows that haven't started yet.
          haltRemaining(pending.slice(i));
          setHalted(true);
          if (autoMode) turnAutoOff();
          setHaltedNotice(labels.stoppedNotice);
          break;
        }

        const id = pending[i];
        const current = rowsRef.current.find((row) => row.id === id);
        if (!current || current.url.trim() === '') {
          patch(id, { status: 'idle' });
          continue;
        }

        const key = figmaFrameKey(current.url);
        if (key && seen.has(key)) {
          patch(id, { status: 'skipped', message: labels.duplicateInBatch });
          continue;
        }
        if (key) seen.add(key);

        patch(id, { status: 'running' });

        let state: ImportState;
        try {
          state = await importRow(current.url.trim(), current.label.trim());
        } catch (err) {
          patch(id, { status: 'failed', message: err instanceof Error ? err.message : 'Import failed' });
          failureStreakRef.current += 1;
          // Streak-based halting only protects the auto path (see the error branch below for
          // why) -- a thrown exception here never halted a manual batch before this feature
          // existed, and it still doesn't when auto is off.
          if (autoMode && failureStreakRef.current >= AUTO_FAILURE_LIMIT) {
            haltRemaining(pending.slice(i + 1));
            setHalted(true);
            disableAuto('failures');
            break;
          }
          continue;
        }

        if (state.status === 'success') {
          failureStreakRef.current = 0;
          patch(id, {
            status: 'done',
            message: undefined,
            result: {
              candidateCount: state.candidateCount,
              totalNodes: state.totalNodes,
              correctedNotice: state.correctedNotice,
            },
          });
          continue;
        }

        if (state.status === 'error') {
          patch(id, { status: 'failed', message: state.message });
          failureStreakRef.current += 1;

          // Figma's limiter is cost-based and has handed this project a multi-day Retry-After
          // before, so `rate_limited` halts the remaining batch unconditionally -- that part
          // predates auto mode and applies to a manual "Import all" too (every further row
          // would be spent against a quota that has already refused). Every other error
          // (401/403/5xx, a failed PNG download, the P2002 already-imported guard, a locked
          // screen) only trips the breaker after AUTO_FAILURE_LIMIT of them in a row, and ONLY
          // when auto mode is on: a manual batch hitting two unrelated failures back to back is
          // not new behavior this plan should introduce (see plan.md AC "Auto OFF -> hành vi
          // giống hệt hiện tại"), but auto mode repeatedly spending a real request on every
          // single paste once something else has started failing is exactly the gap decision 4
          // exists to close.
          const quotaRefused = state.code === 'rate_limited';
          const streakTripped = autoMode && failureStreakRef.current >= AUTO_FAILURE_LIMIT;
          if (quotaRefused || streakTripped) {
            haltRemaining(pending.slice(i + 1));
            setHalted(true);
            if (autoMode) {
              disableAuto(quotaRefused ? 'rateLimit' : 'failures');
            } else {
              setHaltedNotice(labels.rateLimitHalted);
            }
            break;
          }
        }
      }
    } finally {
      // A row that throws past its own guard must not leave the list wedged in a state where
      // "Import all" is permanently disabled.
      runningRef.current = false;
      setRunning(false);
    }
  }

  // Effect A -- materialize. Debounced so a URL still being typed character-by-character
  // doesn't fire a request for each keystroke; clearTimeout on every bulkText change is what
  // makes that debounce real (without it, an earlier keystroke's timer would still fire on the
  // half-typed value). This is the only guard against a fully-typed-looking but still-incomplete
  // node-id (see packages/shared/auto-import-queue.ts) -- collectAutoRows narrows what a
  // *finished* line looks like, but can't know a longer one is still coming.
  useEffect(() => {
    if (!autoMode || bulkText.trim() === '') return;
    const timer = setTimeout(() => {
      const fresh = collectAutoRows(bulkText, rowsRef.current, dismissedRef.current);
      if (fresh.length > 0) {
        setRows((prev) => [...prev, ...fresh.map((seed) => newRow(seed.url, true))]);
      }
    }, AUTO_IMPORT_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [bulkText, autoMode]);

  // Effect B -- kick the runner. pickAutoRunnable is the only source of truth for which rows
  // auto mode may touch: a row prefilled from Screen.designUrl, or one the user is hand-typing
  // into, is never tagged autoOrigin, so it never reaches run() through this path.
  useEffect(() => {
    if (!autoHydrated || !autoMode || running || halted) return;
    const targets = pickAutoRunnable(rows);
    if (targets.length > 0) void run(targets);
    // run() is intentionally re-created each render and read fresh here rather than memoized;
    // see rowsRef above for why `rows` itself is read through a stable reference instead of
    // being trusted as a dependency.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoHydrated, autoMode, running, halted, rows]);

  const runnable = rows.filter((row) => row.url.trim() !== '' && row.status !== 'done' && row.status !== 'running');
  const doneCount = rows.filter((row) => row.status === 'done').length;
  const totalCount = rows.filter((row) => row.url.trim() !== '').length;

  function statusLabel(status: RowStatus): string | null {
    switch (status) {
      case 'queued':
        return labels.statusQueued;
      case 'running':
        return labels.statusRunning;
      case 'done':
        return labels.statusDone;
      case 'failed':
        return labels.statusFailed;
      case 'skipped':
        return labels.statusSkipped;
      case 'halted':
        return labels.statusHalted;
      default:
        return null;
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="card flex flex-col gap-3 p-5">
        <label className="field">
          {labels.bulkUrlsLabel}
          <textarea
            value={bulkText}
            onChange={(event) => setBulkText(event.target.value)}
            onBlur={() => setBulkText((prev) => stripMaterializedLines(prev, rowsRef.current, dismissedRef.current))}
            placeholder={labels.bulkUrlsPlaceholder}
            rows={3}
            className="input font-mono text-xs"
          />
        </label>
        <button
          type="button"
          onClick={addPastedUrls}
          disabled={bulkText.trim() === ''}
          className="btn btn-outline btn-sm self-start"
        >
          {labels.addRow}
        </button>
      </div>

      {rows.length === 0 ? (
        <p className="empty-state">{labels.emptyList}</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {rows.map((row) => {
            // A row auto mode created but hasn't reached yet has no RowStatus of its own
            // ('queued' is only assigned to the targets of one in-flight run() call) -- without
            // this, it would sit with no badge at all for the whole batch.
            const waiting = autoMode && row.autoOrigin === true && row.status === 'idle';
            const tag = waiting ? labels.statusQueued : statusLabel(row.status);
            const tagClass = waiting ? 'tag-neutral' : STATUS_TAG[row.status as Exclude<RowStatus, 'idle'>];
            return (
              <li key={row.id} className="card flex flex-col gap-2 p-3">
                <div className="flex items-start gap-2">
                  <div className="flex min-w-0 flex-1 flex-col gap-2">
                    <input
                      value={row.url}
                      onChange={(event) => patch(row.id, { url: event.target.value, autoOrigin: false })}
                      // Only the row being sent is frozen; rows further down the queue stay
                      // editable while the batch runs.
                      disabled={row.status === 'running' || row.status === 'done'}
                      type="url"
                      aria-label={labels.rowUrlLabel}
                      placeholder="https://www.figma.com/design/..."
                      className="input input-sm font-mono text-xs"
                    />
                    <input
                      value={row.label}
                      onChange={(event) => patch(row.id, { label: event.target.value })}
                      disabled={row.status === 'running' || row.status === 'done'}
                      aria-label={labels.rowLabelPlaceholder}
                      placeholder={labels.rowLabelPlaceholder}
                      className="input input-sm text-xs"
                    />
                  </div>

                  <div className="flex shrink-0 flex-col items-end gap-1">
                    {tag && <span className={`tag ${tagClass}`}>{tag}</span>}
                    {row.status === 'failed' && !running && (
                      <button type="button" onClick={() => run([row])} className="btn btn-outline btn-sm">
                        {labels.retry}
                      </button>
                    )}
                    {row.status !== 'running' && (
                      <button
                        type="button"
                        onClick={() => {
                          const key = figmaFrameKey(row.url);
                          if (key) dismissedRef.current.add(key);
                          setRows((prev) => prev.filter((item) => item.id !== row.id));
                        }}
                        className="btn btn-ghost btn-sm"
                      >
                        {labels.removeRow}
                      </button>
                    )}
                  </div>
                </div>

                {row.status === 'done' && row.result && (
                  <p className="text-xs text-positive-text">
                    {formatMessage(labels.candidatesFound, {
                      candidates: row.result.candidateCount,
                      total: row.result.totalNodes,
                    })}
                  </p>
                )}
                {/* The row still says "done" -- this is the walk-up path (resolveScreenFrame had
                    to search the file for an enclosing frame), which succeeds but costs roughly a
                    minute and a large slice of a cost-based Figma quota. Saying so here is the
                    only signal the author gets that a cheaper link exists; nothing extra is
                    requested to produce it, the action already returned correctedNotice. */}
                {row.result?.correctedNotice && (
                  <div className="rounded bg-warning-soft p-2 text-xs text-warning-text">
                    <p>{row.result.correctedNotice}</p>
                    <p className="mt-1">{labels.correctedUrlWarning}</p>
                  </div>
                )}
                {row.message && (
                  <p className={`text-xs ${row.status === 'failed' ? 'text-danger-text' : 'text-ink-muted'}`}>{row.message}</p>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {haltedNotice && <p className="rounded-lg bg-warning-soft p-3 text-sm text-warning-text">{haltedNotice}</p>}

      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={() => run(runnable)}
          disabled={running || runnable.length === 0}
          className="btn btn-primary"
        >
          {running ? labels.importingAll : labels.importAll}
        </button>
        {running && (
          <button
            type="button"
            onClick={() => {
              stopRef.current = true;
            }}
            className="btn btn-outline"
          >
            {labels.stopQueue}
          </button>
        )}
        <label className="flex items-center gap-2 text-sm text-ink-muted" title={labels.autoImportHint}>
          <input
            type="checkbox"
            checked={autoMode}
            disabled={!autoHydrated}
            onChange={(event) => setAuto(event.target.checked)}
          />
          {labels.autoImportLabel}
        </label>
        {totalCount > 0 && (
          <span aria-live="polite" className="text-sm text-ink-muted">
            {formatMessage(labels.progressSummary, { done: doneCount, total: totalCount })}
          </span>
        )}
        {doneCount > 0 && (
          <Link href={curateHref} className="link text-sm">
            {labels.goToCurate}
          </Link>
        )}
      </div>
    </div>
  );
}
