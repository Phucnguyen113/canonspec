import { describe, expect, it } from 'vitest';
import { itemCodeLabel, parseRuleCodeQuery } from '../item-code';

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
