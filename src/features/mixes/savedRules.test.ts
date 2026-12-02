import { describe, expect, test } from 'bun:test';

import { ruleFromOptions } from '@/mixes/rules';
import { mixOptions, SOURCE_DOWNLOADED } from '@/mixes/types';

import { checkRuleName, editableHere, optionsFromRule } from './savedRules';

describe('saved mix rules (W20)', () => {
  test('options survive a save and edit round trip', () => {
    const options = mixOptions({ mode: 'discovery', genre: 'Jazz', fromYear: 1990, toYear: 1999, limit: 20, variety: 70, avoidRecent: false, played: 'unplayed' });
    const rule = ruleFromOptions('Late nights', options, {}, 'rule-1');
    expect(rule.id).toBe('rule-1');
    const back = optionsFromRule(rule);
    expect(back.mode).toBe('discovery');
    expect(back.genre?.toLowerCase()).toBe('jazz'); // rules normalize; the panel matches case-insensitively
    expect(back.fromYear).toBe(1990);
    expect(back.toYear).toBe(1999);
    expect(back.limit).toBe(20);
    expect(back.variety).toBe(70);
    expect(back.avoidRecent).toBe(false);
    expect(back.played).toBe('unplayed');
    expect(editableHere(rule)).toBe(true);
  });
  test('downloaded-only rules keep their source', () => {
    const rule = ruleFromOptions('Offline', mixOptions({ sourceId: SOURCE_DOWNLOADED }));
    expect(optionsFromRule(rule).sourceId).toBe(SOURCE_DOWNLOADED);
  });
  test('names are trimmed, bounded and unique per account', () => {
    const taken = [{ id: 'a', name: 'Morning' }];
    expect(checkRuleName('  Evening   mix ', taken)).toEqual({ ok: true, name: 'Evening mix' });
    expect(checkRuleName('morning', taken).ok).toBe(false);
    expect(checkRuleName('morning', taken, 'a')).toEqual({ ok: true, name: 'morning' });
    expect(checkRuleName('   ', taken).ok).toBe(false);
    expect(checkRuleName('x'.repeat(61), taken).ok).toBe(false);
  });
});
