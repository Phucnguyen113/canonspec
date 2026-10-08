// Plugin UI (iframe): settings, the file overview with per-frame sync status, and pushing the
// current selection. Owns every network call; asks the main thread for trees and PNGs.
import { compareFrameHashes, type FrameHashes, type PluginFrameNode } from '@screen-spec/shared/frame-hash';
import {
  PLUGIN_MAX_IMAGE_BYTES,
  type PluginDesignSummary,
  type PluginMe,
  type PluginProject,
  type PluginScreen,
} from '@screen-spec/shared/plugin-api';
import { formatPluginVersion } from '@screen-spec/shared/plugin-version';
import { createElement, render as renderDom, type ComponentChild, type VNode } from 'preact';
import { ApiError, createApi, type PluginApi } from './api';
import { formatPreview, friendlyError, isCurrentLoad, keepsStatus, newScreenDefaults, pickProjectId, planUpdate, STATUS_LABEL, updateNotice, type DesignStatus } from './logic';
import type { FrameRead, MainToUi, PluginSettings, SelectedFrame, UiToMain } from './messages';

declare const __DEFAULT_SERVER__: string;
declare const __PLUGIN_VERSION__: string;
declare const __PLUGIN_BUILD_ID__: string;

/** This build, stamped in by scripts/build.mjs. */
const RUNNING = { version: __PLUGIN_VERSION__, buildId: __PLUGIN_BUILD_ID__ };

interface DesignRow extends PluginDesignSummary {
  status: DesignStatus;
  tree: PluginFrameNode | null;
  checked: boolean;
  previewText?: string;
  awaitingConfirm?: boolean;
  error?: string;
  busy?: boolean;
}

interface NewRow {
  frame: SelectedFrame;
  /** 'new' or an existing screen id. */
  target: string;
  code: string;
  name: string;
  codeError?: boolean;
  error?: string;
  busy?: boolean;
}

const app = document.getElementById('app')!;

const state = {
  view: 'loading' as 'loading' | 'setup' | 'main',
  settings: null as PluginSettings | null,
  fileKey: null as string | null,
  api: null as PluginApi | null,
  me: null as PluginMe | null,
  projects: [] as PluginProject[],
  projectId: '',
  screens: [] as PluginScreen[],
  designs: [] as DesignRow[],
  selection: [] as SelectedFrame[],
  skipped: 0,
  newRows: new Map<string, NewRow>(),
  /** Success notes per design id, kept across reloads of the overview. */
  notes: new Map<string, string>(),
  banner: '',
  /** Set when the server offers a different plugin build than this one. */
  updateNote: null as string | null,
  setupError: '',
  /** Row objects live across reloads (keyed by design id) so async flows started before a reload
   * keep writing to the row that is rendered. */
  rows: new Map<string, DesignRow>(),
  /** Bumped by every loadProject; results of an older load are dropped. */
  loadGen: 0,
  /** Set on 401/403 so loops stop calling the server; cleared by a successful connect. */
  authStopped: false,
  batchRunning: false,
};

const REQUEST_TIMEOUT_MS = 120_000;

// ---- main-thread bridge ----------------------------------------------------------------------

function send(msg: UiToMain): void {
  parent.postMessage({ pluginMessage: msg }, '*');
}

let seq = 0;
const pending = new Map<string, (msg: MainToUi) => void>();

function request(build: (requestId: string) => UiToMain): Promise<MainToUi> {
  const requestId = String(++seq);
  return new Promise((resolve) => {
    // If the main thread never answers, fail the request instead of leaving the UI waiting.
    const timer = setTimeout(() => {
      pending.delete(requestId);
      resolve({ type: 'frame-read', requestId, tree: null, image: null, error: 'Figma did not answer in time. Try again.' });
    }, REQUEST_TIMEOUT_MS);
    pending.set(requestId, (msg) => {
      clearTimeout(timer);
      resolve(msg);
    });
    send(build(requestId));
  });
}

async function readFrame(frameNodeId: string, withImage: boolean): Promise<FrameRead> {
  return (await request((requestId) => ({ type: 'read-frame', requestId, frameNodeId, withImage }))) as FrameRead;
}

/** Resolves once the main thread has answered for every frame; the per-frame answers arrive
 * before that as `frame-checked` messages and are applied by `onFrameChecked`. */
async function checkFrames(frameNodeIds: string[], checkId: string): Promise<void> {
  await request((requestId) => ({ type: 'check-frames', requestId, checkId, frameNodeIds }));
}

