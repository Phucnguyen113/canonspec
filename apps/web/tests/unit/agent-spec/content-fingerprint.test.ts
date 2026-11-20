import { describe, expect, it } from 'vitest';
import type { AgentSpecContent } from '@canonspec/shared';
import { specContentFingerprint } from '@/lib/agent-spec/content-fingerprint';

function fixture(): AgentSpecContent {
  return {
    project: { id: 'p1', name: 'P', languages: ['en'], primaryLanguage: 'en' },
    screen: { id: 's1', screenCode: 'SC-1', name: 'Login', description: 'desc', status: 'draft' },
    designs: [{ id: 'd1', label: 'v1', imageUrl: 'x.png', order: 0 }] as unknown as AgentSpecContent['designs'],
    sections: [
      { id: 'sec1', code: 'A', name: { en: 'Form' }, order: 0 },
      { id: 'sec2', code: 'B', name: { en: 'Footer' }, order: 1 },
    ],
    items: [
      {
        id: 'i1', badge: 1, itemType: 'input', name: { en: 'Email' }, sectionId: 'sec1',
        designId: 'd1', anchorStatus: 'confirmed', status: 'draft', figmaNodeId: 'f1',
        bbox: { x: 0, y: 0, w: 0.1, h: 0.1 },
        spec: { required: true, logic: { en: 'must be email' } },
      },
      {
        id: 'i2', badge: 2, itemType: 'button', name: { en: 'Submit' }, sectionId: 'sec1',
        anchorStatus: 'none', status: 'draft', spec: { required: false, logic: { en: 'submits' } },
      },
      {
        id: 'i3', badge: 3, itemType: 'link', name: { en: 'Help' }, sectionId: 'sec2',
        anchorStatus: 'none', status: 'draft',
      },
    ],
  } as unknown as AgentSpecContent;
}

const fp = (c: AgentSpecContent) => specContentFingerprint(c);
const clone = () => structuredClone(fixture());

describe('specContentFingerprint', () => {
  it('is a stable 16-hex string', () => {
    expect(fp(fixture())).toMatch(/^[0-9a-f]{16}$/);
    expect(fp(fixture())).toBe(fp(fixture()));
  });

  it('matches after a JSON round trip (stored jsonb)', () => {
    expect(fp(JSON.parse(JSON.stringify(fixture())))).toBe(fp(fixture()));
  });

  const changes: [string, (c: AgentSpecContent) => void][] = [
    ['spec.logic', (c) => { c.items[0].spec!.logic = { en: 'other' }; }],
    ['item name', (c) => { c.items[0].name = { en: 'Mail' }; }],
    ['item sectionId', (c) => { c.items[0].sectionId = 'sec2'; }],
    ['item status', (c) => { c.items[0].status = 'review'; }],
    ['sharedSpecId', (c) => { c.items[0].sharedSpecId = 'ss1'; }],
    ['section name', (c) => { c.sections[0].name = { en: 'Body' }; }],
    ['screen description', (c) => { c.screen.description = 'new'; }],
  ];
  it.each(changes)('changes when %s changes', (_n, mutate) => {
    const c = clone();
    mutate(c);
    expect(fp(c)).not.toBe(fp(fixture()));
  });

  const same: [string, (c: AgentSpecContent) => void][] = [
    ['screen.status', (c) => { c.screen.status = 'approved'; }],
    ['bbox', (c) => { (c.items[0] as { bbox?: unknown }).bbox = { x: 0.5, y: 0.5, w: 0.2, h: 0.2 }; }],
    ['anchorStatus', (c) => { c.items[0].anchorStatus = 'stale' as never; }],
    ['designId', (c) => { c.items[0].designId = 'd9'; }],
    ['figmaNodeId', (c) => { (c.items[0] as { figmaNodeId?: string }).figmaNodeId = 'zz'; }],
    ['designs list', (c) => { c.designs = []; }],
  ];
  it.each(same)('ignores %s', (_n, mutate) => {
    const c = clone();
    mutate(c);
    expect(fp(c)).toBe(fp(fixture()));
  });

  it('ignores item array order', () => {
    const c = clone();
    c.items.reverse();
    expect(fp(c)).toBe(fp(fixture()));
  });
});
