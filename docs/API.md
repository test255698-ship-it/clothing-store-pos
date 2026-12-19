# توثيق API — نظام نقاط بيع محل الملابس

القاعدة: `/api/v1` · كل الاستجابات `{ success, data }` أو `{ success:false, error:{code,message} }`.
المصادقة: JWT قصير العمر + Refresh Token دوّار في HttpOnly Cookies. كل مسار محمي بصلاحية
ونطاق فروع في Backend. المبالغ دائمًا بأصغر وحدة (أغورة) أعدادًا صحيحة.

## الصحة والمصادقة
- `GET /health` · `GET /health/ready` (اتصال DB + دعم Transactions)
- `POST /auth/login|logout|refresh|change-password` · `GET /auth/me`

## الإدارة
- `GET|POST /branches` · `GET|PUT /branches/:id`
- `GET|POST /users` · `PUT /users/:id` · `GET|POST /roles` · `PUT|DELETE /roles/:id`
- `POST /pos/discount-check` (فحص حد خصم الكاشير في الخادم)

## الكتالوج والمخزون
- `GET|POST /categories` · `PUT|DELETE /categories/:id`
- `GET|POST /products` · `GET|PUT /products/:id` · `GET /products/barcode/:barcode`
- `GET /products/:id/labels` · `POST /products/:id/variants` · `PUT /products/:id/variants/:variantId`
- `POST /uploads/product-image` (JPG/PNG/WebP ≤5MB، تحويل WebP + مصغرة)
- `GET /inventory` · `GET /inventory/alerts` · `POST /inventory/adjust`
- `GET /inventory/movements` · `POST /inventory/stocktakes` (+ counts/complete/cancel)

## المشتريات والموردون
- `GET|POST /suppliers` · `PUT /suppliers/:id` · `GET /suppliers/:id/statement`
- `POST /suppliers/:id/payments`
- `GET|POST /purchases` · `GET /purchases/:id` · `POST /purchases/:id/cancel`

## البيع والعملاء والورديات
- `POST /registers/open` · `GET /registers/current` · `POST /registers/:id/close`
- `GET|POST /customers` · `PUT /customers/:id` · `GET /customers/:id/statement`
- `POST /customers/:id/payments` (تسديد دين، Idempotency)
- `GET|POST /sales` · `GET /sales/:id` (تفاصيل + إعادة طباعة)

## المرتجعات والعروض والشحن
- `GET|POST /returns` · `POST /returns/exchange` · `GET /returns/exchanges`
- `GET|POST /promotions` · `PUT /promotions/:id` · `POST /promotions/preview`
- `GET|POST /shipping` · `GET /shipping/:id` · `POST /shipping/:id/dispatch|deliver|cancel`

## المحاسبة
- `GET|POST /accounting/accounts` · `PUT|DELETE /accounting/accounts/:id`
- `GET|POST /accounting/journal` · `POST /accounting/journal/:id/reverse`
- `GET|POST /accounting/cash-accounts` · `POST /accounting/cash-movements`
- `GET|POST /accounting/expense-categories` · `GET|POST /accounting/expenses`
- `POST /accounting/expenses/:id/approve` · `POST /accounting/capital`
- `GET /accounting/reports/trial-balance|income-statement|balance-sheet|cash-flow|expenses`
- `GET /accounting/reports/ledger/:accountCode` · `GET /accounting/reconciliation`

## التحليلات والتقارير
- `GET /analytics/overview|charts|branches` (فلاتر `from,to,branchId`)
- `GET /analytics/reports/sales|inventory|parties|cashiers` (Pagination)
- `GET /analytics/export/sales.xlsx` · `GET /analytics/export/inventory.xlsx`

## النظام
- `GET /system/settings/public` (اسم/شعار المتجر للفواتير)
- `GET|PUT /system/settings` · `GET|POST /system/backups`
- `POST /system/backups/:id/restore-test` (قاعدة منفصلة فقط، مدير رئيسي)
- `GET /system/integrity` (فحص سلامة البيانات)

## قواعد ثابتة
- عمليات المال/المخزون في MongoDB Transaction واحدة (Replica Set إلزامي).
- الأسعار والخصومات والعروض تُحسب في الخادم؛ تكلفة الشراء لا تصل الكاشير.
- Idempotency-Key إلزامي في البيع/الشراء/المرتجع/الاستبدال/الشحن/المصروف/الدفعات.
- لا حذف للسجلات المالية؛ الإلغاء/العكس بقيود موثقة.
