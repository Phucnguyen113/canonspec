import { describe, expect, it } from 'vitest';
import type { ExportInclusionInput } from '../export-inclusion';
import {
  agentSpecItemInclusion,
  buildAppUrl,
  buildItemUrl,
  designComparePath,
  itemLinkTarget,
  itemPath,
  parseAppUrlBase,
  pickUrlLocale,
  screenBoardPath,
  withItemParam,
} from '../item-url';

const exportedDesignItem: ExportInclusionInput = {
  include: true,
  specScope: 'node',
  anchorStatus: 'confirmed',
  status: 'draft',
  hasBbox: true,
  hasDesign: true,
  hasSpec: true,
};

describe('parseAppUrlBase', () => {
  it('keeps only the origin of NEXTAUTH_URL', () => {
    expect(parseAppUrlBase('https://example.com/canonspec/api/auth', '/canonspec')).toEqual({
      origin: 'https://example.com',
      basePath: '/canonspec',
    });
  });

  it('normalises an empty, slash-less or slash-terminated base path', () => {
    expect(parseAppUrlBase('http://localhost:3000', undefined).basePath).toBe('');
    expect(parseAppUrlBase('http://localhost:3000', '').basePath).toBe('');
    expect(parseAppUrlBase('http://localhost:3000', 'canonspec/').basePath).toBe('/canonspec');
  });

  it('throws when NEXTAUTH_URL is missing or not a URL', () => {
    expect(() => parseAppUrlBase(undefined, '')).toThrow('NEXTAUTH_URL');
    expect(() => parseAppUrlBase('not a url', '')).toThrow('NEXTAUTH_URL');
  });
});

describe('pickUrlLocale', () => {
  it('uses the language when it is a UI locale, else the fallback', () => {
    expect(pickUrlLocale('ja', 'vi')).toBe('ja');
    expect(pickUrlLocale('ko', 'vi')).toBe('vi');
    expect(pickUrlLocale(undefined, 'vi')).toBe('vi');
  });
});

describe('itemLinkTarget', () => {
  it('links an exported design item to the viewer', () => {
    expect(itemLinkTarget(exportedDesignItem)).toBe('view');
  });

  it('links an unconfirmed anchor to curate', () => {
    expect(itemLinkTarget({ ...exportedDesignItem, anchorStatus: 'suggested' })).toBe('curate');
  });

  it('links a published business-logic item to the viewer and a draft one to curate', () => {
    const logic = { ...exportedDesignItem, specScope: 'screen', anchorStatus: 'none', hasBbox: false, hasDesign: false };
    expect(itemLinkTarget({ ...logic, status: 'review' })).toBe('view');
    expect(itemLinkTarget({ ...logic, status: 'draft' })).toBe('curate');
  });
});

describe('agentSpecItemInclusion', () => {
  it('maps an agent item onto the export predicate input', () => {
    expect(
      agentSpecItemInclusion({
        id: 'n',
        badge: 1,
        itemType: 'Text',
        name: { vi: '', en: '', ja: '' },
        anchorStatus: 'confirmed',
        status: 'draft',
        designId: 'd',
        bbox: { x: 0, y: 0, w: 1, h: 1 },
      }),
    ).toEqual({ ...exportedDesignItem, hasSpec: false });
  });
});

describe('buildItemUrl', () => {
  it('builds origin + base path + locale + route + ?item=', () => {
    const base = parseAppUrlBase('https://example.com/canonspec/api/auth', '/canonspec');
    expect(buildItemUrl(base, { projectId: 'p1', screenId: 's1', nodeId: 'n1', target: 'view', locale: 'vi' })).toBe(
      'https://example.com/canonspec/vi/projects/p1/screens/s1/view?item=n1',
    );
  });

  it('encodes ids', () => {
    const base = parseAppUrlBase('http://localhost:3000', '');
    expect(buildItemUrl(base, { projectId: 'p 1', screenId: 's/1', nodeId: 'n&1', target: 'curate', locale: 'en' })).toBe(
      'http://localhost:3000/en/projects/p%201/screens/s%2F1/curate?item=n%261',
    );
  });
});

// The copy-link buttons build on this path: the app prefixes location.origin + withBasePath.
describe('itemPath', () => {
  it('is locale + route + ?item=, with no origin or base path', () => {
    expect(itemPath({ projectId: 'p1', screenId: 's1', nodeId: 'n1', target: 'view', locale: 'ja' })).toBe(
      '/ja/projects/p1/screens/s1/view?item=n1',
    );
  });

  it('encodes ids', () => {
    expect(itemPath({ projectId: 'p 1', screenId: 's/1', nodeId: 'n&1', target: 'curate', locale: 'en' })).toBe(
      '/en/projects/p%201/screens/s%2F1/curate?item=n%261',
    );
  });
});

// Keeps the address bar on the selected item, so copying the URL by hand also works.
describe('withItemParam', () => {
  it('sets ?item= and keeps the other params', () => {
    expect(withItemParam('?design=d1', 'n1')).toBe('?design=d1&item=n1');
  });

  it('replaces an existing ?item=', () => {
    expect(withItemParam('?item=old&design=d1', 'n 2')).toBe('?item=n+2&design=d1');
  });

  it('removes ?item= on deselect, leaving no bare "?"', () => {
    expect(withItemParam('?item=n1', null)).toBe('');
    expect(withItemParam('?design=d1&item=n1', null)).toBe('?design=d1');
  });
});

// Links an agent opens for review after a design push or a spec change (2026-11-18-open-review-page).
describe('screen and compare links', () => {
  it('screenBoardPath is the curate board, with ?design= when given', () => {
    expect(screenBoardPath({ projectId: 'p1', screenId: 's1', locale: 'en' })).toBe('/en/projects/p1/screens/s1/curate');
    expect(screenBoardPath({ projectId: 'p1', screenId: 's1', locale: 'en', designId: 'd 1' })).toBe(
      '/en/projects/p1/screens/s1/curate?design=d%201',
    );
  });

  it('designComparePath is the design history compare page', () => {
    expect(designComparePath({ projectId: 'p1', screenId: 's1', designId: 'd1', locale: 'vi' })).toBe(
      '/vi/projects/p1/screens/s1/designs/d1/compare',
    );
  });

  it('encodes ids', () => {
    expect(designComparePath({ projectId: 'p 1', screenId: 's/1', designId: 'd&1', locale: 'ja' })).toBe(
      '/ja/projects/p%201/screens/s%2F1/designs/d%261/compare',
    );
  });

  it('buildAppUrl prefixes origin and base path', () => {
    expect(buildAppUrl({ origin: 'https://x.dev', basePath: '/canonspec' }, '/en/a')).toBe('https://x.dev/canonspec/en/a');
  });

  it('a spec language that is not a UI locale falls back', () => {
    expect(pickUrlLocale('ko', 'en')).toBe('en');
  });
});
