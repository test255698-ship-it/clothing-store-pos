export interface CartTotalsInput {
  lines: { price: number; quantity: number }[];
  discountPercent: number;
  promotion: { discount: number; stackableWithManual: boolean } | null;
  paidMinor: number;
}

export interface CartTotals {
  subtotal: number;
  manualDiscount: number;
  discountTotal: number;
  total: number;
  remaining: number;
}

/** Pure POS cart math (minor units), shared by PosPage and its tests. */
export function cartTotals({ lines, discountPercent, promotion, paidMinor }: CartTotalsInput): CartTotals {
  const subtotal = lines.reduce((s, l) => s + l.price * l.quantity, 0);
  const manualDiscount = Math.round((subtotal * discountPercent) / 100);
  const discountTotal = promotion
    ? promotion.stackableWithManual
      ? Math.min(subtotal, manualDiscount + promotion.discount)
      : Math.max(manualDiscount, promotion.discount)
    : manualDiscount;
  const total = subtotal - discountTotal;
  return { subtotal, manualDiscount, discountTotal, total, remaining: total - paidMinor };
}
