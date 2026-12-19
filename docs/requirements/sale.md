# Sale (POS) acceptance criteria

- No sale without an open shift on the sale branch; server-side pricing/discount limit.
- Cash/partial/credit with split payments; customer required for remaining balance.
- Stock deducted atomically, revenue + COGS journals balanced, idempotent submission.
- Covered by: apps/api/tests/sales-pos.test.ts, e2e-final.test.ts; cart math: apps/web cart.test.ts.
