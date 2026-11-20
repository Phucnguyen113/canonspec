import { describe, expect, it } from 'vitest';
import type { AgentSpecItem } from '../render-agent-spec';
import { REPO_SPEC_NOTICE, renderRepoSpecFiles, repoAnchorId, type RepoChangeRequest, type RepoSpecInput } from '../render-repo-spec';

// Every database id is built from `p`, so one fixture can be rendered under two id sets and the
// output compared: the files must not depend on ids at all.
function makeInput(p: string, opts: { stamp?: string } = {}): RepoSpecInput {
  const stamp = opts.stamp ?? '2026-11-18T00:00:00.000Z';
  const ids = {
    cart: `${p}scr-cart`,
    auth: `${p}scr-auth`,
    qty: `${p}node-qty`,
    total: `${p}node-total`,
    rule: `${p}node-rule`,
    login: `${p}node-login`,
    secMain: `${p}sec-main`,
    secAuth: `${p}sec-auth`,
    design: `${p}design-cart`,
    shared: `${p}shared-limit`,
    flow: `${p}flow-buy`,
    actor: `${p}actor-customer`,
  };
  const project = { id: `${p}project`, name: 'Cửa hàng', languages: ['vi', 'en'], primaryLanguage: 'vi' };
  const cartItems: AgentSpecItem[] = [
    {
      id: ids.qty,
      badge: 3,
      itemType: 'input',
      name: { vi: 'Số lượng', en: 'Quantity' },
      sectionId: ids.secMain,
      designId: ids.design,
      anchorStatus: 'confirmed',
      status: 'draft',
      specScope: 'node',
      sharedSpecId: ids.shared,
      sharedSpecCode: 'CS-01',
      figmaNodeId: '12:34',
      bbox: { x: 0.1, y: 0.2, w: 0.3, h: 0.05 },
      spec: { required: true, min: '1', max: '10', logic: { vi: 'Nhập số lượng muốn mua.', en: 'Enter the quantity to buy.' } },
    },
    {
      id: ids.total,
      badge: 1,
      itemType: 'text',
      name: { vi: 'Tổng tiền', en: 'Total' },
      sectionId: ids.secMain,
      designId: ids.design,
      anchorStatus: 'suggested',
      status: 'approved',
      spec: {
        required: false,
        logic: {
          vi: [
            `Bằng giá nhân [@#3 Số lượng](spec:node/${ids.qty}).`,
            `Chưa đăng nhập thì mở [@AUTH-02](spec:screen/${ids.auth}) ([@Form đăng nhập](spec:section/${ids.secAuth})).`,
            `Xem [@Ghost](spec:node/${p}deleted-node), [@Màn mặc định](spec:design/${ids.design}), [@CS-01](spec:shared/${ids.shared}).`,
            `Thuộc [@FL-01](spec:flow/${ids.flow}), dành cho [@Khách hàng](spec:actor/${ids.actor}), hỏng [@Lỗi](spec:bogus/x).`,
          ].join('\n'),
          en: 'Price times quantity.',
        },
      },
    },
    {
      id: ids.rule,
      badge: 4,
      ruleNumber: 1,
      itemType: 'rule',
      name: { vi: 'Giới hạn số lượng', en: 'Quantity limit' },
      sectionId: ids.secMain,
      anchorStatus: 'none',
      status: 'review',
      specScope: 'screen',
      spec: { required: false, logic: { vi: 'Không quá 10 sản phẩm mỗi đơn.' } },
    },
  ];
  return {
    changeRequests: [],
    project: { name: project.name, primaryLanguage: 'vi', languages: ['vi', 'en'] },
    overview: {
      body: { vi: 'Ứng dụng bán quần áo.', en: 'A clothes shop.' },
      status: 'approved',
      actors: [{ id: ids.actor, name: { vi: 'Khách hàng' }, description: { vi: 'Người mua hàng.' } }],
    },
    sharedSpecs: [{ id: ids.shared, code: 'CS-01', name: 'Giới hạn đặt hàng', logic: { vi: `Áp dụng cho [@#3 Số lượng](spec:node/${ids.qty}).` } }],
    flows: [
      {
        id: ids.flow,
        code: 'FL-01',
        name: { vi: 'Mua hàng' },
        purpose: { vi: 'Khách mua một món hàng.' },
        status: 'draft',
        steps: [
          { screenId: ids.auth, title: null, targetLabel: 'AUTH-02', note: { vi: 'Đăng nhập trước.' }, actorIds: [ids.actor] },
          { screenId: ids.cart, title: null, targetLabel: 'CART-01', note: { vi: '' }, actorIds: [] },
          { screenId: null, title: { vi: 'Thanh toán qua VNPay' }, targetLabel: null, note: { vi: '' }, actorIds: [] },
          { screenId: null, title: null, targetLabel: 'PAY-03', note: { vi: '' }, actorIds: [] },
        ],
      },
    ],
    screens: [
      {
        spec: {
          project,
          screen: { id: ids.cart, screenCode: 'CART-01', name: 'Giỏ hàng', status: 'approved', description: 'Danh sách hàng đã chọn.' },
          designs: [{ id: ids.design, label: 'Mặc định', width: 375, height: 812, order: 0 }],
          sections: [{ id: ids.secMain, code: 'S1', name: { vi: 'Thông tin đơn', en: 'Order' }, order: 0 }],
          items: cartItems,
          generatedAt: stamp,
          contentFingerprint: `fp-${stamp}`,
        },
        fixture: '| Sản phẩm | Giá |\n|---|---|\n| Áo thun | 100000 |',
        acceptanceCriteria: [
          {
            number: 1,
            given: 'Giỏ có 1 áo thun',
            when: 'nhập 11 vào số lượng',
            then: 'báo lỗi "Tối đa 10"',
            verify: 'auto',
            status: 'confirmed',
            targetNodeIds: [ids.rule, ids.qty],
          },
        ],
      },
      {
        spec: {
          project,
          screen: { id: ids.auth, screenCode: 'AUTH-02', name: 'Đăng nhập', status: 'draft' },
          designs: [],
          sections: [{ id: ids.secAuth, code: 'S1', name: { vi: 'Form đăng nhập' }, order: 0 }],
          items: [{ id: ids.login, badge: 1, itemType: 'button', name: { vi: 'Đăng nhập' }, sectionId: ids.secAuth, anchorStatus: 'none', status: 'draft' }],
          generatedAt: stamp,
          contentFingerprint: `fp-${stamp}`,
        },
        fixture: null,
        acceptanceCriteria: [],
      },
    ],
  };
}

