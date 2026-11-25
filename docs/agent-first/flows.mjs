// The three flow diagrams of the kit guide, as plain data. build.mjs turns them into the
// hand-drawn SVGs of kit-guide.html (rough.js) and into kit-flows.excalidraw, so both show the
// same boxes and arrows. Coordinates are in each diagram's own space (top-left 0,0).
// kind: person | skill | cmd | data | system | frame

export const DIAGRAMS = [
  {
    id: 'overview',
    title: '1. Cách kit hoạt động',
    width: 1060,
    height: 420,
    nodes: [
      { id: 'user', kind: 'person', x: 20, y: 170, w: 170, h: 74, text: 'BrSE / QA\nnói tự nhiên\n(vi · ja · en)' },
      { id: 'hook', kind: 'system', x: 230, y: 30, w: 190, h: 74, text: 'Hook đầu phiên\nbảng định tuyến\n+ tình trạng dự án' },
      { id: 'agent', kind: 'system', x: 240, y: 170, w: 170, h: 74, text: 'Agent\nClaude Code / Codex' },
      { id: 'skills', kind: 'frame', x: 470, y: 14, w: 180, h: 392, text: '7 skill' },
      { id: 's1', kind: 'skill', x: 485, y: 50, w: 150, h: 36, text: 'spec' },
      { id: 's2', kind: 'skill', x: 485, y: 98, w: 150, h: 36, text: 'client-qa' },
      { id: 's3', kind: 'skill', x: 485, y: 146, w: 150, h: 36, text: 'change-request' },
      { id: 's4', kind: 'skill', x: 485, y: 194, w: 150, h: 36, text: 'test-cases' },
      { id: 's5', kind: 'skill', x: 485, y: 242, w: 150, h: 36, text: 'test-run' },
      { id: 's6', kind: 'skill', x: 485, y: 290, w: 150, h: 36, text: 'test-results' },
      { id: 's7', kind: 'skill', x: 485, y: 338, w: 150, h: 36, text: 'setup' },
      { id: 'cli', kind: 'cmd', x: 700, y: 120, w: 160, h: 90, text: 'canonspec CLI\ncall · checklist\nbrief · excel' },
      { id: 'server', kind: 'system', x: 890, y: 120, w: 150, h: 90, text: 'Canonspec\nspec · Q&A\nAC · kết quả' },
      { id: 'files', kind: 'data', x: 700, y: 290, w: 160, h: 90, text: 'File Excel\nchecklist · Q&A\n画面設計書' },
      { id: 'web', kind: 'person', x: 890, y: 300, w: 150, h: 70, text: 'Web\nchỉ để xem' },
    ],
    edges: [
      { from: 'user', to: 'agent', label: 'yêu cầu' },
      { from: 'hook', to: 'agent', label: 'inject' },
      { from: 'agent', to: 'skills', label: 'tự chọn' },
      { from: 'skills', to: 'cli', label: 'chạy lệnh' },
      { from: 'cli', to: 'server', label: 'HTTP' },
      { from: 'cli', to: 'files', label: 'đọc / ghi' },
      { from: 'server', to: 'web' },
    ],
  },
  {
    id: 'brse',
    title: '2. Luồng BrSE: yêu cầu → spec → Q&A → thay đổi',
    width: 1060,
    height: 500,
    nodes: [
      { id: 'req', kind: 'person', x: 20, y: 40, w: 170, h: 74, text: 'Yêu cầu khách\nmail · buổi họp' },
      { id: 'spec', kind: 'skill', x: 230, y: 40, w: 170, h: 74, text: 'spec\nviết spec\nđọc lại → OK' },
      { id: 'q', kind: 'skill', x: 440, y: 40, w: 170, h: 74, text: 'client-qa\nđiểm mở → Q-n' },
      { id: 'send', kind: 'data', x: 650, y: 40, w: 170, h: 74, text: '質問管理表\n画面設計書\n(Excel)' },
      { id: 'client', kind: 'person', x: 860, y: 40, w: 170, h: 74, text: 'Khách\nABC商事' },
      { id: 'answer', kind: 'data', x: 860, y: 220, w: 170, h: 74, text: 'Khách trả lời\nmail / file Excel' },
      { id: 'apply', kind: 'skill', x: 650, y: 220, w: 170, h: 74, text: 'client-qa\nghi + dịch\nsửa spec + AC' },
      { id: 'close', kind: 'skill', x: 440, y: 220, w: 170, h: 74, text: 'Đóng Q-n\nkèm ghi chú\nđã sửa gì' },
      { id: 'done', kind: 'system', x: 230, y: 220, w: 170, h: 74, text: 'Spec chốt\nkhách duyệt' },
      { id: 'change', kind: 'person', x: 20, y: 390, w: 170, h: 74, text: 'Khách đổi yêu cầu\nmàn đã duyệt' },
      { id: 'cr', kind: 'skill', x: 230, y: 390, w: 170, h: 74, text: 'change-request\nảnh hưởng\nxác nhận → mở lại' },
      { id: 'retest', kind: 'data', x: 440, y: 390, w: 170, h: 74, text: 'AC cần test lại\n→ QA' },
    ],
    edges: [
      { from: 'req', to: 'spec' },
      { from: 'spec', to: 'q', label: 'chưa rõ' },
      { from: 'q', to: 'send', label: 'excel' },
      { from: 'send', to: 'client' },
      { from: 'client', to: 'answer' },
      { from: 'answer', to: 'apply', label: 'dán / import' },
      { from: 'apply', to: 'close', label: 'OK' },
      { from: 'close', to: 'done' },
      { from: 'done', to: 'cr', dashed: true, label: 'đã duyệt' },
      { from: 'change', to: 'cr' },
      { from: 'cr', to: 'retest' },
    ],
  },
  {
    id: 'qa',
    title: '3. Luồng QA: template → test case → kết quả → NG',
    width: 1060,
    height: 500,
    nodes: [
      { id: 'tmpl', kind: 'data', x: 20, y: 40, w: 170, h: 74, text: 'Template team\nxlsx / csv' },
      { id: 'inspect', kind: 'cmd', x: 230, y: 40, w: 170, h: 74, text: 'checklist inspect\nheader + mẫu' },
      { id: 'profile', kind: 'person', x: 440, y: 40, w: 170, h: 74, text: 'Profile\nQA duyệt 1 lần\nlưu cho team' },
      { id: 'tc', kind: 'skill', x: 650, y: 40, w: 170, h: 74, text: 'test-cases\nAC thiếu\n+ viết dòng' },
      { id: 'export', kind: 'cmd', x: 860, y: 40, w: 170, h: 74, text: 'checklist export\nvào đúng template' },
      { id: 'run', kind: 'skill', x: 650, y: 220, w: 170, h: 74, text: 'test-run\nagent test\ntrên trình duyệt' },
      { id: 'manual', kind: 'person', x: 860, y: 220, w: 170, h: 74, text: 'QA test tay\nExcel / Sheet' },
      { id: 'specchg', kind: 'person', x: 440, y: 220, w: 170, h: 74, text: 'Spec đổi\n(BrSE)' },
      { id: 'filled', kind: 'data', x: 860, y: 400, w: 170, h: 74, text: 'File đã điền\nPass · Failed\nPending' },
      { id: 'results', kind: 'skill', x: 650, y: 400, w: 170, h: 74, text: 'test-results\ndry-run → báo cáo\n→ OK → ghi' },
      { id: 'canon', kind: 'system', x: 440, y: 400, w: 170, h: 74, text: 'Canonspec\nNG trên màn\nvà trong spec' },
      { id: 'follow', kind: 'skill', x: 230, y: 400, w: 170, h: 74, text: 'Xử lý NG\nxác nhận AC\nthêm AC / hỏi khách' },
    ],
    edges: [
      { from: 'tmpl', to: 'inspect' },
      { from: 'inspect', to: 'profile' },
      { from: 'profile', to: 'tc' },
      { from: 'tc', to: 'export', label: 'rows' },
      { from: 'export', to: 'run' },
      { from: 'export', to: 'manual' },
      { from: 'run', to: 'filled', label: 'update' },
      { from: 'manual', to: 'filled' },
      { from: 'filled', to: 'results' },
      { from: 'results', to: 'canon', label: 'import' },
      { from: 'canon', to: 'follow' },
      { from: 'specchg', to: 'tc', dashed: true, label: 'dòng cũ' },
    ],
  },
];

