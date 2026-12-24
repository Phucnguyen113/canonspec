import type { UiLocale } from '@canonspec/shared';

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
  // Table over a reading block, and the collapsed sections of an item (item-sections.tsx).
  // Area tabs for the fixed groups: the screen parts, and what fits no card.
  readPartsTab: string;
  readScreenTab: string;
  // The switch that adds the other language's name beside each card name. Takes the language's
  // code and its own label: the chrome names the languages it knows, and falls back to the label.
  otherNameToggle: (code: string, label: string) => string;
  sectionAc: (n: number) => string;
  sectionQuestion: (n: number) => string;
  sectionRule: (n: number) => string;
  // 0: no source piece, but a reason or an ack to show.
  sectionSource: (n: number) => string;
  // Title of a section's label when something inside is behind its source.
  sectionChanged: string;
  openAllSections: string;
  closeAllSections: string;
  alsoOn: (codes: string[]) => string;
  acSuggested: string;
  unconfirmedPlace: string;
  readNoBox: string;
  readGaps: string;
  readAcContext: string;
  // The question an AC waits on before it can be tested ("Chờ Q3").
  readWait: (key: string) => string;
  readClosedQuestions: (n: number) => string;
  readAnswer: string;
  questionStatus: (status: string) => string;
  readFilterOn: (filter: 'stale' | 'notRewritten') => string;
  readFilterClear: string;
  readEmpty: string;
  readFilterEmpty: string;
  // Table's header and the source-state badges (design 2026-12-22 §5.9).
  // The links to the source file, shown in every mode (source-links.tsx).
  openSource: (title: string) => string;
  moreSources: (n: number) => string;
  // The sync the screen was read from: `ref @ commit` (commit null: the sync read uncommitted files).
  readSyncedFrom: (ref: string | null, commit: string | null) => string;
  readTestableNow: (testable: number, total: number) => string;
  readCountOpenQuestions: (n: number) => string;
  readCountStale: (n: number) => string;
  readCountNotRewritten: (n: number) => string;
  readCountNotShown: (n: number) => string;
  readCountAcks: (n: number) => string;
  readWarnings: (n: number) => string;
  // Commits are 7 characters; null when the commit is not known.
  readBadgeStale: (oldCommit: string | null, newCommit: string | null) => string;
  readBadgeRemoved: string;
  readBadgeNotRewritten: string;
  readChangeBefore: string;
  readChangeAfter: string;
  readNoOldText: string;
  readPieceGone: string;
  // A source link's mode other than verbatim, marked beside the piece key.
  readSourceMode: (mode: 'rewritten' | 'dropped' | 'added') => string;
  readAdded: (reason: string) => string;
  readAck: (note: string, via: 'agent' | 'ui', reviewed: boolean) => string;
  readIssueCrop: string;
  readIssueContext: string;
  readIssueSides: string;
  readIssueImpact: string;
  readIssueAsk: string;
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
    readPartsTab: 'Quy tắc màn',
    readScreenTab: 'Màn hình',
    otherNameToggle: (code, label) =>
      ({ vi: 'Chữ Việt', en: 'Chữ Anh', ja: 'Chữ Nhật', ko: 'Chữ Hàn', 'zh-CN': 'Chữ Trung', 'zh-TW': 'Chữ Trung' })[code] ?? label,
    sectionAc: (n) => `AC (${n})`,
    sectionQuestion: (n) => `Câu hỏi (${n})`,
    sectionRule: (n) => `BR liên quan (${n})`,
    sectionSource: (n) => (n > 0 ? `Nguồn (${n})` : 'Nguồn'),
    sectionChanged: 'Có mục bên trong đã khác nguồn hoặc chưa viết lại',
    openAllSections: 'Mở hết',
    closeAllSections: 'Thu gọn hết',
    alsoOn: (codes) => `Cũng áp dụng cho ${codes.join(', ')}`,
    acSuggested: 'Đề xuất, chưa xác nhận',
    unconfirmedPlace: 'Chưa xác nhận vị trí',
    readNoBox: 'Không có trên thiết kế',
    readGaps: 'Spec còn thiếu',
    readAcContext: 'Bối cảnh chung của AC',
    readWait: (key) => `Chờ ${key}`,
    readClosedQuestions: (n) => `+${n} câu đã đóng`,
    readAnswer: 'Trả lời',
    questionStatus: (status) => ({ open: 'Đang mở', answered: 'Đã trả lời', closed: 'Đã đóng' })[status] ?? status,
    readFilterOn: (filter) => (filter === 'stale' ? 'Đang lọc: nguồn đã đổi' : 'Đang lọc: chưa viết lại'),
    readFilterClear: 'Bỏ lọc',
    readEmpty: 'Màn này chưa có nội dung để đọc.',
    readFilterEmpty: 'Không có mục nào khớp bộ lọc.',
    openSource: (title) => `Mở nguồn: ${title}`,
    moreSources: (n) => `Thêm ${n} đoạn nguồn`,
    readSyncedFrom: (ref, commit) => `${ref ?? 'nguồn'} @ ${commit ?? 'chưa commit'}`,
    readTestableNow: (x, y) => `AC test được ngay ${x} / ${y}`,
    readCountOpenQuestions: (n) => `Câu hỏi mở: ${n}`,
    readCountStale: (n) => `Nguồn đã đổi: ${n}`,
    readCountNotRewritten: (n) => `Chưa viết lại: ${n}`,
    readCountNotShown: (n) => `Đoạn nguồn chưa hiện: ${n}`,
    readCountAcks: (n) => `Xác nhận chờ duyệt: ${n}`,
    readWarnings: (n) => `${n} cảnh báo`,
    readBadgeStale: (a, b) => (a || b ? `Nguồn đã đổi (${a ?? '?'} → ${b ?? '?'})` : 'Nguồn đã đổi'),
    readBadgeRemoved: 'Nguồn đã bị xoá',
    readBadgeNotRewritten: 'Chưa viết lại',
    readChangeBefore: 'Trước',
    readChangeAfter: 'Sau',
    readNoOldText: 'không còn bản cũ',
    readPieceGone: 'đoạn này đã bị xoá khỏi nguồn',
    readSourceMode: (mode) => ({ rewritten: 'viết lại', dropped: 'bỏ', added: 'thêm' })[mode],
    readAdded: (reason) => `Thêm ngoài nguồn: ${reason}`,
    readAck: (note, via, reviewed) =>
      `Đã xác nhận: ${note} (${via === 'agent' ? 'agent' : 'người'}) · ${reviewed ? 'đã duyệt' : 'chờ duyệt'}`,
    readIssueCrop: 'Chỗ này trên thiết kế',
    readIssueContext: 'Bối cảnh',
    readIssueSides: 'Hai bên mâu thuẫn',
    readIssueImpact: 'Ảnh hưởng',
    readIssueAsk: 'Câu hỏi cho BrSE',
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
    readPartsTab: 'Screen rules',
    readScreenTab: 'Screen',
    otherNameToggle: (code, label) =>
      ({ vi: 'Vietnamese', en: 'English', ja: 'Japanese', ko: 'Korean', 'zh-CN': 'Chinese', 'zh-TW': 'Chinese' })[code] ?? label,
    sectionAc: (n) => `AC (${n})`,
    sectionQuestion: (n) => `Questions (${n})`,
    sectionRule: (n) => `Related rules (${n})`,
    sectionSource: (n) => (n > 0 ? `Source (${n})` : 'Source'),
    sectionChanged: 'Something inside differs from its source or is not rewritten',
    openAllSections: 'Open all',
    closeAllSections: 'Close all',
    alsoOn: (codes) => `Also applies to ${codes.join(', ')}`,
    acSuggested: 'Suggested, not confirmed',
    unconfirmedPlace: 'Position not confirmed',
    readNoBox: 'Not on the design',
    readGaps: 'Spec gaps',
    readAcContext: 'Context for every AC',
    readWait: (key) => `Waiting on ${key}`,
    readClosedQuestions: (n) => `+${n} closed question${n === 1 ? '' : 's'}`,
    readAnswer: 'Answer',
    questionStatus: (status) => ({ open: 'Open', answered: 'Answered', closed: 'Closed' })[status] ?? status,
    readFilterOn: (filter) => (filter === 'stale' ? 'Filtered: source changed' : 'Filtered: not rewritten'),
    readFilterClear: 'Clear filter',
    readEmpty: 'Nothing to read on this screen yet.',
    readFilterEmpty: 'Nothing matches this filter.',
    openSource: (title) => `Open source: ${title}`,
    moreSources: (n) => `${n} more source places`,
    readSyncedFrom: (ref, commit) => `${ref ?? 'source'} @ ${commit ?? 'uncommitted'}`,
    readTestableNow: (x, y) => `ACs testable now ${x} / ${y}`,
    readCountOpenQuestions: (n) => `Open questions: ${n}`,
    readCountStale: (n) => `Source changed: ${n}`,
    readCountNotRewritten: (n) => `Not rewritten: ${n}`,
    readCountNotShown: (n) => `Source pieces not shown: ${n}`,
    readCountAcks: (n) => `Acks waiting review: ${n}`,
    readWarnings: (n) => `${n} warning${n === 1 ? '' : 's'}`,
    readBadgeStale: (a, b) => (a || b ? `Source changed (${a ?? '?'} → ${b ?? '?'})` : 'Source changed'),
    readBadgeRemoved: 'Source removed',
    readBadgeNotRewritten: 'Not rewritten',
    readChangeBefore: 'Before',
    readChangeAfter: 'After',
    readNoOldText: 'old text not kept',
    readPieceGone: 'this piece was removed from the source',
    readSourceMode: (mode) => ({ rewritten: 'rewritten', dropped: 'dropped', added: 'added' })[mode],
    readAdded: (reason) => `Added beyond the source: ${reason}`,
    readAck: (note, via, reviewed) =>
      `Acknowledged: ${note} (${via === 'agent' ? 'agent' : 'person'}) · ${reviewed ? 'reviewed' : 'waiting review'}`,
    readIssueCrop: 'Where this is on the design',
    readIssueContext: 'Context',
    readIssueSides: 'The two sides',
    readIssueImpact: 'Impact',
    readIssueAsk: 'Question for the BrSE',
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
    readPartsTab: '画面ルール',
    readScreenTab: '画面',
    otherNameToggle: (code, label) =>
      ({ vi: 'ベトナム語', en: '英語', ja: '日本語', ko: '韓国語', 'zh-CN': '中国語', 'zh-TW': '中国語' })[code] ?? label,
    sectionAc: (n) => `AC (${n})`,
    sectionQuestion: (n) => `質問 (${n})`,
    sectionRule: (n) => `関連ルール (${n})`,
    sectionSource: (n) => (n > 0 ? `ソース (${n})` : 'ソース'),
    sectionChanged: 'ソースと異なる、または未書き直しの項目があります',
    openAllSections: 'すべて開く',
    closeAllSections: 'すべて閉じる',
    alsoOn: (codes) => `${codes.join('、')} にも適用`,
    acSuggested: '提案（未確認）',
    unconfirmedPlace: '位置は未確認',
    readNoBox: 'デザイン上にない項目',
    readGaps: '仕様の不足',
    readAcContext: '全ACの前提',
    readWait: (key) => `${key} 待ち`,
    readClosedQuestions: (n) => `+ クローズ済み ${n} 件`,
    readAnswer: '回答',
    questionStatus: (status) => ({ open: '未回答', answered: '回答済み', closed: 'クローズ' })[status] ?? status,
    readFilterOn: (filter) => (filter === 'stale' ? '絞り込み中: ソース変更' : '絞り込み中: 未書き直し'),
    readFilterClear: '絞り込み解除',
    readEmpty: 'この画面にはまだ閲覧できる内容がありません。',
    readFilterEmpty: '条件に合う項目がありません。',
    openSource: (title) => `ソースを開く: ${title}`,
    moreSources: (n) => `ソース箇所をさらに${n}件表示`,
    readSyncedFrom: (ref, commit) => `${ref ?? 'ソース'} @ ${commit ?? '未コミット'}`,
    readTestableNow: (x, y) => `今すぐテスト可能なAC ${x} / ${y}`,
    readCountOpenQuestions: (n) => `未回答の質問: ${n}`,
    readCountStale: (n) => `ソース変更: ${n}`,
    readCountNotRewritten: (n) => `未書き直し: ${n}`,
    readCountNotShown: (n) => `未表示のソース: ${n}`,
    readCountAcks: (n) => `レビュー待ちの確認: ${n}`,
    readWarnings: (n) => `警告 ${n} 件`,
    readBadgeStale: (a, b) => (a || b ? `ソース変更（${a ?? '?'} → ${b ?? '?'}）` : 'ソース変更'),
    readBadgeRemoved: 'ソース削除',
    readBadgeNotRewritten: '未書き直し',
    readChangeBefore: '変更前',
    readChangeAfter: '変更後',
    readNoOldText: '旧版なし',
    readPieceGone: 'この部分はソースから削除されました',
    readSourceMode: (mode) => ({ rewritten: '書き直し', dropped: '除外', added: '追加' })[mode],
    readAdded: (reason) => `ソース外の追加: ${reason}`,
    readAck: (note, via, reviewed) =>
      `確認済み: ${note}（${via === 'agent' ? 'エージェント' : '担当者'}）· ${reviewed ? 'レビュー済み' : 'レビュー待ち'}`,
    readIssueCrop: 'デザイン上の位置',
    readIssueContext: '背景',
    readIssueSides: '食い違う2つの記述',
    readIssueImpact: '影響',
    readIssueAsk: 'BrSEへの質問',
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

