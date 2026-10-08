import { describe, expect, it } from 'vitest';
import {
  assessFlowSubmitReadiness,
  assessOverviewSubmitReadiness,
  flowActorIds,
  flowPosition,
  flowStepKind,
  flowTexts,
  narrativeCompleteness,
  narrativeTranslationCoverage,
  nextFlowCode,
  screensWithoutFlow,
  type FlowShape,
  type FlowStepShape,
} from '../flow-narrative';

const all = (t: string) => ({ vi: t, en: t, ja: t });
const viOnly = (t: string) => ({ vi: t });

function step(over: Partial<FlowStepShape> & { id: string }): FlowStepShape {
  return { screenId: null, title: null, actorIds: [], note: all('n'), ...over };
}

describe('flowStepKind', () => {
  it('title wins: a step with a title is external even if a screen id lingers', () => {
    expect(flowStepKind({ title: viOnly('Email'), screenId: 's1' })).toBe('external');
  });
  it('screen step / broken step', () => {
    expect(flowStepKind({ title: null, screenId: 's1' })).toBe('screen');
    expect(flowStepKind({ title: null, screenId: null })).toBe('broken');
  });
});

describe('completeness', () => {
  it('counts name, purpose, every note and external titles in the primary language only', () => {
    const flow: FlowShape = {
      name: viOnly('Đặt hàng'),
      purpose: viOnly('Vì sao'),
      steps: [step({ id: 'a', screenId: 's1', note: viOnly('x') }), step({ id: 'b', title: { vi: '' }, note: viOnly('y') })],
    };
    const texts = flowTexts(flow);
    expect(texts).toHaveLength(5); // name, purpose, 2 notes, 1 external title
    expect(narrativeCompleteness(texts, 'vi')).toEqual({ total: 5, written: 4, isComplete: false });
    expect(narrativeCompleteness(texts, 'en').written).toBe(0);
  });
});

describe('narrativeTranslationCoverage', () => {
  it('denominator is texts written in the primary language; primary omitted from languages', () => {
    const cov = narrativeTranslationCoverage([all('a'), viOnly('b'), { en: 'c' }], ['vi', 'en', 'ja'], 'vi');
    expect(cov.notWritten).toBe(1);
    expect(cov.translatable).toBe(2);
    expect(cov.languages).toEqual([
      { language: 'en', translatable: 2, translated: 1, percent: 50 },
      { language: 'ja', translatable: 2, translated: 1, percent: 50 },
    ]);
  });
  it('0 translatable gives 0%, not NaN', () => {
    expect(narrativeTranslationCoverage([], ['vi', 'en'], 'vi').languages[0].percent).toBe(0);
  });
});

describe('assessFlowSubmitReadiness', () => {
  const base = { name: all('n'), purpose: all('p') };
  it('blocked with no steps', () => {
    expect(assessFlowSubmitReadiness({ flow: { ...base, steps: [] }, primaryLanguage: 'vi', screenStatusById: new Map() }).verdict).toBe('blocked');
  });
  it('blocked when a primary-language text is missing', () => {
    const flow = { ...base, steps: [step({ id: 'a', screenId: 's1', note: { en: 'x' } })] };
    expect(assessFlowSubmitReadiness({ flow, primaryLanguage: 'vi', screenStatusById: new Map([['s1', 'approved']]) }).verdict).toBe('blocked');
  });
  it('needs-ack for a broken step or an unapproved screen, ready otherwise', () => {
    const broken = { ...base, steps: [step({ id: 'a' })] };
    expect(assessFlowSubmitReadiness({ flow: broken, primaryLanguage: 'vi', screenStatusById: new Map() })).toMatchObject({ verdict: 'needs-ack', brokenSteps: 1 });
    const draftScreen = { ...base, steps: [step({ id: 'a', screenId: 's1' })] };
    expect(
      assessFlowSubmitReadiness({ flow: draftScreen, primaryLanguage: 'vi', screenStatusById: new Map([['s1', 'draft']]) }),
    ).toMatchObject({ verdict: 'needs-ack', unapprovedScreens: 1 });
    expect(assessFlowSubmitReadiness({ flow: draftScreen, primaryLanguage: 'vi', screenStatusById: new Map([['s1', 'approved']]) }).verdict).toBe('ready');
  });
  it('a screen used twice counts once as unapproved', () => {
    const flow = { ...base, steps: [step({ id: 'a', screenId: 's1' }), step({ id: 'b', screenId: 's1' })] };
    expect(assessFlowSubmitReadiness({ flow, primaryLanguage: 'vi', screenStatusById: new Map([['s1', 'review']]) }).unapprovedScreens).toBe(1);
  });
});