/** Where the segment from a's centre to b's centre leaves rectangle r, pushed out by gap. */
export function borderPoint(r, toward, gap = 6) {
  const cx = r.x + r.w / 2;
  const cy = r.y + r.h / 2;
  const dx = toward.x - cx;
  const dy = toward.y - cy;
  if (dx === 0 && dy === 0) return { x: cx, y: cy };
  const sx = dx === 0 ? Infinity : (r.w / 2 + gap) / Math.abs(dx);
  const sy = dy === 0 ? Infinity : (r.h / 2 + gap) / Math.abs(dy);
  const s = Math.min(sx, sy);
  return { x: cx + dx * s, y: cy + dy * s };
}

export function edgePoints(diagram, edge) {
  const a = diagram.nodes.find((n) => n.id === edge.from);
  const b = diagram.nodes.find((n) => n.id === edge.to);
  const ca = { x: a.x + a.w / 2, y: a.y + a.h / 2 };
  const cb = { x: b.x + b.w / 2, y: b.y + b.h / 2 };
  // A frame is tall: the arrow meets its side at the other box's level, so it stays horizontal.
  const side = (frame, other, gap = 6) =>
    other.y > frame.y && other.y < frame.y + frame.h ? { x: other.x > frame.x + frame.w / 2 ? frame.x + frame.w + gap : frame.x - gap, y: other.y } : null;
  if (b.kind === 'frame') {
    const end = side(b, ca);
    if (end) return { start: borderPoint(a, end), end };
  }
  if (a.kind === 'frame') {
    const start = side(a, cb);
    if (start) return { start, end: borderPoint(b, start) };
  }
  return { start: borderPoint(a, cb), end: borderPoint(b, ca) };
}
