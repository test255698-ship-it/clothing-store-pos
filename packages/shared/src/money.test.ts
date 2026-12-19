import { describe, expect, it } from 'vitest';
import { formatMoney, percentOf, toMajor, toMinor } from './money.js';

describe('money (integer minor units)', () => {
  it('converts major to minor without float drift', () => {
    expect(toMinor(19.99)).toBe(1999);
    expect(toMinor(0.1 + 0.2)).toBe(30);
    expect(toMinor(100)).toBe(10000);
  });

  it('converts minor back to major', () => {
    expect(toMajor(1999)).toBe(19.99);
    expect(toMajor(0)).toBe(0);
  });

  it('rejects non-integer minor amounts', () => {
    expect(() => toMajor(10.5)).toThrow();
    expect(() => percentOf(10.5, 10)).toThrow();
  });

  it('calculates percentages rounded to minor units', () => {
    expect(percentOf(10000, 15)).toBe(1500);
    expect(percentOf(999, 10)).toBe(100);
  });

  it('formats for display', () => {
    expect(formatMoney(12345, 'ILS', 'en-US')).toContain('123.45');
  });
});