describe('assessOverviewSubmitReadiness', () => {
  it('blocked until body and every actor name are written; description is optional', () => {
    expect(assessOverviewSubmitReadiness({ overview: { body: {}, actors: [] }, primaryLanguage: 'vi' }).verdict).toBe('blocked');
    expect(assessOverviewSubmitReadiness({ overview: { body: viOnly('b'), actors: [{ name: {} }] }, primaryLanguage: 'vi' }).verdict).toBe('blocked');
    expect(assessOverviewSubmitReadiness({ overview: { body: viOnly('b'), actors: [{ name: viOnly('A') }] }, primaryLanguage: 'vi' }).verdict).toBe('ready');
  });
});

describe('flowActorIds / screensWithoutFlow', () => {
  it('actors in first-appearance order, deduplicated, steps without actors skipped', () => {
    expect(flowActorIds([{ actorIds: ['b'] }, { actorIds: [] }, { actorIds: ['a'] }, { actorIds: ['b'] }])).toEqual(['b', 'a']);
  });
  it('a step with several actors contributes each, in its own order, flattened across steps', () => {
    expect(flowActorIds([{ actorIds: ['c', 'a'] }, { actorIds: ['b', 'c'] }, { actorIds: ['a', 'd', 'd'] }])).toEqual(['c', 'a', 'b', 'd']);
  });
  it('screens with no step, keeping input order; empty inputs are fine', () => {
    expect(screensWithoutFlow(['s1', 's2', 's3'], [{ screenId: 's2' }, { screenId: null }])).toEqual(['s1', 's3']);
    expect(screensWithoutFlow([], [])).toEqual([]);
  });
});

describe('nextFlowCode', () => {
  it('max + 1, numeric not lexical, gaps never filled, junk ignored', () => {
    expect(nextFlowCode([])).toBe('FL-01');
    expect(nextFlowCode(['FL-01', 'FL-03'])).toBe('FL-04');
    expect(nextFlowCode(['FL-99', 'FL-100'])).toBe('FL-101');
    expect(nextFlowCode(['weird', 'FL-02'])).toBe('FL-03');
  });
});

describe('flowPosition', () => {
  const steps = [
    step({ id: '1', screenId: 'A' }),
    step({ id: '2', title: viOnly('Payment gateway') }),
    step({ id: '3', screenId: 'B' }),
    step({ id: '4', screenId: 'A' }),
  ];
  it('first occurrence by default; prev/next are adjacent steps, prevScreen/nextScreen skip external ones', () => {
    const pos = flowPosition(steps, 'B')!;
    expect(pos.index).toBe(2);
    expect(pos.total).toBe(4);
    expect(pos.prev?.id).toBe('2');
    expect(pos.prevScreen?.id).toBe('1');
    expect(pos.next?.id).toBe('4');
    expect(pos.nextScreen?.id).toBe('4');
  });
  it('a screen appearing twice resolves to the first occurrence unless a step id is given', () => {
    expect(flowPosition(steps, 'A')!.index).toBe(0);
    expect(flowPosition(steps, 'A', '4')!.index).toBe(3);
    expect(flowPosition(steps, 'A', '4')!.next).toBeNull();
  });
  it('a step id for a different screen is ignored, an absent screen gives null', () => {
    expect(flowPosition(steps, 'A', '3')!.index).toBe(0);
    expect(flowPosition(steps, 'Z')).toBeNull();
  });
});
