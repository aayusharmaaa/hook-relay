import { describe, expect, it } from 'vitest';
import { classifyStatus } from '../../src/classify.js';
import { matchesEventType } from '../../src/match.js';

describe('classifyStatus', () => {
  it.each([
    [200, 'success'],
    [204, 'success'],
    [500, 'retry'],
    [503, 'retry'],
    [408, 'retry'],
    [429, 'retry'],
    [410, 'gone'],
    [400, 'fail'],
    [401, 'fail'],
    [404, 'fail'],
    [301, 'fail'],
  ] as const)('HTTP %i -> %s', (status, outcome) => {
    expect(classifyStatus(status)).toBe(outcome);
  });
});

describe('matchesEventType', () => {
  it('matches everything with *', () => {
    expect(matchesEventType(['*'], 'payment.succeeded')).toBe(true);
  });

  it('matches exact types only', () => {
    expect(matchesEventType(['payment.succeeded'], 'payment.succeeded')).toBe(true);
    expect(matchesEventType(['payment.succeeded'], 'payment.failed')).toBe(false);
  });

  it('matches prefixes with .*', () => {
    expect(matchesEventType(['payment.*'], 'payment.refund.created')).toBe(true);
    expect(matchesEventType(['payment.*'], 'payments.created')).toBe(false);
    expect(matchesEventType(['payment.*'], 'payment')).toBe(false);
  });
});
