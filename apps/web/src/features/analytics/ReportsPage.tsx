import { formatMoney } from '@pos/shared';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Card, GhostButton, PageTitle } from '../../components/ui';
import { apiGet } from '../../lib/api';
import { PeriodFilters, usePeriodQuery } from './DashboardPage';

const METHOD_LABELS: Record<string, string> = { cash: 'نقدي', bank: 'بنك', card: 'بطاقة', credit: 'رصيد متجر' };
const STATUS_LABELS: Record<string, string> = { paid: 'مدفوعة', partial: 'جزئية', unpaid: 'آجلة' };

export default function ReportsPage() {
  const { from, setFrom, to, setTo, query } = usePeriodQuery();
  const [tab, setTab] = useState<'sales' | 'inventory' | 'parties' | 'cashiers'>('sales');
  const [page, setPage] = useState(1);

  const sales = useQuery({
    queryKey: ['report-sales', query, page],
    queryFn: () => apiGet<{
      rows: { id: string; number: string; date: string; branchName: string; cashierName: string; total: number; discountTotal: number; paidAmount: number; remainingAmount: number; paymentStatus: string }[];
      pagination: { total: number; limit: number };
      totals: { grossSales: number; discounts: number; returns: number; netSales: number; count: number };
      byMethod: { method: string; total: number; count: number }[];
    }>(`/api/v1/analytics/reports/sales${query}${query ? '&' : '?'}page=${page}&limit=50`),
    enabled: tab === 'sales',
  });
  const inventory = useQuery({
    queryKey: ['report-inventory', query, page],
    queryFn: () => apiGet<{
      rows: { productName: string; color: string; size: string; barcode: string; branchName: string; quantity: number; reservedQuantity: number; available: number; avgCost: number; stockValue: number; status: string }[];
      pagination: { total: number };
      totals: { stockValue: number; units: number; reservedUnits: number; lowStock: number; outOfStock: number };
      movements: { type: string; netDelta: number; count: number }[];
      note: string;
    }>(`/api/v1/analytics/reports/inventory${query}${query ? '&' : '?'}page=${page}&limit=50`),
    enabled: tab === 'inventory',
  });
  const parties = useQuery({
    queryKey: ['report-parties', query],
    queryFn: () => apiGet<{
      topCustomers: { name: string; total: number; invoices: number }[];
      customerDebtors: { id: string; name: string; balance: number }[];
      debtAging: { bucket: string; total: number; invoices: number }[];
      agingNote: string;
      topSuppliers: { name: string; total: number; invoices: number }[];
      supplierDebtors: { id: string; name: string; balance: number }[];
    }>(`/api/v1/analytics/reports/parties${query}`),
    enabled: tab === 'parties',
  });
  const cashiers = useQuery({
    queryKey: ['report-cashiers', query],
    queryFn: () => apiGet<{
      cashiers: { cashierId: string; name: string; sales: number; invoices: number; averageInvoice: number; discounts: number; returns: number; byMethod: Record<string, number> }[];
      registers: { id: string; cashierName: string; branchName: string; status: string; openedAt: string; expectedCash: number | null; countedCash: number | null; difference: number | null; differenceReason: string; salesCount: number; salesTotal: number }[];
    }>(`/api/v1/analytics/reports/cashiers${query}`),
    enabled: tab === 'cashiers',
  });

  return (
    <div>
      <PageTitle title="التقارير التشغيلية" />
      <PeriodFilters from={from} setFrom={setFrom} to={to} setTo={setTo} />
      <div className="mb-4 flex flex-wrap gap-2 print:hidden">
        {([
          ['sales', 'تقرير المبيعات'],
          ['inventory', 'تقرير المخزون'],
          ['parties', 'العملاء والموردون'],
          ['cashiers', 'الكاشير والورديات'],
        ] as const).map(([id, label]) => (
          <button
            key={id}
            onClick={() => { setTab(id); setPage(1); }}
            className={`rounded-lg px-4 py-2 text-sm font-medium ${tab === id ? 'bg-blue-600 text-white' : 'bg-white ring-1 ring-slate-300'}`}
          >
            {label}
          </button>
        ))}
        <span className="flex-1" />
        {(tab === 'sales' || tab === 'inventory') && (
          <a
            className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-medium text-white"
            href={`/api/v1/analytics/export/${tab}.xlsx${query}`}
          >
            تصدير Excel
          </a>
        )}
        <GhostButton onClick={() => window.print()}>طباعة / PDF</GhostButton>
      </div>

      {tab === 'sales' && sales.data && (
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Card><p className="text-sm text-slate-500">إجمالي المبيعات</p><p className="text-xl font-bold">{formatMoney(sales.data.totals.grossSales)}</p></Card>
            <Card><p className="text-sm text-slate-500">الخصومات</p><p className="text-xl font-bold">{formatMoney(sales.data.totals.discounts)}</p></Card>
            <Card><p className="text-sm text-slate-500">المرتجعات</p><p className="text-xl font-bold">{formatMoney(sales.data.totals.returns)}</p></Card>
            <Card><p className="text-sm text-slate-500">صافي المبيعات</p><p className="text-xl font-bold text-blue-700">{formatMoney(sales.data.totals.netSales)}</p></Card>
          </div>
          <Card>
            <p className="mb-3 text-sm">
              طرق الدفع: {sales.data.byMethod.map((m) => `${METHOD_LABELS[m.method] ?? m.method} ${formatMoney(m.total)}`).join(' · ') || 'لا مدفوعات'}
            </p>
            <div className="overflow-x-auto">
              <table className="w-full text-start text-sm">
                <thead>
                  <tr className="border-b text-slate-500">
                    <th className="py-2 text-start font-medium">الفاتورة</th>
                    <th className="py-2 text-start font-medium">الفرع</th>
                    <th className="py-2 text-start font-medium">الكاشير</th>
                    <th className="py-2 text-start font-medium">الإجمالي</th>
                    <th className="py-2 text-start font-medium">المدفوع</th>
                    <th className="py-2 text-start font-medium">المتبقي</th>
                    <th className="py-2 text-start font-medium">الحالة</th>
                  </tr>
                </thead>
                <tbody>
                  {sales.data.rows.map((r) => (
                    <tr key={r.id} className="border-b border-slate-100 last:border-0">
                      <td className="py-2" dir="ltr">{r.number}</td>
                      <td className="py-2">{r.branchName}</td>
                      <td className="py-2">{r.cashierName}</td>
                      <td className="py-2 font-semibold">{formatMoney(r.total)}</td>
                      <td className="py-2">{formatMoney(r.paidAmount)}</td>
                      <td className="py-2">{formatMoney(r.remainingAmount)}</td>
                      <td className="py-2">{STATUS_LABELS[r.paymentStatus] ?? r.paymentStatus}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pager page={page} setPage={setPage} total={sales.data.pagination.total} />
          </Card>
        </div>
      )}

      {tab === 'inventory' && inventory.data && (
        <Card>
          <p className="mb-3 text-sm">
            قيمة المخزون {formatMoney(inventory.data.totals.stockValue)} · {inventory.data.totals.units} قطعة ·
            محجوز {inventory.data.totals.reservedUnits} · منخفض {inventory.data.totals.lowStock} · نافد {inventory.data.totals.outOfStock}
          </p>
          <p className="mb-3 text-xs text-slate-500">
            حركات الفترة: {inventory.data.movements.map((m) => `${m.type} ${m.netDelta >= 0 ? '+' : ''}${m.netDelta}`).join(' · ') || 'لا حركات'} — {inventory.data.note}
          </p>
          <div className="overflow-x-auto">
            <table className="w-full text-start text-sm">
              <thead>
                <tr className="border-b text-slate-500">
                  <th className="py-2 text-start font-medium">المنتج</th>
                  <th className="py-2 text-start font-medium">الفرع</th>
                  <th className="py-2 text-start font-medium">الكمية</th>
                  <th className="py-2 text-start font-medium">المحجوز</th>
                  <th className="py-2 text-start font-medium">المتاح</th>
                  <th className="py-2 text-start font-medium">متوسط التكلفة</th>
                  <th className="py-2 text-start font-medium">القيمة</th>
                  <th className="py-2 text-start font-medium">الحالة</th>
                </tr>
              </thead>
              <tbody>
                {inventory.data.rows.map((r, i) => (
                  <tr key={i} className="border-b border-slate-100 last:border-0">
                    <td className="py-2">{r.productName} {r.color}/{r.size}</td>
                    <td className="py-2">{r.branchName}</td>
                    <td className="py-2">{r.quantity}</td>
                    <td className="py-2">{r.reservedQuantity}</td>
                    <td className="py-2">{r.available}</td>
                    <td className="py-2">{formatMoney(r.avgCost)}</td>
                    <td className="py-2 font-semibold">{formatMoney(r.stockValue)}</td>
                    <td className="py-2">{r.status === 'out' ? <span className="text-red-600">نافد</span> : r.status === 'low' ? <span className="text-amber-600">منخفض</span> : 'متوفر'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pager page={page} setPage={setPage} total={inventory.data.pagination.total} />
        </Card>
      )}

      {tab === 'parties' && parties.data && (
        <div className="grid gap-5 lg:grid-cols-2">
          <Card>
            <h3 className="mb-3 font-bold">أفضل العملاء</h3>
            {parties.data.topCustomers.map((c) => (
              <p key={c.name} className="flex justify-between border-b border-slate-100 py-2 text-sm">
                <span>{c.name}</span><span>{formatMoney(c.total)} · {c.invoices} فاتورة</span>
              </p>
            ))}
            <h3 className="mb-2 mt-5 font-bold">عملاء عليهم مستحقات</h3>
            {parties.data.customerDebtors.map((c) => (
              <p key={c.id} className="flex justify-between border-b border-slate-100 py-2 text-sm">
                <span>{c.name}</span><span className="font-semibold text-amber-700">{formatMoney(c.balance)}</span>
              </p>
            ))}
            {parties.data.customerDebtors.length === 0 && <p className="text-sm text-slate-400">لا مستحقات</p>}
            <h3 className="mb-2 mt-5 font-bold">أعمار الديون</h3>
            {parties.data.debtAging.map((a) => (
              <p key={a.bucket} className="flex justify-between border-b border-slate-100 py-2 text-sm">
                <span>{a.bucket}</span><span>{formatMoney(a.total)} · {a.invoices} فاتورة</span>
              </p>
            ))}
            <p className="mt-2 text-xs text-slate-400">{parties.data.agingNote}</p>
          </Card>
          <Card>
            <h3 className="mb-3 font-bold">الموردون حسب المشتريات</h3>
            {parties.data.topSuppliers.map((s) => (
              <p key={s.name} className="flex justify-between border-b border-slate-100 py-2 text-sm">
                <span>{s.name}</span><span>{formatMoney(s.total)} · {s.invoices} فاتورة</span>
              </p>
            ))}
            <h3 className="mb-2 mt-5 font-bold">أرصدة موردين مستحقة</h3>
            {parties.data.supplierDebtors.map((s) => (
              <p key={s.id} className="flex justify-between border-b border-slate-100 py-2 text-sm">
                <span>{s.name}</span><span className="font-semibold text-amber-700">{formatMoney(s.balance)}</span>
              </p>
            ))}
            {parties.data.supplierDebtors.length === 0 && <p className="text-sm text-slate-400">لا مستحقات</p>}
          </Card>
        </div>
      )}

      {tab === 'cashiers' && cashiers.data && (
        <div className="space-y-5">
          <Card>
            <h3 className="mb-3 font-bold">أداء الكاشير</h3>
            <div className="overflow-x-auto">
              <table className="w-full text-start text-sm">
                <thead>
                  <tr className="border-b text-slate-500">
                    <th className="py-2 text-start font-medium">الكاشير</th>
                    <th className="py-2 text-start font-medium">المبيعات</th>
                    <th className="py-2 text-start font-medium">الفواتير</th>
                    <th className="py-2 text-start font-medium">المتوسط</th>
                    <th className="py-2 text-start font-medium">الخصومات</th>
                    <th className="py-2 text-start font-medium">المرتجعات</th>
                    <th className="py-2 text-start font-medium">طرق الدفع</th>
                  </tr>
                </thead>
                <tbody>
                  {cashiers.data.cashiers.map((c) => (
                    <tr key={c.cashierId} className="border-b border-slate-100 last:border-0">
                      <td className="py-2 font-medium">{c.name}</td>
                      <td className="py-2">{formatMoney(c.sales)}</td>
                      <td className="py-2">{c.invoices}</td>
                      <td className="py-2">{formatMoney(c.averageInvoice)}</td>
                      <td className="py-2">{formatMoney(c.discounts)}</td>
                      <td className="py-2">{formatMoney(c.returns)}</td>
                      <td className="py-2 text-xs">
                        {Object.entries(c.byMethod).map(([m, v]) => `${METHOD_LABELS[m] ?? m} ${formatMoney(v)}`).join(' · ')}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
          <Card>
            <h3 className="mb-3 font-bold">الورديات وفروق الصندوق</h3>
            <div className="overflow-x-auto">
              <table className="w-full text-start text-sm">
                <thead>
                  <tr className="border-b text-slate-500">
                    <th className="py-2 text-start font-medium">الكاشير</th>
                    <th className="py-2 text-start font-medium">الفرع</th>
                    <th className="py-2 text-start font-medium">الحالة</th>
                    <th className="py-2 text-start font-medium">المبيعات</th>
                    <th className="py-2 text-start font-medium">المتوقع</th>
                    <th className="py-2 text-start font-medium">الفعلي</th>
                    <th className="py-2 text-start font-medium">الفرق</th>
                  </tr>
                </thead>
                <tbody>
                  {cashiers.data.registers.map((r) => (
                    <tr key={r.id} className="border-b border-slate-100 last:border-0">
                      <td className="py-2">{r.cashierName}</td>
                      <td className="py-2">{r.branchName}</td>
                      <td className="py-2">{r.status === 'open' ? 'مفتوحة' : 'مغلقة'}</td>
                      <td className="py-2">{formatMoney(r.salesTotal)} ({r.salesCount})</td>
                      <td className="py-2">{r.expectedCash !== null ? formatMoney(r.expectedCash) : '—'}</td>
                      <td className="py-2">{r.countedCash !== null ? formatMoney(r.countedCash) : '—'}</td>
                      <td className={`py-2 font-semibold ${r.difference ? 'text-red-600' : ''}`}>
                        {r.difference !== null ? formatMoney(r.difference) : '—'} {r.differenceReason}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        </div>
      )}
      <p className="mt-4 text-xs text-slate-400">المصدر: قاعدة البيانات والقيود المعتمدة · آخر تحديث {new Date().toLocaleString('ar')}</p>
    </div>
  );
}

function Pager({ page, setPage, total }: { page: number; setPage: (p: number) => void; total: number }) {
  const pages = Math.max(1, Math.ceil(total / 50));
  if (pages <= 1) return null;
  return (
    <div className="mt-3 flex items-center gap-3 text-sm print:hidden">
      <GhostButton onClick={() => setPage(Math.max(1, page - 1))}>السابق</GhostButton>
      <span>صفحة {page} من {pages} ({total} سجل)</span>
      <GhostButton onClick={() => setPage(Math.min(pages, page + 1))}>التالي</GhostButton>
    </div>
  );
}
