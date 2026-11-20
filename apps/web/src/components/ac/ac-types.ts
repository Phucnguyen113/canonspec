import type { LocMap } from '@canonspec/shared';

export type AcRuleRef = { id: string; code: string; name: LocMap };

export type AcRowData = {
  id: string;
  code: string;
  sectionId: string | null;
  given: string;
  when: string;
  then: string;
  verify: string;
  status: string;
  updatedAt: string;
  targetIds: string[];
  targets: AcRuleRef[];
  /** Latest QA result imported from the test specification workbook. */
  lastResult?: { result: string; testedAt: string | null; tester: string | null; bugId: string | null; note: string | null } | null;
  /** Set when the spec of a target changed after this criterion was last edited. */
  specChangedAt?: string | null;
};

export type AcLabels = {
  fixtureTitle: string;
  fixtureEmpty: string;
  uncoveredLine: string;
  uncoveredLineOne: string;
  allCovered: string;
  lastEdited: string;
  showCodes: string;
  filterSection: string;
  filterRule: string;
  filterStatus: string;
  filterVerify: string;
  filterAll: string;
  noSection: string;
  statusSuggested: string;
  statusConfirmed: string;
  verifyAuto: string;
  verifyManual: string;
  given: string;
  when: string;
  then: string;
  noTarget: string;
  suggestedBadge: string;
  /** Labels of a QA result: ok, ng, hold, na. */
  result: Record<string, string>;
  specChanged: string;
  specChangedTitle: string;

  copyForQa: string;
  copied: string;
  copyFailed: string;
  empty: string;
  noMatch: string;
  clearFilters: string;
  countLine: string;
  addAc: string;
  addAcForRule: string;
  editAc: string;
  save: string;
  saving: string;
  cancel: string;
  deleteAc: string;
  deleteConfirm: string;
  confirmOne: string;
  confirmAll: string;
  moveUp: string;
  moveDown: string;
  insertRef: string;
  targetsLabel: string;
  addTarget: string;
  removeTarget: string;
  sectionLabel: string;
  verifyLabel: string;
  newAcTitle: string;
  fixtureEdit: string;
  fixtureSave: string;
  fixtureCancel: string;
  fixturePlaceholder: string;
  errConflict: string;
  deletedWhileEditing: string;
  errFixtureConflict: string;
  reload: string;
  errTarget: string;
  errEmpty: string;
  errInvalid: string;
  errGeneric: string;
  reorderHint: string;
  targetSearch: string;
  tsvHeaders: [string, string, string, string, string, string, string];
};
