// Wording of the Excel deliverables. The workbook goes to the client, so it speaks the project's
// primary spec language, not the reader's UI locale: a Japanese client gets Japanese headings even
// when the BrSE who pressed the button runs the app in Vietnamese.
//
// Column labels the Excel importer matches on (ID, Name, Type, Required, Min, Max, Default,
// Format/Placeholder, Logic (XX)) are NOT here: they stay English in every language so a sheet the
// team exported imports back (packages/shared/parse.ts matches them by exact text).

export interface WorkbookLabels {
  specBookTitle: string;
  testBookTitle: string;
  project: string;
  exportedAt: string;
  screenList: string;
  colNo: string;
  colScreenId: string;
  colScreenName: string;
  colStatus: string;
  colItems: string;
  colRules: string;
  colVersion: string;
  colUpdatedAt: string;
  status: Record<string, string>;
  screenId: string;
  screenName: string;
  version: string;
  designs: string;
  noDesign: string;
  items: string;
  validation: string;
  rules: string;
  /** Never 1-2 Latin letters: the importer would read the header row as a section. */
  ruleCode: string;
  ruleName: string;
  history: string;
  colDate: string;
  colAuthor: string;
  colReason: string;
  colChangeRequest: string;
  noHistory: string;
  /** History reason of a screen's first version when nobody wrote one. */
  created: string;
  required: string;
  // Test book
  summary: string;
  colCases: string;
  colOk: string;
  colNg: string;
  colNotRun: string;
  colProgress: string;
  total: string;
  fixture: string;
  noFixture: string;
  colCaseNo: string;
  colArea: string;
  colTargets: string;
  colGiven: string;
  colWhen: string;
  colThen: string;
  colVerify: string;
  colResult: string;
  colTestedOn: string;
  colTester: string;
  colBug: string;
  colNote: string;
  verifyAuto: string;
  verifyManual: string;
  suggested: string;
  /** Marks a test case whose spec changed after it was written. */
  specChanged: string;
  /** Marks a test case whose last result predates a change of the criterion or its spec. */
  retest: string;
  /** Prefix of the earlier result moved into the note of a case to run again. */
  previous: string;
  noCases: string;
  results: [string, string, string, string];
  // Q&A book
  qaBookTitle: string;
  qaNote: string;
  colTarget: string;
  colPriority: string;
  colAsked: string;
  colQuestion: string;
  colAnswer: string;
  colAnsweredBy: string;
  colAnsweredAt: string;
  colResolution: string;
  projectWide: string;
  priority: Record<string, string>;
  questionStatus: Record<string, string>;
  noQuestions: string;
}

const ja: WorkbookLabels = {
  specBookTitle: '画面設計書',
  testBookTitle: 'テスト仕様書',
  project: 'プロジェクト',
  exportedAt: '出力日時',
  screenList: '画面一覧',
  colNo: 'No',
  colScreenId: '画面ID',
  colScreenName: '画面名',
  colStatus: 'ステータス',
  colItems: '項目数',
  colRules: '業務ルール数',
  colVersion: '版',
  colUpdatedAt: '最終更新日',
  status: { draft: '作成中', review: 'レビュー中', approved: '承認済' },
  screenId: '画面ID',
  screenName: '画面名',
  version: '版',
  designs: '画面イメージ',
  noDesign: '（画面イメージなし）',
  items: '項目定義',
  validation: 'Validation',
  rules: '業務ルール',
  ruleCode: 'ルールID',
  ruleName: 'ルール名',
  history: '変更履歴',
  colDate: '日付',
  colAuthor: '変更者',
  colReason: '変更内容・理由',
  colChangeRequest: '変更要求',
  noHistory: '（変更履歴なし）',
  created: '新規作成',
  required: '必須',
  summary: 'サマリー',
  colCases: 'ケース数',
  colOk: 'OK',
  colNg: 'NG',
  colNotRun: '未実施',
  colProgress: '消化率',
  total: '合計',
  fixture: '共通テストデータ',
  noFixture: '（共通テストデータなし）',
  colCaseNo: 'No',
  colArea: '区分',
  colTargets: '確認対象',
  colGiven: '前提条件',
  colWhen: '操作手順',
  colThen: '期待結果',
  colVerify: '確認方法',
  colResult: '結果',
  colTestedOn: '実施日',
  colTester: '実施者',
  colBug: 'バグID',
  colNote: '備考',
  verifyAuto: '自動',
  verifyManual: '手動',
  suggested: '未確定',
  specChanged: '仕様変更・要見直し',
  retest: '要再テスト',
  previous: '前回',
  noCases: '（受入基準なし）',
  results: ['OK', 'NG', '保留', '対象外'],
  qaBookTitle: '質問管理表',
  qaNote: '黄色の欄（回答・回答者・回答日）にご記入のうえ、ご返送ください。',
  colTarget: '対象項目',
  colPriority: '優先度',
  colAsked: '起票日',
  colQuestion: '質問',
  colAnswer: '回答',
  colAnsweredBy: '回答者',
  colAnsweredAt: '回答日',
  colResolution: '対応内容',
  projectWide: '（全体）',
  priority: { high: '高', normal: '中', low: '低' },
  questionStatus: { open: '未回答', answered: '回答済', closed: 'クローズ' },
  noQuestions: '（質問なし）',
};

