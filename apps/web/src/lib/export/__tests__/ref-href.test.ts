import { test, expect } from '@playwright/test';
import type { SpecRefTarget } from '@screen-spec/shared';
import { exportRefHref, rebaseExportHref } from '../screen-slug';

const slugs = new Map([['sB', 'Ad_B']]);
const target = (o: Partial<SpecRefTarget>): SpecRefTarget => ({ key: 'node:b5', kind: 'node', id: 'b5', prefix: '', name: '', label: '', screenId: 'sB', exported: true, ...o });

test('links an exported item on another screen of the bundle to its file and item', () => {
  expect(exportRefHref(slugs, target({}))).toBe('./Ad_B.html?item=b5');
  expect(exportRefHref(slugs, target({ key: 'screen:sB', kind: 'screen', id: 'sB' }))).toBe('./Ad_B.html');
});

test('gives no link for an unexported target, a screen missing from the bundle, or a shared spec', () => {
  expect(exportRefHref(slugs, target({ exported: false }))).toBeUndefined();
  expect(exportRefHref(slugs, target({ screenId: 'sZ' }))).toBeUndefined();
  expect(exportRefHref(slugs, target({ key: 'shared:c', kind: 'shared', id: 'c', screenId: undefined }))).toBeUndefined();
});

test('links a flow to its page under flows/ when the bundle has it, and never links an actor', () => {
  const flowSlugs = new Map([['f1', 'FL-01']]);
  const flow = target({ key: 'flow:f1', kind: 'flow', id: 'f1', screenId: undefined });
  expect(exportRefHref(slugs, flow, flowSlugs)).toBe('../flows/FL-01.html');
  expect(exportRefHref(slugs, target({ key: 'flow:f9', kind: 'flow', id: 'f9', screenId: undefined }), flowSlugs)).toBeUndefined();
  expect(exportRefHref(slugs, flow)).toBeUndefined();
  expect(exportRefHref(slugs, target({ key: 'actor:a1', kind: 'actor', id: 'a1', screenId: undefined }), flowSlugs)).toBeUndefined();
});

test('rebases a screens/-relative href for pages that live elsewhere in the bundle', () => {
  expect(rebaseExportHref('./Ad_B.html?item=b5', 'flows')).toBe('../screens/Ad_B.html?item=b5');
  expect(rebaseExportHref('../flows/FL-01.html', 'flows')).toBe('../flows/FL-01.html');
  expect(rebaseExportHref('./Ad_B.html', 'root')).toBe('./screens/Ad_B.html');
  expect(rebaseExportHref('../flows/FL-01.html', 'root')).toBe('./flows/FL-01.html');
});
