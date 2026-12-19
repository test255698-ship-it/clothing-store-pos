import { describe, expect, it } from 'vitest';
import { internalBarcode, isValidEan13 } from './barcode.js';

describe('internal EAN-13 barcodes', () => {
  it('generates valid unique barcodes with internal prefix', () => {
    const a = internalBarcode(1);
    const b = internalBarcode(2);
    expect(a).toMatch(/^200\d{10}$/);
    expect(isValidEan13(a)).toBe(true);
    expect(isValidEan13(b)).toBe(true);
    expect(a).not.toBe(b);
  });

  it('rejects corrupted check digits', () => {
    const code = internalBarcode(42);
    const corrupted = code.slice(0, 12) + String((Number(code[12]) + 1) % 10);
    expect(isValidEan13(corrupted)).toBe(false);
  });
});