const vi: WorkbookLabels = {
  specBookTitle: 'Tài liệu đặc tả màn hình',
  testBookTitle: 'Đặc tả kiểm thử',
  project: 'Dự án',
  exportedAt: 'Thời điểm xuất',
  screenList: 'Danh sách màn hình',
  colNo: 'STT',
  colScreenId: 'Mã màn',
  colScreenName: 'Tên màn',
  colStatus: 'Trạng thái',
  colItems: 'Số mục',
  colRules: 'Số quy tắc',
  colVersion: 'Phiên bản',
  colUpdatedAt: 'Cập nhật lần cuối',
  status: { draft: 'Nháp', review: 'Đang duyệt', approved: 'Đã duyệt' },
  screenId: 'Mã màn',
  screenName: 'Tên màn',
  version: 'Phiên bản',
  designs: 'Thiết kế',
  noDesign: '(chưa có thiết kế)',
  items: 'Mục spec',
  validation: 'Validation',
  rules: 'Quy tắc nghiệp vụ',
  ruleCode: 'Mã quy tắc',
  ruleName: 'Tên quy tắc',
  history: 'Lịch sử thay đổi',
  colDate: 'Ngày',
  colAuthor: 'Người sửa',
  colReason: 'Nội dung / lý do',
  colChangeRequest: 'Change request',
  noHistory: '(chưa có lịch sử)',
  created: 'Tạo mới',
  required: 'Bắt buộc',
  summary: 'Tổng hợp',
  colCases: 'Số case',
  colOk: 'OK',
  colNg: 'NG',
  colNotRun: 'Chưa chạy',
  colProgress: 'Tiến độ',
  total: 'Tổng',
  fixture: 'Dữ liệu test dùng chung',
  noFixture: '(chưa có dữ liệu test dùng chung)',
  colCaseNo: 'No',
  colArea: 'Khu vực',
  colTargets: 'Mục kiểm tra',
  colGiven: 'Điều kiện',
  colWhen: 'Thao tác',
  colThen: 'Kết quả mong đợi',
  colVerify: 'Cách kiểm',
  colResult: 'Kết quả',
  colTestedOn: 'Ngày test',
  colTester: 'Người test',
  colBug: 'Mã bug',
  colNote: 'Ghi chú',
  verifyAuto: 'Tự động',
  verifyManual: 'Thủ công',
  suggested: 'chưa xác nhận',
  specChanged: 'spec đã đổi, cần xem lại',
  retest: 'cần test lại',
  previous: 'Lần trước',
  noCases: '(chưa có tiêu chí nghiệm thu)',
  results: ['OK', 'NG', 'Tạm hoãn', 'Không áp dụng'],
  qaBookTitle: 'Bảng hỏi đáp (Q&A)',
  qaNote: 'Vui lòng điền vào các ô màu vàng (trả lời, người trả lời, ngày trả lời) rồi gửi lại.',
  colTarget: 'Mục liên quan',
  colPriority: 'Ưu tiên',
  colAsked: 'Ngày hỏi',
  colQuestion: 'Câu hỏi',
  colAnswer: 'Trả lời',
  colAnsweredBy: 'Người trả lời',
  colAnsweredAt: 'Ngày trả lời',
  colResolution: 'Xử lý',
  projectWide: '(toàn dự án)',
  priority: { high: 'Cao', normal: 'Trung bình', low: 'Thấp' },
  questionStatus: { open: 'Chưa trả lời', answered: 'Đã trả lời', closed: 'Đã đóng' },
  noQuestions: '(chưa có câu hỏi)',
};