function fileMap(input: RepoSpecInput): Record<string, string> {
  return Object.fromEntries(renderRepoSpecFiles(input).map((f) => [f.path, f.content]));
}

describe('repoAnchorId', () => {
  it.each([
    ['#3', 'item-3'],
    ['BR-2', 'br-2'],
    ['CS-01', 'cs-01'],
    ['FL-01', 'fl-01'],
    ['AC-4', 'ac-4'],
  ])('%s -> %s', (code, anchor) => {
    expect(repoAnchorId(code)).toBe(anchor);
  });
});

describe('renderRepoSpecFiles', () => {
  const files = fileMap(makeInput('a-'));

  it('writes README, _shared and one file per screen, sorted by path', () => {
    expect(renderRepoSpecFiles(makeInput('a-')).map((f) => f.path)).toEqual(['AUTH-02.md', 'CART-01.md', 'README.md', '_shared.md']);
  });

  it('keeps README.md for the index: a screen coded README goes to README-2.md', () => {
    const input = makeInput('a-');
    input.screens = input.screens.map((s, i) => ({
      ...s,
      spec: { ...s.spec, screen: { ...s.spec.screen, screenCode: i === 0 ? 'README' : 'A' } },
    })).slice(0, 2);
    const out = renderRepoSpecFiles(input);
    expect(out.map((f) => f.path)).toEqual(['A.md', 'README-2.md', 'README.md', '_shared.md']);
    expect(out.find((f) => f.path === 'README.md')!.content).toContain('[README](README-2.md)');
  });

  it('starts every file with the notice and ends it with exactly one newline', () => {
    for (const content of Object.values(files)) {
      expect(content.startsWith(`${REPO_SPEC_NOTICE}\n\n> Generated by canonspec sync`)).toBe(true);
      expect(content.endsWith('\n')).toBe(true);
      expect(content.endsWith('\n\n')).toBe(false);
      expect(content).not.toContain('\r');
    }
  });

  it('gives the same bytes when only ids, timestamps and fingerprints change', () => {
    const other = makeInput('b-', { stamp: '2030-01-01T00:00:00.000Z' });
    expect(fileMap(other)).toEqual(files);
  });

  it('gives the same bytes whatever order items, screens, flows and shared specs arrive in', () => {
    const shuffled = makeInput('a-');
    for (const s of shuffled.screens) s.spec.items.reverse();
    shuffled.screens.reverse();
    shuffled.sharedSpecs.push({ id: 'a-shared-z', code: 'CS-00', name: 'Zero', logic: { vi: 'Z' } });
    const withExtra = fileMap(shuffled);
    const ordered = makeInput('a-');
    ordered.sharedSpecs.unshift({ id: 'a-shared-z', code: 'CS-00', name: 'Zero', logic: { vi: 'Z' } });
    expect(withExtra).toEqual(fileMap(ordered));
  });

  it('orders rules by BR number and badge ties by content, never by database id', () => {
    const withTies = (swapIds: boolean) => {
      const input = makeInput('a-');
      const [lo, hi] = swapIds ? ['a-zz', 'a-aa'] : ['a-aa', 'a-zz'];
      const base = { itemType: 'rule', anchorStatus: 'none' as const, status: 'draft', specScope: 'screen' };
      input.screens[0].spec.items.push(
        // ids and badges both sort opposite to the BR numbers
        { ...base, id: `${hi}-rule`, badge: 9, ruleNumber: 2, name: { vi: 'Quy tắc hai' } },
        { ...base, id: `${lo}-rule`, badge: 5, ruleNumber: 3, name: { vi: 'Quy tắc ba' } },
        // same badge; ids sort opposite to the names
        { id: `${hi}-item`, badge: 7, itemType: 'text', name: { vi: 'Alpha' }, anchorStatus: 'none', status: 'draft' },
        { id: `${lo}-item`, badge: 7, itemType: 'text', name: { vi: 'Beta' }, anchorStatus: 'none', status: 'draft' },
      );
      return fileMap(input);
    };
    const cart = withTies(false)['CART-01.md'];
    expect(cart.indexOf('### BR-1 ')).toBeLessThan(cart.indexOf('### BR-2 '));
    expect(cart.indexOf('### BR-2 ')).toBeLessThan(cart.indexOf('### BR-3 '));
    expect(cart.indexOf('— Alpha')).toBeLessThan(cart.indexOf('— Beta'));
    expect(withTies(true)).toEqual(withTies(false));
  });

  it('leaves out urls, spec: links, database ids and agent-only lines', () => {
    const input = makeInput('a-');
    const ids = [
      ...input.screens.flatMap((s) => [s.spec.screen.id, ...s.spec.items.map((i) => i.id), ...s.spec.sections.map((x) => x.id), ...s.spec.designs.map((d) => d.id)]),
      input.sharedSpecs[0].id,
      input.flows[0].id,
      input.overview!.actors[0].id,
      'a-project',
      '12:34',
    ];
    for (const [path, content] of Object.entries(files)) {
      for (const banned of ['http://', 'https://', '](spec:', 'spec:node/', 'Position:', 'Anchor:', 'fingerprint', 'Figma node', '2026-11-18T', ...ids]) {
        expect(content, `${path} contains ${banned}`).not.toContain(banned);
      }
    }
  });

  describe('screen file', () => {
    const cart = files['CART-01.md'];

    it('has the screen header, designs by label and its items in the primary language', () => {
      expect(cart).toContain('# CART-01 — Giỏ hàng');
      expect(cart).toContain('- Status: approved');
      expect(cart).toContain('Danh sách hàng đã chọn.');
      expect(cart).toContain('- Designs: Mặc định');
      expect(cart).toContain('## Thông tin đơn');
      expect(cart).toContain('<a id="item-3"></a>\n### #3 input — Số lượng');
      expect(cart).toContain('- Max: 10');
      expect(cart).toContain('- Min: 1');
      expect(cart).toContain('- Required: yes');
      expect(cart).toContain('Nhập số lượng muốn mua.');
      expect(cart).not.toContain('Enter the quantity to buy.');
      expect(cart).toContain('- Shared spec: [CS-01](_shared.md#cs-01)');
    });

    it('orders items by badge and puts business rules in their own section after the sectioned items', () => {
      expect(cart.indexOf('### #1 text')).toBeLessThan(cart.indexOf('### #3 input'));
      const rules = cart.indexOf('## Business rules');
      expect(rules).toBeGreaterThan(cart.indexOf('### #3 input'));
      expect(cart.indexOf('<a id="br-1"></a>\n### BR-1 rule — Giới hạn số lượng')).toBeGreaterThan(rules);
      expect(cart).toContain('### BR-1 rule — Giới hạn số lượng\n\n- Status: review\n\nLogic:');
    });

    it('turns refs into relative links, and unknown or malformed refs into plain labels', () => {
      expect(cart).toContain('[#3 Số lượng](CART-01.md#item-3)');
      expect(cart).toContain('[AUTH-02](AUTH-02.md)');
      expect(cart).toContain('([Form đăng nhập](AUTH-02.md))');
      expect(cart).toContain('Xem Ghost, [Màn mặc định](CART-01.md), [CS-01](_shared.md#cs-01).');
      expect(cart).toContain('Thuộc [FL-01](README.md#fl-01), dành cho [Khách hàng](README.md#actors), hỏng Lỗi.');
    });

    it('lists the flows the screen is a step of', () => {
      expect(cart).toContain('## Flows\n\n- [FL-01 — Mua hàng](README.md#fl-01) — step 2 of 4');
    });

    it('has the test data and acceptance criteria with linked targets', () => {
      expect(cart).toContain('## Test data\n\n| Sản phẩm | Giá |\n|---|---|\n| Áo thun | 100000 |');
      const ac = cart.slice(cart.indexOf('## Acceptance criteria'));
      expect(ac).toContain('<a id="ac-1"></a>\n### AC-1');
      expect(ac).toContain('- Given: Giỏ có 1 áo thun');
      expect(ac).toContain('- When: nhập 11 vào số lượng');
      expect(ac).toContain('- Then: báo lỗi "Tối đa 10"');
      expect(ac).toContain('- Targets: [#3 Số lượng](CART-01.md#item-3), [BR-1 Giới hạn số lượng](CART-01.md#br-1)');
    });

    it('marks an item with no spec as not written yet', () => {
      expect(files['AUTH-02.md']).toContain('### #1 button — Đăng nhập\n\n- Status: draft\n- Spec: not written yet');
    });
  });

  describe('README', () => {
    const readme = files['README.md'];

    it('has the project, overview, actors and a screens table', () => {
      expect(readme).toContain('# Cửa hàng');
      expect(readme).toContain('Ứng dụng bán quần áo.');
      expect(readme).not.toContain('A clothes shop.');
      expect(readme).toContain('<a id="actors"></a>\n## Actors\n\n- **Khách hàng** — Người mua hàng.');
      expect(readme).toContain('| [AUTH-02](AUTH-02.md) | Đăng nhập | draft |\n| [CART-01](CART-01.md) | Giỏ hàng | approved |');
    });

    it('lists flow steps in order: screen link, external title, deleted screen', () => {
      expect(readme).toContain('<a id="fl-01"></a>\n### FL-01 — Mua hàng');
      expect(readme).toContain(
        [
          '1. [AUTH-02 — Đăng nhập](AUTH-02.md) — Đăng nhập trước. (actors: Khách hàng)',
          '2. [CART-01 — Giỏ hàng](CART-01.md)',
          '3. Thanh toán qua VNPay (outside the app)',
          '4. PAY-03 (screen deleted)',
        ].join('\n'),
      );
    });
  });

  it('_shared.md lists each shared spec under its code with its logic', () => {
    expect(files['_shared.md']).toContain('<a id="cs-01"></a>\n## CS-01 — Giới hạn đặt hàng\n\nÁp dụng cho [#3 Số lượng](CART-01.md#item-3).');
  });
});