window.onmessage = (event: MessageEvent) => {
  const msg = (event.data as { pluginMessage?: MainToUi } | null)?.pluginMessage;
  if (!msg) return;
  if ('requestId' in msg) {
    const done = pending.get(msg.requestId);
    pending.delete(msg.requestId);
    done?.(msg);
    return;
  }
  if (msg.type === 'settings') void onSettings(msg.settings, msg.fileKey);
  else if (msg.type === 'selection') onSelection(msg.frames, msg.skipped);
  else if (msg.type === 'frame-checked') onFrameChecked(msg.checkId, msg.frameNodeId, msg.hashes, msg.error);
};

// ---- flows -----------------------------------------------------------------------------------

function errorText(error: unknown): string {
  if (error instanceof ApiError) return friendlyError(error.code, error.message);
  return error instanceof Error ? error.message : String(error);
}

/** 401 sends the user back to the key screen, 403 stops with a banner; both end the batch. */
function stopOnAuth(error: unknown): boolean {
  if (!(error instanceof ApiError)) return false;
  if (error.status === 401 || error.status === 403) state.authStopped = true;
  if (error.status === 401) {
    state.view = 'setup';
    state.setupError = 'The server rejected this API key. Create a new one under Settings → API keys in the app.';
    render();
    return true;
  }
  if (error.status === 403) {
    state.banner = 'You need the editor role on this project to sync designs. Ask the project\'s maintainer.';
    render();
    return true;
  }
  return false;
}

const MAX_UPLOAD_BYTES = 30 * 1024 * 1024;

function frameProblem(read: FrameRead): string | null {
  if (!read.tree || !read.image) return read.error ?? 'Could not read the frame.';
  if (read.image.byteLength > PLUGIN_MAX_IMAGE_BYTES) {
    return `The frame image is ${Math.ceil(read.image.byteLength / 1024 / 1024)} MB; the limit is 25 MB.`;
  }
  // nginx's own 413 carries no CORS headers, so the plugin would report "Cannot reach the server".
  const total = read.image.byteLength + JSON.stringify(read.tree).length;
  if (total > MAX_UPLOAD_BYTES) {
    return `Frame too large to upload (${Math.ceil(total / 1024 / 1024)} MB; the limit is 30 MB).`;
  }
  return null;
}

async function onSettings(settings: PluginSettings | null, fileKey: string | null): Promise<void> {
  state.settings = settings;
  state.fileKey = fileKey;
  if (!fileKey) state.banner = 'This plugin cannot read the file key. Run it as a development or private organization plugin.';
  if (settings) await connect();
  else {
    state.view = 'setup';
    render();
  }
}

async function saveSettings(serverUrl: string, apiKey: string): Promise<void> {
  state.settings = { serverUrl, apiKey, projectByFile: state.settings?.projectByFile ?? {} };
  send({ type: 'save-settings', settings: state.settings });
  state.setupError = '';
  await connect();
}

async function connect(): Promise<void> {
  const settings = state.settings!;
  state.api = createApi(settings.serverUrl, settings.apiKey);
  try {
    state.me = await state.api.me();
    // `?? null`: a server from before latestPlugin existed leaves the field out.
    state.updateNote = updateNotice(RUNNING, state.me.latestPlugin ?? null);
    state.projects = (await state.api.projects()).projects;
  } catch (error) {
    state.view = 'setup';
    state.setupError = errorText(error);
    render();
    return;
  }
  state.authStopped = false;
  state.projectId = pickProjectId(state.fileKey ? settings.projectByFile[state.fileKey] : undefined, state.projects);
  // Per-project access: /projects lists only projects this key may sync into, so an empty list
  // means "no editor role anywhere", not "no projects exist".
  if (state.projects.length === 0) {
    state.banner = 'No project gives you the editor role yet. Ask a project maintainer to add you.';
  }
  state.view = 'main';
  render();
  await loadProject();
}

async function chooseProject(projectId: string): Promise<void> {
  state.projectId = projectId;
  if (state.settings && state.fileKey) {
    state.settings.projectByFile[state.fileKey] = projectId;
    send({ type: 'save-settings', settings: state.settings });
  }
  await loadProject();
}

/** Reloads the screen and design lists. With `only`, just those frames are hashed again (after a
 * push or update touched them); every other row keeps its status until the user hits Refresh, so
 * one push does not re-check and re-preview the whole file. */
