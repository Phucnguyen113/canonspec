import type { UiLocale } from '@screen-spec/shared';

// The viewer has no next-intl (and no server) available to it -- it has to carry its own
// tiny chrome-text dictionary so the SAME build works mounted in the app (Phase 5) and
// standalone inside Phase 6's self-contained export. This only covers the viewer's own UI
// labels; node/section names and spec content come from the bundle's Loc fields.
export interface ViewerLabels {
  // Prefixed onto the language's own name, which comes from the bundle -- the chrome dictionary
  // cannot hold a phrase for a language this build has never heard of.
  switchLanguagePrefix: string;
  modeExplore: string;
  modeTable: string;
  emptySpec: string;
  // Shown in place of the stage when the screen has no design yet (`bundle.designs` is empty).
  noDesign: string;
  requiredLabel: string;
  requiredYes: string;
  requiredNo: string;
  // The false side of `required`, as its own phrase rather than requiredLabel + requiredNo.
  // Table mode shows constraints as chips, and a chip has no label/value split -- "Required:
  // No" as one chip reads like a field that failed to render.
  notRequired: string;
  // min/max collapsed into one chip. A function, like the counts below, because each locale
  // decides where the numbers sit -- and because the one-sided cases are genuinely different
  // phrases, not the two-sided phrase with a blank in it.
  constraintRange: (min: string | undefined, max: string | undefined) => string;
  minLabel: string;
  maxLabel: string;
  defaultLabel: string;
  formatPlaceholderLabel: string;
  logicLabel: string;
  designLabel: string;
  noSectionLabel: string;
  clickHint: string;
  unspecified: string;
  // How many spec items the reader has to check. Functions (not plain strings) so each
  // locale places the number where its own grammar wants it, so it is a function rather than
  // a template with a placeholder.
  thisDesignCount: (n: number) => string;
  // Counts items ON THE DESIGNS, which is all `nodes` has ever held. Worded explicitly since
  // business-logic items now travel in their own array: "whole screen" would under-report by
  // exactly the number sitting in the panel above the table.
  screenTotalCount: (n: number) => string;
  logicSummaryCount: (n: number) => string;
  revealHotspots: string;
  showCodes: string;
  ruleStripTitle: string;
  ruleStripCompact: (n: number) => string;
  ruleStripMore: (n: number) => string;
  ruleStripLess: string;
  // Zoom control (Explore mode's stage). `zoomFit` doubles as both the button's label and its
  // title (it also shows the current percentage), so it reads as an action ("fit to screen")
  // rather than a state.
  zoomIn: string;
  zoomOut: string;
  zoomFit: string;
  // Business-logic panel. `logicPanelTitle` takes the count because these items are absent
  // from the image entirely -- the number is the only signal of how much is down there.
  logicPanelTitle: (n: number) => string;
  logicPanelHint: string;
  logicNoText: string;
  // Tham chiếu spec. `sharedRuleLabel` stands in for a shared spec's code and name, which never
  // reach a customer's file.
  refDeleted: string;
  openFull: string;
  backToReading: string;
  sharedRuleLabel: string;
  backlinksTitle: (n: number) => string;
  tourPrev: string;
  tourNext: string;
  // Which item of the design the reader is on. A function for the same reason as the counts
  // above -- each locale decides where the two numbers sit in its own phrasing.
  tourPosition: (index: number, total: number) => string;
  // Copy-link button. Only shown when the host passes `itemLink` (the app, never the export).
  copyLink: string;
  linkCopied: string;
  // The clipboard refused (insecure origin, permission): the link is shown for copying by hand.
  copyLinkFailed: string;
}

