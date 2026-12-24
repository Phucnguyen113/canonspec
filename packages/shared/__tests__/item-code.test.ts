import { describe, expect, it } from 'vitest';
import { isRuleNameTooLong, itemCodeLabel, parseRuleCodeQuery } from '../item-code';

describe('itemCodeLabel', () => {
  it('labels a business rule with its per-screen BR number', () => {
    expect(itemCodeLabel({ specScope: 'screen', badge: 37, ruleNumber: 6 })).toBe('BR-6');
  });

  // A node converted to a rule and back keeps its badge; its hidden rule number is ignored here.
  it('labels a node with its badge number even when a rule number is still stored', () => {
    expect(itemCodeLabel({ specScope: 'node', badge: 12, ruleNumber: 3 })).toBe('#12');
  });

  // Never BL-: that prefix is the pre-rename scheme and must not reappear.
  it('shows a placeholder for a rule that has not been migrated yet', () => {
    expect(itemCodeLabel({ specScope: 'screen', badge: 37, ruleNumber: null })).toBe('BR-?');
  });
});

describe('parseRuleCodeQuery', () => {
  it.each([
    ['BR-6', 6],
    ['br-6', 6],
    ['BR6', 6],
    ['br 6', 6],
    [' br6 ', 6],
  ])('parses %j as rule %i', (query, expected) => {
    expect(parseRuleCodeQuery(query)).toBe(expected);
  });

  it.each(['BR-6x', 'ABR-6', '6', 'BL-6', '', 'BR-', 'BR-6 7'])('returns null for %j', (query) => {
    expect(parseRuleCodeQuery(query)).toBeNull();
  });
});

describe('isRuleNameTooLong', () => {
  it('allows exactly 60 characters and flags 61', () => {
    expect(isRuleNameTooLong({ vi: 'a'.repeat(60) }, 'vi')).toBe(false);
    expect(isRuleNameTooLong({ vi: 'a'.repeat(61) }, 'vi')).toBe(true);
  });

  it('counts Japanese characters and emoji as one each', () => {
    expect(isRuleNameTooLong({ ja: 'あ'.repeat(61) }, 'ja')).toBe(true);
    expect(isRuleNameTooLong({ ja: '😀'.repeat(60) }, 'ja')).toBe(false);
  });

  it('trims, and only looks at the primary language', () => {
    expect(isRuleNameTooLong({ vi: `  ${'a'.repeat(60)}  ` }, 'vi')).toBe(false);
    expect(isRuleNameTooLong({ vi: 'ngắn', en: 'a'.repeat(100) }, 'vi')).toBe(false);
    expect(isRuleNameTooLong({}, 'vi')).toBe(false);
  });
});

describe('itemCodeLabel with an external key', () => {
  it('shows the original ID when set', () => {
    expect(itemCodeLabel({ specScope: 'node', badge: 12, externalKey: 'B6' })).toBe('B6');
    expect(itemCodeLabel({ specScope: 'screen', badge: 3, ruleNumber: 4, externalKey: 'UI-6' })).toBe('UI-6');
  });
  it('falls back when the key is empty or null', () => {
    expect(itemCodeLabel({ specScope: 'node', badge: 12, externalKey: '' })).toBe('#12');
    expect(itemCodeLabel({ specScope: 'screen', badge: 3, ruleNumber: 4, externalKey: '' })).toBe('BR-4');
    expect(itemCodeLabel({ specScope: 'node', badge: 12, externalKey: null })).toBe('#12');
  });
});