async function loadProject(only: ReadonlySet<string> | null = null): Promise<void> {
  const { api, fileKey, projectId } = state;
  if (!api || !fileKey || !projectId) {
    render();
    return;
  }
  // authStopped means "stop this batch"; a fresh load starts clean.
  state.authStopped = false;
  const started = { gen: ++state.loadGen, projectId };
  const stale = () => !isCurrentLoad(started, { gen: state.loadGen, projectId: state.projectId });
  let rows: DesignRow[];
  try {
    const [screens, designs] = await Promise.all([api.screens(projectId), api.fileDesigns(fileKey, projectId)]);
    if (stale()) return;
    state.screens = screens.screens;
    const shown = new Set(state.designs.map((d) => d.designId));
    rows = [];
    state.designs = designs.designs.map((d) => {
      const kept = state.rows.get(d.designId);
      // Untouched, hashes included: its status was computed against them.
      if (kept && keepsStatus(kept, shown.has(d.designId), only)) return kept;
      const row = kept ?? ({ checked: true } as DesignRow);
      // A preview was built on the pool version it returned; if the pool moved since, confirming it
      // would send the new version for an old preview and slip past the pool_changed guard.
      const poolMoved = (row.awaitingConfirm || row.previewText) && d.poolVersion !== row.poolVersion;
      Object.assign(row, d, { status: 'checking' as DesignStatus, tree: null });
      if (poolMoved) row.awaitingConfirm = false;
      // A preview is only meaningful while its confirm prompt is open.
      if (!row.awaitingConfirm) row.previewText = undefined;
      if (!row.busy) row.error = undefined;
      state.rows.set(d.designId, row);
      rows.push(row);
      return row;
    });
    state.banner = '';
  } catch (error) {
    if (stale()) return;
    if (stopOnAuth(error)) return;
    state.banner = errorText(error);
    render();
    return;
  }
  rebuildNewRows();
  render();

  await checkFrames([...new Set(rows.map((d) => d.frameNodeId))], String(started.gen));
  if (stale()) return;
  // Anything the main thread never answered for (a timeout) must not sit on "Checking…" forever.
  for (const row of rows) {
    if (row.status !== 'checking') continue;
    row.status = 'unknown';
    row.error = 'Figma did not answer in time for this frame. Try Refresh.';
  }
  render();
  for (const row of rows) {
    if (state.authStopped || stale()) return;
    if (row.status === 'content_change') await runPreview(row);
  }
}

function onFrameChecked(checkId: string, frameNodeId: string, hashes: FrameHashes | null, error?: string): void {
  if (checkId !== String(state.loadGen)) return; // an answer for a load that has been replaced
  for (const row of state.designs) {
    if (row.frameNodeId !== frameNodeId) continue;
    if (error) {
      row.status = 'unknown';
      row.error = `Could not compare this frame: ${error}`;
    } else {
      row.status = hashes ? compareFrameHashes(row, hashes) : 'missing';
    }
  }
  render();
}

async function runPreview(row: DesignRow): Promise<void> {
  if (!state.api) return;
  row.busy = true;
  row.error = undefined;
  render();
  if (!row.tree) {
    // The status check only sends hashes; the preview needs this frame's tree, read on demand.
    const fresh = await readFrame(row.frameNodeId, false);
    if (!fresh.tree) {
      row.busy = false;
      row.error = fresh.error ?? 'Frame not found in this file.';
      render();
      return;
    }
    row.tree = fresh.tree;
  }
  try {
    const res = await state.api.preview(row.designId, row.tree);
    row.previewText = formatPreview(res.summary);
    row.poolVersion = res.poolVersion;
  } catch (error) {
    row.busy = false;
    if (stopOnAuth(error)) return;
    row.error = errorText(error);
  }
  row.busy = false;
  render();
}

async function updateDesign(row: DesignRow): Promise<void> {
  const plan = planUpdate(row.status);
  if (plan === 'none') return;
  if (plan === 'preview' && !row.awaitingConfirm) {
    const fresh = await readFrame(row.frameNodeId, false);
    if (!fresh.tree) {
      row.error = fresh.error ?? 'Frame not found in this file.';
      render();
      return;
    }
    row.tree = fresh.tree;
    await runPreview(row);
    if (!row.error) {
      row.awaitingConfirm = true;
      render();
    }
    return;
  }
  await syncDesign(row);
}

