import { describe, expect, test } from 'bun:test';

import { greetingName, initialsFor } from './initials';

describe('initialsFor', () => {
  test('one or two letters', () => {
    expect(initialsFor('Abby Sweety')).toBe('AS');
    expect(initialsFor('shear')).toBe('S');
    expect(initialsFor('mary.jane_watson')).toBe('MW');
    expect(initialsFor('   ')).toBe('?');
    expect(initialsFor('émile zola')).toBe('ÉZ');
  });
});

describe('greetingName', () => {
  test('first word', () => {
    expect(greetingName('Abby Sweety')).toBe('Abby');
    expect(greetingName('demo')).toBe('demo');
  });
});
