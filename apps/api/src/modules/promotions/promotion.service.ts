import type { ClientSession } from 'mongoose';
import { Promotion } from './promotion.model.js';

export interface CartLineForPromo {
  productId: string;
  categoryId: string;
  quantity: number;
  lineTotal: number;
}

export interface AppliedPromotion {
  promotionId: string;
  name: string;
  discount: number;
  stackableWithManual: boolean;
}

/**
 * Best applicable promotion for a cart, evaluated server-side:
 * active + within [startDate, endDate] + conditions met; the largest
 * discount wins, priority breaks ties. Only ONE promotion ever applies.
 */
export async function evaluatePromotion(
  lines: CartLineForPromo[],
  subtotal: number,
  session?: ClientSession,
  now: Date = new Date(),
): Promise<AppliedPromotion | null> {
  const query = Promotion.find({
    isActive: true,
    startDate: { $lte: now },
    endDate: { $gte: now },
  }).sort({ priority: -1 });
  if (session) query.session(session);
  const promotions = await query.lean();

  let best: AppliedPromotion | null = null;
  for (const promo of promotions) {
    const eligible = lines.filter((line) => {
      if (promo.scope === 'all') return true;
      if (promo.scope === 'product') return line.productId === String(promo.targetId);
      return line.categoryId === String(promo.targetId);
    });
    const eligibleQty = eligible.reduce((s, l) => s + l.quantity, 0);
    const eligibleSubtotal = eligible.reduce((s, l) => s + l.lineTotal, 0);
    if (eligibleQty === 0) continue;
    if (eligibleQty < promo.minQuantity) continue;
    if (subtotal < promo.minSubtotal) continue;
    const discount =
      promo.type === 'percent'
        ? Math.round((eligibleSubtotal * Math.min(100, promo.value)) / 100)
        : Math.min(promo.value, eligibleSubtotal);
    if (discount <= 0) continue;
    if (!best || discount > best.discount) {
      best = {
        promotionId: String(promo._id),
        name: promo.name,
        discount,
        stackableWithManual: promo.stackableWithManual,
      };
    }
  }
  return best;
}
