import { composeSpecWorkbook } from './compose-spec-workbook';
import { composeTestWorkbook } from './compose-test-workbook';
import { composeQaWorkbook } from './compose-qa-workbook';
import { workbookLabels } from './labels';
import { loadQaWorkbookData, loadSpecWorkbookData, loadTestWorkbookData, loadWorkbookProject } from './load-workbook-data';

export type WorkbookKind = 'spec' | 'test' | 'qa';
export const WORKBOOK_KINDS: WorkbookKind[] = ['spec', 'test', 'qa'];

export interface BuiltWorkbook {
  buffer: Buffer;
  fileName: string;
  /** Counts for a one-line summary (the MCP tool and the CLI print it). */
  screens: number;
  rows: number;
}

/** "経費精算システム_画面設計書_20261120.xlsx": the project name kept as written (Japanese
 * clients file these by name), only characters no file system accepts replaced. */
export function workbookFileName(projectName: string, title: string, at: Date): string {
  const safe = (s: string) => s.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').replace(/\s+/g, ' ').trim().slice(0, 80) || 'project';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${safe(projectName)}_${safe(title)}_${at.getFullYear()}${p(at.getMonth() + 1)}${p(at.getDate())}.xlsx`;
}

/** null when the project does not exist. */
export interface BuildWorkbookOptions {
  /** Q&A sheet only: just the questions still waiting for the client (status open). */
  openOnly?: boolean;
}

export async function buildWorkbook(projectId: string, kind: WorkbookKind, now = new Date(), options: BuildWorkbookOptions = {}): Promise<BuiltWorkbook | null> {
  const project = await loadWorkbookProject(projectId);
  if (!project) return null;
  const labels = workbookLabels(project.primaryLanguage);
  if (kind === 'spec') {
    const data = await loadSpecWorkbookData(project, now);
    const wb = composeSpecWorkbook(data, labels);
    return {
      buffer: Buffer.from(await wb.xlsx.writeBuffer()),
      fileName: workbookFileName(project.name, labels.specBookTitle, now),
      screens: data.screens.length,
      rows: data.screens.reduce((n, s) => n + s.items.length + s.rules.length, 0),
    };
  }
  if (kind === 'qa') {
    const data = await loadQaWorkbookData(project, now, options.openOnly ?? false);
    const wb = composeQaWorkbook(data, labels);
    return {
      buffer: Buffer.from(await wb.xlsx.writeBuffer()),
      fileName: workbookFileName(project.name, labels.qaBookTitle, now),
      screens: new Set(data.rows.map((r) => r.screenCode)).size,
      rows: data.rows.length,
    };
  }
  const data = await loadTestWorkbookData(project, now);
  const wb = composeTestWorkbook(data, labels);
  return {
    buffer: Buffer.from(await wb.xlsx.writeBuffer()),
    fileName: workbookFileName(project.name, labels.testBookTitle, now),
    screens: data.screens.length,
    rows: data.screens.reduce((n, s) => n + s.cases.length, 0),
  };
}
