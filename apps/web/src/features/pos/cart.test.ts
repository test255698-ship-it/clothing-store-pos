import { describe, expect, it } from 'vitest';
import { cartTotals } from './cart';

describe('cartTotals', () => {
  const lines = [
    { price: 12000, quantity: 2 },
    { price: 4900, quantity: 1 },
  ];
  it('sums subtotal and remaining', () => {
    const t = cartTotals({ lines, discountPercent: 0, promotion: null, paidMinor: 20000 });
    expect(t.subtotal).toBe(28900);
    expect(t.total).toBe(28900);
    expect(t.remaining).toBe(8900);
  });
  it('applies manual percent discount with rounding', () => {
    const t = cartTotals({ lines, discountPercent: 10, promotion: null, paidMinor: 0 });
    expect(t.manualDiscount).toBe(2890);
    expect(t.total).toBe(26010);
  });
  it('non-stackable promotion takes the larger discount', () => {
    const t = cartTotals({
      lines,
      discountPercent: 5,
      promotion: { discount: 5000, stackableWithManual: false },
      paidMinor: 0,
    });
    expect(t.discountTotal).toBe(5000);
  });
  it('stackable promotion adds but never exceeds subtotal', () => {
    const t = cartTotals({
      lines,
      discountPercent: 90,
      promotion: { discount: 5000, stackableWithManual: true },
      paidMinor: 0,
    });
    expect(t.discountTotal).toBe(28900);
    expect(t.total).toBe(0);
  });
  it('overpayment yields negative remaining (change due)', () => {
    const t = cartTotals({ lines, discountPercent: 0, promotion: null, paidMinor: 30000 });
    expect(t.remaining).toBe(-1100);
  });
});