describe('change requests in the repository copy', () => {
  const cr = (over: Partial<RepoChangeRequest> = {}): RepoChangeRequest => ({
    number: 2,
    code: 'CR-2',
    title: 'Limit quantity',
    reason: 'Support asked.\nSecond line.',
    status: 'approved',
    kind: 'explicit',
    createdByName: 'Linh',
    createdAt: '2026-11-01T08:00:00.000Z',
    scopeApprovedByName: 'Minh',
    scopeApprovedAt: '2026-11-01T09:00:00.000Z',
    closedByName: 'Minh',
    closedAt: '2026-11-02T10:00:00.000Z',
    members: [
      { kind: 'shared_spec', code: 'CS-01', name: 'Giới hạn', isNew: false },
      { kind: 'screen', code: 'CART-01', name: 'Giỏ hàng', isNew: false, diff: { added: ['#5'], changed: ['#3', '#1'], removed: [] } },
    ],
    events: [
      { action: 'create', actorName: 'Linh', via: 'agent', at: '2026-11-01T08:00:00.000Z', note: null },
      { action: 'approve', actorName: 'Minh', via: 'agent', at: '2026-11-02T10:00:00.000Z', note: 'ok\nship it' },
    ],
    ...over,
  });
  const withCrs = (crs: RepoChangeRequest[]) => ({ ...makeInput('a-'), changeRequests: crs });

  it('renders changes/CR-<n>.md per change request, sorted, with status, reason, members, diff and events', () => {
    const out = renderRepoSpecFiles(withCrs([cr({ number: 10, code: 'CR-10', title: 'Later', closedAt: null, status: 'open' }), cr()]));
    expect(out.map((f) => f.path)).toEqual(['AUTH-02.md', 'CART-01.md', 'README.md', '_shared.md', 'changes/CR-10.md', 'changes/CR-2.md']);
    const file = out.find((f) => f.path === 'changes/CR-2.md')!.content;
    expect(file).toContain('# CR-2 — Limit quantity');
    expect(file).toContain('- Status: approved');
    expect(file).toContain('- Created: by Linh, 2026-11-01T08:00:00.000Z');
    expect(file).toContain('- Scope approved: by Minh, 2026-11-01T09:00:00.000Z');
    expect(file).toContain('- Closed: by Minh, 2026-11-02T10:00:00.000Z');
    expect(file).toContain('> Support asked.\n> Second line.');
    expect(file).toContain('- Screen: [CART-01 — Giỏ hàng](../CART-01.md)\n  - Added: #5\n  - Changed: #1, #3');
    expect(file).toContain('- Shared spec: [CS-01 — Giới hạn](../_shared.md#cs-01)');
    expect(file).toContain('- 2026-11-02T10:00:00.000Z — approve by Minh (agent): ok\n  ship it');
    expect(file).not.toContain('Removed');
    const readme = out.find((f) => f.path === 'README.md')!.content;
    expect(readme).toContain('## Change requests\n\n- [CR-2](changes/CR-2.md) — Limit quantity (approved)\n- [CR-10](changes/CR-10.md) — Later (open)');
  });

  it('omits the README section when there are no change requests', () => {
    expect(fileMap(makeInput('a-'))['README.md']).not.toContain('Change requests');
  });

  it('starts a held screen, flow, overview and shared spec with an "In CR" line; planned says the content is approved', () => {
    const input = withCrs([]);
    input.screens[0].changeRequest = { code: 'CR-3', status: 'open' };
    input.screens[1].changeRequest = { code: 'CR-4', status: 'proposed', planned: true };
    input.flows[0].changeRequest = { code: 'CR-3', status: 'open' };
    input.overview!.changeRequest = { code: 'CR-3', status: 'open' };
    input.sharedSpecs[0].changeRequest = { code: 'CR-3', status: 'open' };
    const files = fileMap(input);
    const prefix = `${REPO_SPEC_NOTICE}\n\n> Generated by canonspec sync — edit the spec in Canonspec, not this file.\n\n`;
    expect(files['CART-01.md'].startsWith(`${prefix}> In CR-3 (open): being changed, not approved yet.\n\n# CART-01`)).toBe(true);
    expect(files['AUTH-02.md'].startsWith(`${prefix}> In CR-4 (proposed): a change is planned; the content is still the approved one.\n\n# AUTH-02`)).toBe(true);
    expect(files['README.md'].match(/> In CR-3 \(open\): being changed, not approved yet\./g)).toHaveLength(2);
    expect(files['_shared.md']).toContain('> In CR-3 (open): being changed, not approved yet.');
  });

  it('title and reason with |, #, backticks and <script> stay literal', () => {
    const file = renderRepoSpecFiles(withCrs([cr({ title: 'A | b # `c`\n<script>x</script>', reason: '# not a heading\n- not a list\n```\n1. no\n<script>alert(1)</script> | `x`\n\n> deep' })])).find(
      (f) => f.path === 'changes/CR-2.md',
    )!.content;
    expect(file).toContain('# CR-2 — A | b # `c` &lt;script>x&lt;/script>');
    const quote = file.split('## Reason\n\n')[1].split('\n\n## Members')[0].split('\n');
    expect(quote.every((line) => line === '>' || line.startsWith('> '))).toBe(true);
    expect(quote).toContain('> \\# not a heading');
    expect(quote).toContain('> \\- not a list');
    expect(quote).toContain('> \\```');
    expect(quote).toContain('> 1\\. no');
    expect(quote).toContain('> &lt;script>alert(1)&lt;/script> | `x`');
    expect(quote).toContain('> \\> deep');
  });

  it('escapes a leading | (table) and = (setext heading) in reason and note lines', () => {
    const file = renderRepoSpecFiles(
      withCrs([cr({ reason: 'Title\n=====\n| a | b |\n|---|---|', events: [{ action: 'approved', actorName: 'A', via: 'web', at: '2026-11-20T00:00:00.000Z', note: 'x\n=== \n| t |' }] })]),
    ).find((f) => f.path === 'changes/CR-2.md')!.content;
    expect(file).toContain('> \\=====');
    expect(file).toContain('> \\| a | b |');
    expect(file).toContain('> \\|---|---|');
    expect(file).toContain('\\=== ');
    expect(file).toContain('\\| t |');
    expect(file).not.toMatch(/^> =/m);
  });

  it('escapes structure and HTML in event notes and in the README list', () => {
    const note = 'ok\n# Big\n```\nmore <b>x</b> & y';
    const out = renderRepoSpecFiles(withCrs([cr({ title: '<b>t</b>', events: [{ action: 'approve', actorName: 'Minh', via: 'agent', at: '2026-11-02T10:00:00.000Z', note }] })]));
    const file = out.find((f) => f.path === 'changes/CR-2.md')!.content;
    expect(file).toContain('(agent): ok\n  \\# Big\n  \\```\n  more &lt;b>x&lt;/b> &amp; y');
    expect(file).not.toMatch(/^\s*#{1} Big/m);
    expect(file).not.toMatch(/^\s*```/m);
    expect(file).not.toContain('<b>');
    expect(out.find((f) => f.path === 'README.md')!.content).toContain('— &lt;b>t&lt;/b> (approved)');
  });

  it('same input twice gives identical files, whatever order members and diff codes arrive in', () => {
    const a = fileMap(withCrs([cr()]));
    expect(fileMap(withCrs([cr()]))).toEqual(a);
    const reversed = cr();
    reversed.members.reverse();
    expect(fileMap(withCrs([reversed]))).toEqual(a);
  });
});
