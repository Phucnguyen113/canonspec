// Which language each column of a customer's Excel template holds.
//
// The template belongs to the customer, not to the project: its columns are labelled `Logic (VN)`
// and `Logic (JP)`, and its Name cell carries two lines. Those labels describe THAT FILE. Which
// language each one is written in is a fact about the import, declared per import -- so changing a
// project's spec languages can never break its import, and an import can never claim a language
// the project does not write in.

export interface ImportLanguageMap {
  /** Name cell, first line. Also the language matching keys on -- see MatchableItem. */
  nameLine1: string;
  /** Name cell, second line; falls back to line 1 when the cell has only one. */
  nameLine2: string;
  /** The `Logic (VN)` column. */
  logicVn: string;
  /** The `Logic (JP)` column. */
  logicJp: string;
}

// What the template has always meant, so an unchanged file imported into an unchanged project
// behaves exactly as it did before this was declarable.
export const DEFAULT_IMPORT_LANGUAGE_MAP: ImportLanguageMap = {
  nameLine1: 'en',
  nameLine2: 'ja',
  logicVn: 'vi',
  logicJp: 'ja',
};

/** Every language an import will write, so a caller can check them against the project's set. */
export function languagesUsedBy(map: ImportLanguageMap): string[] {
  return [...new Set([map.nameLine1, map.nameLine2, map.logicVn, map.logicJp])];
}