const LABELS: Record<UiLocale, ViewerLabels> = {
  vi: {
    switchLanguagePrefix: 'Đổi sang',
    modeExplore: 'Khám phá',
    modeTable: 'Bảng',
    emptySpec: 'Chưa có spec cho node này.',
    noDesign: 'Màn này chưa có thiết kế.',
    requiredLabel: 'Bắt buộc',
    requiredYes: 'Có',
    requiredNo: 'Không',
    notRequired: 'Không bắt buộc',
    constraintRange: (min, max) =>
      min && max ? `${min}–${max}` : min ? `≥ ${min}` : `≤ ${max}`,
    minLabel: 'Tối thiểu',
    maxLabel: 'Tối đa',
    defaultLabel: 'Mặc định',
    formatPlaceholderLabel: 'Định dạng/Placeholder',
    logicLabel: 'Logic',
    designLabel: 'Design',
    noSectionLabel: '(không thuộc khu vực nào)',
    clickHint:
      'Di chuột để xem hotspot (hoặc bật "Hiện hotspot" để thấy tất cả) · click để xem spec · phím mũi tên để đi giữa các mục · click lại đúng điểm để chuyển giữa các node chồng nhau · click nền hoặc Esc để đóng',
    unspecified: 'Chưa spec',
    thisDesignCount: (n) => `${n} mục trên design này`,
    screenTotalCount: (n) => `Trên thiết kế: ${n}`,
    logicSummaryCount: (n) => `Quy tắc nghiệp vụ: ${n}`,
    revealHotspots: 'Hiện hotspot',
    showCodes: 'Hiện mã',
    ruleStripTitle: 'Quy tắc trong phần này',
    ruleStripCompact: (n) => `📌 ${n} quy tắc`,
    ruleStripMore: (n) => `+${n}`,
    ruleStripLess: 'Thu gọn',
    zoomIn: 'Phóng to',
    zoomOut: 'Thu nhỏ',
    zoomFit: 'Vừa màn hình',
    logicPanelTitle: (n) => `Quy tắc nghiệp vụ (${n})`,
    logicPanelHint: 'Các quy tắc áp dụng cho cả màn, không gắn với vị trí nào trên thiết kế.',
    logicNoText: 'Chưa có nội dung',
    refDeleted: 'đã xoá',
    openFull: 'Mở đầy đủ ↗',
    backToReading: '← Quay lại chỗ đang đọc',
    sharedRuleLabel: 'Quy tắc chung',
    backlinksTitle: (n) => `Được nhắc tới bởi (${n})`,
    tourPrev: 'Trước',
    tourNext: 'Tiếp theo',
    tourPosition: (index, total) => `${index} / ${total}`,
    copyLink: 'Sao chép link',
    linkCopied: 'Đã sao chép',
    copyLinkFailed: 'Không sao chép được — hãy tự sao chép link này:',
  },
  en: {
    switchLanguagePrefix: 'Switch to',
    modeExplore: 'Explore',
    modeTable: 'Table',
    emptySpec: 'No spec authored for this node yet.',
    noDesign: 'This screen has no design yet.',
    requiredLabel: 'Required',
    requiredYes: 'Yes',
    requiredNo: 'No',
    notRequired: 'Not required',
    constraintRange: (min, max) =>
      min && max ? `${min}–${max}` : min ? `≥ ${min}` : `≤ ${max}`,
    minLabel: 'Min',
    maxLabel: 'Max',
    defaultLabel: 'Default',
    formatPlaceholderLabel: 'Format/Placeholder',
    logicLabel: 'Logic',
    designLabel: 'Design',
    noSectionLabel: '(no section)',
    clickHint:
      'Hover to see hotspots (or turn on "Show hotspots" to see them all) · click to see spec · arrow keys to move between items · click the same spot again to cycle overlapping nodes · click the backdrop or press Esc to close',
    unspecified: 'Not specced yet',
    thisDesignCount: (n) => `${n} item${n === 1 ? '' : 's'} on this design`,
    screenTotalCount: (n) => `On the designs: ${n}`,
    logicSummaryCount: (n) => `Business rules: ${n}`,
    revealHotspots: 'Show hotspots',
    showCodes: 'Show codes',
    ruleStripTitle: 'Rules in view',
    ruleStripCompact: (n) => `📌 ${n} rules`,
    ruleStripMore: (n) => `+${n}`,
    ruleStripLess: 'Show less',
    zoomIn: 'Zoom in',
    zoomOut: 'Zoom out',
    zoomFit: 'Fit to screen',
    logicPanelTitle: (n) => `Business rules (${n})`,
    logicPanelHint: 'Rules that apply to the whole screen, with no place on the design to point at.',
    logicNoText: 'No content yet',
    refDeleted: 'deleted',
    openFull: 'Open full ↗',
    backToReading: '← Back to where you were',
    sharedRuleLabel: 'Shared rule',
    backlinksTitle: (n) => `Referenced by (${n})`,
    tourPrev: 'Previous',
    tourNext: 'Next',
    tourPosition: (index, total) => `${index} / ${total}`,
    copyLink: 'Copy link',
    linkCopied: 'Copied',
    copyLinkFailed: 'Could not copy — copy this link yourself:',
  },
  ja: {
    switchLanguagePrefix: '切り替え:',
    modeExplore: '探索',
    modeTable: 'テーブル',
    emptySpec: 'このノードにはまだ仕様がありません。',
    noDesign: 'この画面にはまだデザインがありません。',
    requiredLabel: '必須',
    requiredYes: 'はい',
    requiredNo: 'いいえ',
    notRequired: '任意',
    constraintRange: (min, max) =>
      min && max ? `${min}〜${max}` : min ? `${min} 以上` : `${max} 以下`,
    minLabel: '最小',
    maxLabel: '最大',
    defaultLabel: '既定値',
    formatPlaceholderLabel: '形式/プレースホルダー',
    logicLabel: 'ロジック',
    designLabel: 'デザイン',
    noSectionLabel: '(セクションなし)',
    clickHint:
      'ホバーでホットスポット表示（「ホットスポット表示」をオンにすると全件表示）・クリックで仕様表示・矢印キーで項目間を移動・同じ場所を再クリックで重なったノードを切り替え・背景をクリックまたはEscで閉じる',
    unspecified: '仕様未登録',
    thisDesignCount: (n) => `このデザインに ${n} 件`,
    screenTotalCount: (n) => `デザイン上: ${n} 件`,
    logicSummaryCount: (n) => `業務ルール: ${n} 件`,
    revealHotspots: 'ホットスポット表示',
    showCodes: 'コード表示',
    ruleStripTitle: 'この部分のルール',
    ruleStripCompact: (n) => `📌 ルール ${n} 件`,
    ruleStripMore: (n) => `+${n}`,
    ruleStripLess: '折りたたむ',
    zoomIn: '拡大',
    zoomOut: '縮小',
    zoomFit: '画面に合わせる',
    logicPanelTitle: (n) => `業務ルール（${n}）`,
    logicPanelHint: '画面全体に適用され、デザイン上の位置を持たないルールです。',
    logicNoText: '内容未記入',
    refDeleted: '削除済み',
    openFull: '全文を開く ↗',
    backToReading: '← 読んでいた位置に戻る',
    sharedRuleLabel: '共通ルール',
    backlinksTitle: (n) => `参照元（${n}）`,
    tourPrev: '前へ',
    tourNext: '次へ',
    tourPosition: (index, total) => `${index} / ${total} 件目`,
    copyLink: 'リンクをコピー',
    linkCopied: 'コピーしました',
    copyLinkFailed: 'コピーできませんでした。このリンクを手動でコピーしてください:',
  },
};

export function labelsFor(lang: UiLocale): ViewerLabels {
  return LABELS[lang];
}

/**
 * The chrome language to use while reading content in `contentLang`.
 *
 * Follows the content when this build has a dictionary for it -- a reader switching the spec to
 * Vietnamese wants Vietnamese buttons, and that was true before spec languages became a
 * per-project set. Falls back to the language the export was made in when it does not: a project
 * can write Korean spec content, and no amount of wanting makes a Korean chrome dictionary exist.
 */
export function chromeFor(contentLang: string, exportChrome: UiLocale): ViewerLabels {
  return LABELS[contentLang as UiLocale] ?? LABELS[exportChrome];
}

