import { describe, expect, it } from 'vitest';
import type { FireflyTransactionSplit } from '../../shared/types/firefly.js';
import { daysBetween, getSignedCents, toCents } from './matching.js';

const createSplit = (type: string, amount: string): FireflyTransactionSplit =>
  ({ type, amount }) as FireflyTransactionSplit;

describe('matching helpers', () => {
  it('converts amounts to whole cents', () => {
    expect(toCents(0.1 + 0.2)).toBe(30);
    expect(toCents(-19.99)).toBe(-1999);
  });

  it('counts refunds as negative', () => {
    expect(getSignedCents(createSplit('withdrawal', '12.340000'))).toBe(1234);
    expect(getSignedCents(createSplit('withdrawal', '-12.34'))).toBe(1234);
    expect(getSignedCents(createSplit('deposit', '12.34'))).toBe(-1234);
  });

  it('counts calendar days regardless of time zone and daylight saving', () => {
    expect(daysBetween('2024-03-30', '2024-04-01T00:00:00+02:00')).toBe(2);
    expect(daysBetween('2024-01-02', '2024-01-01T23:59:00+01:00')).toBe(-1);
  });
});