const en: WorkbookLabels = {
  specBookTitle: 'Screen specification',
  testBookTitle: 'Test specification',
  project: 'Project',
  exportedAt: 'Exported at',
  screenList: 'Screen list',
  colNo: 'No',
  colScreenId: 'Screen ID',
  colScreenName: 'Screen name',
  colStatus: 'Status',
  colItems: 'Items',
  colRules: 'Rules',
  colVersion: 'Version',
  colUpdatedAt: 'Last updated',
  status: { draft: 'Draft', review: 'In review', approved: 'Approved' },
  screenId: 'Screen ID',
  screenName: 'Screen name',
  version: 'Version',
  designs: 'Design',
  noDesign: '(no design)',
  items: 'Items',
  validation: 'Validation',
  rules: 'Business rules',
  ruleCode: 'Rule ID',
  ruleName: 'Rule',
  history: 'Change history',
  colDate: 'Date',
  colAuthor: 'Changed by',
  colReason: 'Change / reason',
  colChangeRequest: 'Change request',
  noHistory: '(no history yet)',
  created: 'Created',
  required: 'Required',
  summary: 'Summary',
  colCases: 'Cases',
  colOk: 'OK',
  colNg: 'NG',
  colNotRun: 'Not run',
  colProgress: 'Progress',
  total: 'Total',
  fixture: 'Shared test data',
  noFixture: '(no shared test data)',
  colCaseNo: 'No',
  colArea: 'Area',
  colTargets: 'Checks',
  colGiven: 'Given',
  colWhen: 'When',
  colThen: 'Then',
  colVerify: 'Verified by',
  colResult: 'Result',
  colTestedOn: 'Tested on',
  colTester: 'Tester',
  colBug: 'Bug ID',
  colNote: 'Note',
  verifyAuto: 'Automated',
  verifyManual: 'Manual',
  suggested: 'not confirmed',
  specChanged: 'spec changed, review',
  retest: 'retest',
  previous: 'Previous',
  noCases: '(no acceptance criteria)',
  results: ['OK', 'NG', 'On hold', 'N/A'],
  qaBookTitle: 'Q&A sheet',
  qaNote: 'Please fill in the yellow cells (answer, answered by, date) and send the file back.',
  colTarget: 'Item',
  colPriority: 'Priority',
  colAsked: 'Asked on',
  colQuestion: 'Question',
  colAnswer: 'Answer',
  colAnsweredBy: 'Answered by',
  colAnsweredAt: 'Answered on',
  colResolution: 'Resolution',
  projectWide: '(whole project)',
  priority: { high: 'High', normal: 'Normal', low: 'Low' },
  questionStatus: { open: 'Open', answered: 'Answered', closed: 'Closed' },
  noQuestions: '(no questions)',
};

const BY_LANGUAGE: Record<string, WorkbookLabels> = { ja, vi, en };

/** The project's primary language when we have wording for it, else English. */
export function workbookLabels(language: string): WorkbookLabels {
  return BY_LANGUAGE[language] ?? en;
}

/** The short tag the customer template uses for a language: VN, JP, EN, … */
export function languageTag(language: string): string {
  const short: Record<string, string> = { vi: 'VN', ja: 'JP', en: 'EN', ko: 'KR', zh: 'CN' };
  return short[language] ?? language.toUpperCase();
}

/** `Logic (VN)` / `Logic (JP)` are the importer's own column names; other languages follow the same shape. */
export function logicColumnLabel(language: string): string {
  return `Logic (${languageTag(language)})`;
}
