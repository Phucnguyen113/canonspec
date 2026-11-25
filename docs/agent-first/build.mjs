// Builds kit-guide.html (the page, with flows.mjs inlined for its hand-drawn SVGs) and
// kit-flows.excalidraw (the same three diagrams, one frame each) from flows.mjs.
//   node docs/agent-first/build.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DIAGRAMS, edgePoints } from './flows.mjs';

const dir = dirname(fileURLToPath(import.meta.url));

// 1. The page.
const flowsSource = readFileSync(join(dir, 'flows.mjs'), 'utf8').replace(/^export /gm, '');
const page = readFileSync(join(dir, 'kit-guide.src.html'), 'utf8').replace('/*FLOWS*/', () => flowsSource);
writeFileSync(join(dir, 'kit-guide.html'), page);

// 2. The Excalidraw file. Light-theme colours of the page's tokens.
const COLORS = {
  person: ['#b96a00', '#fff1d6'],
  skill: ['#0b7a6f', '#d9f1ec'],
  cmd: ['#3d4a5c', '#e6eaf0'],
  data: ['#2458b3', '#e1eafb'],
  system: ['#6a4bb0', '#ece6f8'],
};
let n = 0;
const seedOf = () => 100000 + n * 7919;
const base = (type, extra) => ({
  id: `${type}-${++n}`,
  type,
  angle: 0,
  strokeColor: '#1e1e1e',
  backgroundColor: 'transparent',
  fillStyle: 'solid',
  strokeWidth: 2,
  strokeStyle: 'solid',
  roughness: 1,
  opacity: 100,
  groupIds: [],
  frameId: null,
  roundness: null,
  seed: seedOf(),
  version: 1,
  versionNonce: seedOf() + 1,
  isDeleted: false,
  boundElements: [],
  updated: 1764028800000,
  link: null,
  locked: false,
  ...extra,
});
const FONT = 16;
const textEl = (text, x, y, w, h, extra) =>
  base('text', {
    x, y, width: w, height: h, text, originalText: text, fontSize: extra.fontSize ?? FONT, fontFamily: 1,
    textAlign: 'center', verticalAlign: 'middle', containerId: null, autoResize: true, lineHeight: 1.25, ...extra,
  });

const elements = [];
const GAP = 120;
let top = 0;
for (const d of DIAGRAMS) {
  const ox = 0;
  const oy = top + 60;
  const frame = base('frame', { x: ox - 20, y: oy - 20, width: d.width + 40, height: d.height + 40, name: d.title, strokeColor: '#bbb' });
  elements.push(frame);
  const byId = new Map();
  for (const node of d.nodes) {
    const x = ox + node.x;
    const y = oy + node.y;
    if (node.kind === 'frame') {
      const r = base('rectangle', { x, y, width: node.w, height: node.h, strokeColor: '#868e96', strokeStyle: 'dashed', strokeWidth: 1, frameId: frame.id, roundness: { type: 3 } });
      const label = textEl(node.text, x, y + 6, node.w, 24, { frameId: frame.id, strokeColor: COLORS.skill[0], fontSize: 18, verticalAlign: 'top' });
      elements.push(r, label);
      byId.set(node.id, r);
      continue;
    }
    const [stroke, fill] = COLORS[node.kind];
    const r = base('rectangle', { x, y, width: node.w, height: node.h, strokeColor: stroke, backgroundColor: fill, frameId: frame.id, roundness: { type: 3 } });
    const lines = node.text.split('\n');
    const th = lines.length * FONT * 1.25;
    const t = textEl(node.text, x + 6, y + (node.h - th) / 2, node.w - 12, th, { containerId: r.id, frameId: frame.id, strokeColor: '#1e1e1e' });
    r.boundElements.push({ type: 'text', id: t.id });
    elements.push(r, t);
    byId.set(node.id, r);
  }
  for (const e of d.edges) {
    const { start, end } = edgePoints(d, e);
    const sx = ox + start.x;
    const sy = oy + start.y;
    const a = byId.get(e.from);
    const b = byId.get(e.to);
    const arrow = base('arrow', {
      x: sx, y: sy, width: Math.abs(end.x - start.x), height: Math.abs(end.y - start.y),
      points: [[0, 0], [end.x - start.x, end.y - start.y]],
      strokeColor: '#495057', strokeWidth: 2, strokeStyle: e.dashed ? 'dashed' : 'solid', frameId: frame.id,
      startBinding: { elementId: a.id, focus: 0, gap: 6 }, endBinding: { elementId: b.id, focus: 0, gap: 6 },
      startArrowhead: null, endArrowhead: 'arrow', lastCommittedPoint: null, roundness: { type: 2 }, elbowed: false,
    });
    a.boundElements.push({ type: 'arrow', id: arrow.id });
    b.boundElements.push({ type: 'arrow', id: arrow.id });
    elements.push(arrow);
    if (e.label) {
      const w = e.label.length * 8 + 8;
      const lx = (sx + ox + end.x) / 2 - w / 2;
      const ly = (sy + oy + end.y) / 2 - 10;
      const t = textEl(e.label, lx, ly, w, 20, { containerId: arrow.id, frameId: frame.id, strokeColor: '#495057', fontSize: 14 });
      arrow.boundElements.push({ type: 'text', id: t.id });
      elements.push(t);
    }
  }
  top = oy + d.height + GAP;
}

const scene = {
  type: 'excalidraw',
  version: 2,
  source: 'https://excalidraw.com',
  elements,
  appState: { viewBackgroundColor: '#ffffff', gridSize: null },
  files: {},
};
writeFileSync(join(dir, 'kit-flows.excalidraw'), JSON.stringify(scene, null, 2) + '\n');
console.log(`kit-guide.html (${page.length} chars), kit-flows.excalidraw (${elements.length} elements)`);