async function syncDesign(row: DesignRow): Promise<void> {
  if (!state.api) return;
  row.busy = true;
  row.error = undefined;
  row.awaitingConfirm = false;
  render();
  // loadProject reuses this row object, so busy must be cleared on every exit path, not just errors.
  let reload = false;
  try {
    const read = await readFrame(row.frameNodeId, true);
    const problem = frameProblem(read);
    if (problem) {
      row.error = problem;
      return;
    }
    try {
      const res = await state.api.sync(row.designId, row.poolVersion, read.tree!, read.image!);
      state.notes.set(row.designId, `Updated · ${res.bboxUpdated} anchors refreshed, ${res.stale} stale, ${res.candidateCount} candidates.`);
      reload = true;
    } catch (error) {
      if (stopOnAuth(error)) return;
      if (error instanceof ApiError && error.code === 'pool_changed') {
        row.busy = false;
        await loadProject(new Set([row.frameNodeId]));
        const fresh = state.designs.find((d) => d.designId === row.designId);
        if (fresh) {
          await runPreview(fresh);
          if (!fresh.error) {
            fresh.awaitingConfirm = true;
            fresh.error = 'Someone updated this design meanwhile. Check the new preview and confirm again.';
          }
        }
        return;
      }
      row.error = errorText(error);
    }
  } finally {
    row.busy = false;
    if (!reload) render();
  }
  await loadProject(new Set([row.frameNodeId]));
}

async function runBatch(work: () => Promise<void>): Promise<void> {
  if (state.batchRunning) return;
  state.batchRunning = true;
  state.authStopped = false;
  render();
  try {
    await work();
  } finally {
    state.batchRunning = false;
    render();
  }
}

async function updateChecked(rows: DesignRow[]): Promise<void> {
  await runBatch(async () => {
    for (const row of rows.filter((r) => r.checked)) {
      if (state.authStopped) break;
      await updateDesign(row);
    }
  });
}

function rebuildNewRows(): void {
  const known = new Set(state.designs.map((d) => d.frameNodeId));
  const next = new Map<string, NewRow>();
  for (const frame of state.selection) {
    if (known.has(frame.id)) continue;
    next.set(frame.id, state.newRows.get(frame.id) ?? { frame, target: 'new', ...newScreenDefaults(frame.name) });
  }
  state.newRows = next;
}

function onSelection(frames: SelectedFrame[], skipped: number): void {
  state.selection = frames;
  state.skipped = skipped;
  rebuildNewRows();
  render();
}

async function pushNewRows(): Promise<void> {
  const { api, fileKey, projectId } = state;
  if (!api || !fileKey || !projectId) return;
  const created = new Set<string>();
  for (const row of [...state.newRows.values()]) {
    row.busy = true;
    row.error = undefined;
    row.codeError = false;
    render();
    const read = await readFrame(row.frame.id, true);
    const problem = frameProblem(read);
    if (problem) {
      row.busy = false;
      row.error = problem;
      render();
      continue;
    }
    const target = row.target === 'new' ? { newScreen: { code: row.code.trim(), name: row.name.trim() } } : { screenId: row.target };
    try {
      await api.create({ projectId, fileKey, frameNodeId: row.frame.id, label: row.frame.name, target }, read.tree!, read.image!);
    } catch (error) {
      row.busy = false;
      if (stopOnAuth(error)) return;
      if (error instanceof ApiError && error.code === 'screen_code_taken') row.codeError = true;
      row.error = errorText(error);
      render();
      continue;
    }
    row.busy = false;
    created.add(row.frame.id);
  }
  // Created frames move from "Selection" into the overview as In sync; the rest of the overview is
  // left alone, as pushing a new frame cannot change another frame's status.
  if (created.size > 0) await loadProject(created);
  else render();
}

// ---- rendering -------------------------------------------------------------------------------
// Preact diffs each render against the live DOM instead of rebuilding it, so an open <select>, a
// focused input and its caret survive the status updates that stream in while frames are checked.

type Child = ComponentChild;

function h(tag: string, props: Record<string, unknown> | null = null, ...children: Child[]): VNode {
  return createElement(tag, props as never, ...children);
}

const valueOf = (e: Event) => (e.currentTarget as HTMLInputElement | HTMLSelectElement).value;

/** The setup form's fields, kept while the user types so a re-render (selection change, failed
 * connect) does not reset them. */
let draft: { serverUrl: string; apiKey: string } | null = null;

function openSetup(): void {
  draft = null;
  state.view = 'setup';
  render();
}

