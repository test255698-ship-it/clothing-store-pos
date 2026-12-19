import mongoose, { type ClientSession } from 'mongoose';
import { ApiError } from '../../common/errors.js';
import { writeAudit } from '../audit/audit.model.js';
import { ProductVariant } from '../products/product.model.js';
import { Inventory, StockMovement, type MOVEMENT_TYPES } from './inventory.model.js';

export type MovementType = (typeof MOVEMENT_TYPES)[number];

export interface StockChange {
  branchId: string;
  variantId: string;
  /** Signed change; negative = stock out. */
  delta: number;
  type: MovementType;
  userId: string;
  note?: string;
  sourceType?: string;
  sourceId?: string;
  sourceNumber?: string;
  ip?: string;
  /** Cost snapshot for the movement (defaults to variant avg cost). */
  unitCost?: number;
}

/**
 * The ONLY way stock changes. Atomic conditional update prevents negative
 * stock and lost updates under concurrency; every change writes a movement
 * (and an audit entry) inside the same transaction.
 */
export async function applyStockChange(
  change: StockChange,
  existingSession?: ClientSession,
): Promise<{ quantityAfter: number }> {
  if (!Number.isInteger(change.delta) || change.delta === 0) {
    throw ApiError.badRequest('كمية الحركة يجب أن تكون عددًا صحيحًا غير صفري');
  }
  const run = async (session: ClientSession) => {
    const variant = await ProductVariant.findById(change.variantId).session(session).lean();
    if (!variant) throw ApiError.notFound('الصنف (Variant) غير موجود');

    // Ensure the inventory row exists, then conditionally update it.
    await Inventory.updateOne(
      { variantId: change.variantId, branchId: change.branchId },
      { $setOnInsert: { quantity: 0, reservedQuantity: 0 } },
      { upsert: true, session },
    );
    // Negative changes may not eat into shipping reservations.
    const guard =
      change.delta < 0
        ? { $expr: { $gte: [{ $subtract: ['$quantity', '$reservedQuantity'] }, -change.delta] } }
        : {};
    const updated = await Inventory.findOneAndUpdate(
      { variantId: change.variantId, branchId: change.branchId, ...guard },
      { $inc: { quantity: change.delta } },
      { new: true, session },
    );
    if (!updated) {
      const current = await Inventory.findOne({
        variantId: change.variantId,
        branchId: change.branchId,
      })
        .session(session)
        .lean();
      throw new ApiError(
        409,
        'INSUFFICIENT_STOCK',
        `المخزون غير كافٍ: المتاح للبيع ${(current?.quantity ?? 0) - (current?.reservedQuantity ?? 0)} والمطلوب خصم ${-change.delta}`,
        { available: (current?.quantity ?? 0) - (current?.reservedQuantity ?? 0) },
      );
    }

    await StockMovement.create(
      [
        {
          variantId: change.variantId,
          branchId: change.branchId,
          type: change.type,
          quantityDelta: change.delta,
          quantityAfter: updated.quantity,
          unitCost: change.unitCost ?? (variant.avgCost || variant.purchasePrice || 0),
          sourceType: change.sourceType ?? null,
          sourceId: change.sourceId ?? null,
          sourceNumber: change.sourceNumber ?? null,
          userId: change.userId,
          note: change.note ?? '',
        },
      ],
      { session },
    );
    await writeAudit({
      userId: change.userId,
      action: `stock.${change.type}`,
      entityType: 'ProductVariant',
      entityId: change.variantId,
      branchId: change.branchId,
        details: { delta: change.delta, quantityAfter: updated.quantity, note: change.note ?? '' },
        ip: change.ip ?? '',
      },
      session,
    );
    return { quantityAfter: updated.quantity };
  };

  if (existingSession) return run(existingSession);
  const session = await mongoose.startSession();
  try {
    let result: { quantityAfter: number } | undefined;
    await session.withTransaction(async () => {
      result = await run(session);
    });
    return result!;
  } finally {
    await session.endSession();
  }
}

export async function getStockMap(
  variantIds: string[],
  branchIds: string[] | null,
): Promise<Map<string, { branchId: string; quantity: number; reservedQuantity: number }[]>> {
  const filter: Record<string, unknown> = { variantId: { $in: variantIds } };
  if (branchIds) filter.branchId = { $in: branchIds };
  const rows = await Inventory.find(filter).lean();
  const map = new Map<string, { branchId: string; quantity: number; reservedQuantity: number }[]>();
  for (const row of rows) {
    const key = String(row.variantId);
    const list = map.get(key) ?? [];
    list.push({
      branchId: String(row.branchId),
      quantity: row.quantity,
      reservedQuantity: row.reservedQuantity,
    });
    map.set(key, list);
  }
  return map;
}
