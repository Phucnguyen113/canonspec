import { expect, test } from '@playwright/test';
import { renderFlowHtml, specMarkdownToHtml, specMarkdownToText, type FlowPageLabels } from '../render-flow-html';
import { renderIndexHtml, type IndexLabels, type IndexModel } from '../render-index-html';

const labels: FlowPageLabels = { stepN: 'Step {n}', external: 'External', broken: 'Screen deleted', backToIndex: 'Index', purpose: 'Purpose' };

test('flow page renders the three step kinds and links screens relatively', () => {
  const html = renderFlowHtml({
    code: 'FL-01',
    name: 'Order <b>',
    purposeHtml: '<p>why</p>',
    status: 'approved',
    lang: 'en',
    labels,
    steps: [
      { n: 1, kind: 'screen', actor: 'Customer', screenHref: '../screens/A_01.html', screenLabel: 'A_01 Cart', title: null, targetLabel: null, noteHtml: '<p>n1</p>' },
      { n: 2, kind: 'external', actor: null, screenHref: null, screenLabel: null, title: 'VNPay', targetLabel: null, noteHtml: '' },
      { n: 3, kind: 'broken', actor: null, screenHref: null, screenLabel: null, title: null, targetLabel: 'X_09 Gone', noteHtml: '' },
    ],
  });
  expect(html).toContain('href="../screens/A_01.html"');
  expect(html).toContain('A_01 Cart');
  expect(html).toContain('Customer');
  expect(html).toContain('Step 1');
  expect(html).toContain('VNPay');
  expect(html).toContain('External');
  expect(html).toContain('X_09 Gone');
  expect(html).toContain('Screen deleted');
  expect(html).toContain('Order &lt;b&gt;');
  expect(html).toContain('<p>why</p>');
  expect(html).toContain('<p>n1</p>');
  expect(html).toContain('href="../index.html"');
  expect(html).toContain('<span class="tag approved">approved</span>');
  expect(html).toContain('<html lang="en">');
});

test('a screen step whose screen is not in the bundle shows its label without a link', () => {
  const html = renderFlowHtml({
    code: 'FL-02',
    name: 'Pay',
    purposeHtml: '',
    status: 'draft',
    lang: 'en',
    labels,
    steps: [{ n: 1, kind: 'screen', actor: null, screenHref: null, screenLabel: 'A_02 <Pay>', title: null, targetLabel: null, noteHtml: '' }],
  });
  expect(html).toContain('A_02 &lt;Pay&gt;');
  expect(html).not.toContain('../screens/');
  expect(html).not.toContain(labels.purpose);
});

test.describe('specMarkdownToHtml', () => {
  const hrefFor = (kind: string, id: string) => (kind === 'screen' && id === 's1' ? '../screens/A_01.html' : undefined);
  const labelFor = (kind: string, _id: string, fallback: string) => (kind === 'shared' ? 'rule' : kind === 'screen' ? 'A_01 Cart' : fallback);

  test('renders paragraphs, lists, bold, code and refs with escaping', () => {
    const html = specMarkdownToHtml(
      'Hello **<b>** `x<y`\nnext line\n\n- one [@A](spec:screen/s1)\n  - sub\n- two [@CS-03 Secret](spec:shared/cs)\n\n3. three [@gone](spec:node/n9)',
      hrefFor,
      labelFor,
    );
    expect(html).toContain('<p>Hello <strong>&lt;b&gt;</strong> <code>x&lt;y</code><br>next line</p>');
    expect(html).toContain('<a class="ref" href="../screens/A_01.html">A_01 Cart</a>');
    expect(html).toContain('<ul><li>one');
    expect(html).toContain('<ul><li>sub</li></ul>');
    expect(html).toContain('<span class="ref">rule</span>');
    expect(html).toContain('<ol start="3"><li>three <span class="ref">gone</span></li></ol>');
    expect(html).not.toContain('CS-03');
    expect(html).not.toContain('Secret');
  });

  test('returns an empty string for empty input', () => {
    expect(specMarkdownToHtml('', hrefFor, labelFor)).toBe('');
  });

  test('flattens to one line of plain text for a table cell, refs relabelled', () => {
    expect(specMarkdownToText('Pay **now** via [@CS-03 Secret](spec:shared/cs)\n\n- see [@A](spec:screen/s1)', labelFor)).toBe('Pay now via rule see A_01 Cart');
  });
});

// Copied from index-renderer.test.ts, plus the keys the overview and flow table need.
const INDEX_LABELS: IndexLabels = {
  heading: 'Screen specifications',
  exportedAt: 'Exported',
  screenCount: 'Screens',
  colScreenId: 'ID',
  colName: 'Screen',
  colStatus: 'Status',
  colItems: 'Items',
  skippedHeading: 'Not exported',
  skippedNoDesign: 'No design imported yet',
  skippedBuildFailed: 'Export failed',
  emptyState: 'No screen in this project can be exported yet.',
  offlineNote: 'Every file in this bundle opens offline.',
  overview: 'Project overview',
  actors: 'Actors',
  flows: 'Business flows',
  flowColCode: 'Code',
  flowColName: 'Flow',
  flowColPurpose: 'Purpose',
  flowColActors: 'Actors',
  flowColStatus: 'Status',
};

function makeModel(overrides: Partial<IndexModel> = {}): IndexModel {
  return {
    projectName: 'Recruit Portal',
    exportedAt: '2026-08-28',
    lang: 'en',
    screens: [
      { slug: 'Ad_CL_001', screenId: 'Ad_CL_001', name: 'Login', status: 'approved', itemCount: 12 },
      { slug: 'Ad_CL_002', screenId: 'Ad_CL_002', name: 'Candidate profile', status: 'draft', itemCount: 31 },
    ],
    skipped: [],
    overview: null,
    flows: [],
    labels: INDEX_LABELS,
    ...overrides,
  };
}

test('index renders overview and the flow table before the screens', () => {
  const html = renderIndexHtml(
    makeModel({
      screens: [],
      overview: { bodyHtml: '<p>Goal</p>', actors: [{ name: 'Admin <x>', descriptionHtml: '<p>runs it</p>' }] },
      flows: [{ slug: 'FL-01', code: 'FL-01', name: 'Order', purpose: 'why', actors: ['Admin'], status: 'review' }],
    }),
  );
  expect(html).toContain('href="./flows/FL-01.html"');
  expect(html.indexOf('Goal')).toBeLessThan(html.indexOf('FL-01'));
  expect(html).toContain(INDEX_LABELS.overview);
  expect(html).toContain(INDEX_LABELS.actors);
  expect(html).toContain('Admin &lt;x&gt;');
  expect(html).toContain('<p>runs it</p>');
  expect(html).toContain('<span class="tag review">review</span>');
});

test('the flow table sits before the screen table', () => {
  const html = renderIndexHtml(makeModel({ flows: [{ slug: 'FL-01', code: 'FL-01', name: 'Order', purpose: '', actors: [], status: 'draft' }] }));
  expect(html.indexOf('./flows/FL-01.html')).toBeLessThan(html.indexOf('./screens/Ad_CL_001.html'));
  // No overview: no overview heading even though there are flows.
  expect(html).not.toContain(INDEX_LABELS.overview);
});

test('index without overview and flows renders no prologue', () => {
  const html = renderIndexHtml(makeModel());
  expect(html).not.toContain('flows/');
  expect(html).not.toContain(INDEX_LABELS.overview);
  expect(html).not.toContain(INDEX_LABELS.flows);
  expect(html).not.toContain(INDEX_LABELS.actors);
  expect(html).toContain('href="./screens/Ad_CL_001.html"');
});
