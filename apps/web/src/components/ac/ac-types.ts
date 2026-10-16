import type { LocMap } from '@screen-spec/shared';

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
};

export type AcLabels = {
  fixtureTitle: string;
  fixtureEmpty: string;
  uncoveredLine: string;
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
  copyForQa: string;
  copied: string;
  copyFailed: string;
  empty: string;
  noMatch: string;
  clearFilters: string;
  countLine: string;
  tsvHeaders: [string, string, string, string, string, string, string];
};