/** The app page that offers the plugin download (next-intl adds the locale). */
function downloadPageUrl(): string {
  return `${(state.settings?.serverUrl ?? __DEFAULT_SERVER__).replace(/\/+$/, '')}/settings/figma-token`;
}

function footer(): VNode {
  return h('footer', { class: 'footer' },
    state.view === 'main' && state.me ? h('span', { class: 'truncate', title: state.me.name }, `Signed in as ${state.me.name}`) : null,
    h('span', { class: 'footer-version' }, `Screen-spec ${formatPluginVersion(RUNNING)}`));
}

function setupView(): VNode {
  const form = (draft ??= { serverUrl: state.settings?.serverUrl ?? __DEFAULT_SERVER__, apiKey: state.settings?.apiKey ?? '' });
  return h('div', { class: 'page' },
    h('div', { class: 'setup' },
      h('h1', null, 'Connect to X-Frame-Spec'),
      h('p', { class: 'muted' }, 'Create an API key in the app under Settings → API keys.'),
      state.banner ? h('p', { class: 'msg error' }, state.banner) : null,
      h('label', { class: 'field' }, h('span', null, 'Server URL'),
        h('input', { type: 'url', value: form.serverUrl, placeholder: 'https://example.com/screen-spec', oninput: (e: Event) => { form.serverUrl = valueOf(e); } })),
      h('label', { class: 'field' }, h('span', null, 'API key'),
        h('input', { type: 'password', value: form.apiKey, placeholder: 'xfs_…', oninput: (e: Event) => { form.apiKey = valueOf(e); } })),
      state.setupError ? h('p', { class: 'msg error' }, state.setupError) : null,
      h('button', { class: 'btn primary block', onclick: () => void saveSettings(form.serverUrl.trim(), form.apiKey.trim()) }, 'Connect')),
    footer());
}

function designRow(row: DesignRow, withCheckbox: boolean): VNode {
  const plan = planUpdate(row.status);
  const note = state.notes.get(row.designId);
  let action: Child = null;
  if (row.busy) action = h('span', { class: 'working' }, 'Working…');
  else if (!row.awaitingConfirm && plan !== 'none') {
    action = h('button', { class: plan === 'preview' ? 'btn' : 'btn ghost', onclick: () => void updateDesign(row) }, plan === 'preview' ? 'Preview update' : 'Update image');
  }
  return h('div', { key: row.designId, class: withCheckbox ? 'drow with-check' : 'drow' },
    withCheckbox ? h('input', { type: 'checkbox', checked: row.checked, onchange: (e: Event) => { row.checked = (e.currentTarget as HTMLInputElement).checked; } }) : null,
    h('button', { class: 'drow-title', title: `${row.screen.code} · ${row.label}\nShow on canvas`, onclick: () => send({ type: 'focus-frame', frameNodeId: row.frameNodeId }) },
      h('span', { class: 'drow-code truncate' }, row.screen.code),
      h('span', { class: 'drow-label truncate' }, row.label)),
    h('div', { class: 'drow-side' },
      h('span', { class: `chip ${row.status}` }, STATUS_LABEL[row.status]),
      action),
    row.previewText || note || row.error || row.awaitingConfirm
      ? h('div', { class: 'drow-msgs' },
          row.previewText ? h('p', { class: 'msg' }, row.previewText) : null,
          note ? h('p', { class: 'msg ok' }, note) : null,
          row.error ? h('p', { class: 'msg error' }, row.error) : null,
          row.awaitingConfirm && !row.busy
            ? h('div', { class: 'actions' },
                h('button', { class: 'btn ghost', onclick: () => { row.awaitingConfirm = false; render(); } }, 'Cancel'),
                h('button', { class: 'btn primary', onclick: () => void syncDesign(row) }, 'Confirm update'))
            : null)
      : null,
  );
}

const frameIcon = () => h('svg', { class: 'icon', width: 12, height: 12, viewBox: '0 0 12 12', 'aria-hidden': 'true' },
  h('path', { d: 'M3.5 0v12M8.5 0v12M0 3.5h12M0 8.5h12', stroke: 'currentColor', fill: 'none' }));

function newRowView(row: NewRow): VNode {
  const disabled = row.busy || state.batchRunning;
  return h('div', { key: row.frame.id, class: 'card' },
    h('div', { class: 'card-title' },
      frameIcon(),
      h('span', { class: 'truncate', title: row.frame.name }, row.frame.name),
      h('span', { class: 'dim' }, `${Math.round(row.frame.width)}×${Math.round(row.frame.height)}`)),
    h('div', { class: 'fields' },
      h('label', null, 'Push to'),
      h('select', { disabled, onchange: (e: Event) => { row.target = valueOf(e); render(); } },
        h('option', { value: 'new', selected: row.target === 'new' }, 'New screen'),
        ...state.screens.map((s) => h('option', { key: s.id, value: s.id, selected: row.target === s.id, disabled: s.status === 'approved' }, `${s.code} · ${s.name}`))),
      row.target === 'new' ? h('label', null, 'Code') : null,
      row.target === 'new'
        ? h('input', { class: row.codeError ? 'invalid' : '', disabled, value: row.code, placeholder: 'Screen code', oninput: (e: Event) => { row.code = valueOf(e); } })
        : null,
      row.target === 'new' ? h('label', null, 'Name') : null,
      row.target === 'new'
        ? h('input', { disabled, value: row.name, placeholder: 'Screen name', oninput: (e: Event) => { row.name = valueOf(e); } })
        : null),
    row.error ? h('p', { class: 'msg error' }, row.error) : null,
    row.busy ? h('p', { class: 'working' }, 'Pushing…') : null,
  );
}

function sectionHead(title: string, count: number | null, extra?: Child): VNode {
  return h('div', { class: 'section-head' },
    h('h2', null, title),
    count ? h('span', { class: 'count' }, String(count)) : null,
    extra ?? null);
}

function selectionSection(): VNode {
  const selected = new Set(state.selection.map((f) => f.id));
  const matched = state.designs.filter((d) => selected.has(d.frameNodeId));
  const rows = [...state.newRows.values()];
  return h('section', { class: 'section' },
    sectionHead('Selection', state.selection.length),
    state.selection.length === 0 ? h('p', { class: 'empty' }, 'Select frames on the canvas to push them.') : null,
    state.skipped ? h('p', { class: 'msg' }, `${state.skipped} selected layer(s) are not inside a frame and were skipped.`) : null,
    matched.length > 0 ? h('div', { class: 'list' }, ...matched.map((row) => designRow(row, matched.length > 1))) : null,
    matched.length > 1 ? h('button', { class: 'btn block', onclick: () => void updateChecked(matched), disabled: state.batchRunning }, 'Update checked') : null,
    ...rows.map(newRowView),
    rows.length > 0
      ? h('button', { class: 'btn primary block', onclick: () => void runBatch(pushNewRows), disabled: state.batchRunning },
          rows.length === 1 ? 'Push new frame' : `Push ${rows.length} new frames`)
      : null,
  );
}

function overviewSection(): VNode {
  return h('section', { class: 'section' },
    sectionHead('In this file', state.designs.length, h('button', { class: 'btn ghost small', onclick: () => void loadProject() }, 'Refresh')),
    state.designs.length === 0
      ? h('p', { class: 'empty' }, 'No frame of this file is in the selected project yet.')
      : h('div', { class: 'list' }, ...state.designs.map((row) => designRow(row, false))),
  );
}

function mainView(): VNode {
  return h('div', { class: 'page' },
    h('header', { class: 'topbar' },
      h('label', { for: 'project' }, 'Project'),
      h('select', { id: 'project', onchange: (e: Event) => void chooseProject(valueOf(e)) },
        ...state.projects.map((p) => h('option', { key: p.id, value: p.id, selected: p.id === state.projectId }, p.name))),
      h('button', { class: 'btn ghost', onclick: openSetup }, 'Settings')),
    h('main', { class: 'content' },
      state.updateNote
        ? h('div', { class: 'notice' },
            h('p', null, state.updateNote),
            h('button', { class: 'link', onclick: () => send({ type: 'open-url', url: downloadPageUrl() }) }, 'Download it from Settings → Figma'))
        : null,
      state.banner ? h('p', { class: 'msg error banner' }, state.banner) : null,
      selectionSection(),
      overviewSection()),
    footer());
}

function view(): VNode {
  if (state.view === 'setup') return setupView();
  if (state.view === 'main') return mainView();
  return h('p', { class: 'empty' }, 'Loading…');
}

let renderQueued = false;

/** Coalesces the bursts of state changes (one per checked frame) into one diff per tick. */
function render(): void {
  if (renderQueued) return;
  renderQueued = true;
  void Promise.resolve().then(() => {
    renderQueued = false;
    renderDom(view(), app);
  });
}

render();
send({ type: 'load-settings' });
