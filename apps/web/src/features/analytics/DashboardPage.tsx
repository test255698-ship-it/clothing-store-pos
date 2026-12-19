import { formatMoney } from '@pos/shared';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import {
  Bar, BarChart, CartesianGrid, Cell, Line, LineChart, Pie, PieChart,
  ResponsiveContainer, Tooltip, XAxis, YAxis,
} from 'recharts';
import { Card, Field, PageTitle, inputClass } from '../../components/ui';
import { apiGet, can } from '../../lib/api';
import { useAuth } from '../auth/auth';

interface Overview {
  generatedAt: string; source: string;
  todaySales: number; todayInvoices: number; todayAverageInvoice: number;
  periodSales: number; periodInvoices: number; periodAverageInvoice: number;
  discounts: number; returnsTotal: number; returnsCount: number; exchangesCount: number;
  netSales: number; collected: number; customersOwed: number; suppliersOwed: number;
  purchasesTotal: number; expensesTotal: number; netProfit: number; grossProfit: number;
  productCount: number; variantCount: number; stockValue: number;
  lowStock: number; outOfStock: number; reservedUnits: number; shippingInProgress: number;
}
interface Charts {
  dailySales: { day: string; total: number; count: number }[];
  monthlySales: { month: string; total: number }[];
  branchSales: { name: string; total: number; count: number; averageInvoice: number }[];
  categorySales: { name: string; total: number }[];
  topProducts: { name: string; quantity: number; total: number }[];
  slowProducts: { name: string; quantity: number }[];
  expensesByCategory: { name: string; total: number }[];
  profitTrend: { month: string; revenue: number; cogs: number; expenses: number; netProfit: number }[];
}
interface BranchRow {
  branchId: string; name: string; sales: number; invoices: number;
  averageInvoice: number; netSales: number; netProfit: number;
  stockUnits: number; stockValue: number;
}

const COLORS = ['#2563eb', '#06b6d4', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6', '#ec4899'];
const shekel = (v: number) => v / 100;

export function usePeriodQuery() {
  const { selectedBranchId } = useAuth();
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const params = new URLSearchParams();
  if (selectedBranchId !== 'all') params.set('branchId', selectedBranchId);
  if (from) params.set('from', from);
  if (to) params.set('to', `${to}T23:59:59`);
  const query = params.toString() ? `?${params.toString()}` : '';
  return { from, setFrom, to, setTo, query };
}

export function PeriodFilters({
  from, setFrom, to, setTo,
}: {
  from: string; setFrom: (v: string) => void; to: string; setTo: (v: string) => void;
}) {
  return (
    <div className="mb-4 flex flex-wrap items-end gap-3 print:hidden">
      <Field label="من تاريخ"><input className={inputClass} type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
      <Field label="إلى تاريخ"><input className={inputClass} type="date" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
      <p className="pb-2 text-xs text-slate-500">الفرع من محدّد الفروع أعلى الصفحة؛ بدون تواريخ تُعرض بيانات الشهر الحالي</p>
    </div>
  );
}

function Kpi({ label, value, hint, tone }: { label: string; value: string; hint?: string; tone?: string }) {
  return (
    <Card>
      <p className="text-sm text-slate-500">{label}</p>
      <p className={`mt-1 text-xl font-bold ${tone ?? ''}`}>{value}</p>
      {hint && <p className="text-xs text-slate-400">{hint}</p>}
    </Card>
  );
}

export default function DashboardPage() {
  const { me } = useAuth();
  const { from, setFrom, to, setTo, query } = usePeriodQuery();
  const canReports = can(me?.user, 'reports.view');
  const overview = useQuery({
    queryKey: ['overview', query],
    queryFn: () => apiGet<Overview>(`/api/v1/analytics/overview${query}`),
    enabled: canReports,
  });
  const charts = useQuery({
    queryKey: ['charts', query],
    queryFn: () => apiGet<Charts>(`/api/v1/analytics/charts${query}`),
    enabled: canReports,
  });
  const branches = useQuery({
    queryKey: ['branch-analytics', query],
    queryFn: () => apiGet<BranchRow[]>(`/api/v1/analytics/branches${query}`),
    enabled: canReports,
  });
  const o = overview.data;
  const c = charts.data;

  if (!canReports) {
    return (
      <div>
        <PageTitle title="لوحة الإدارة المركزية" />
        <Card>
          <p className="text-lg font-bold">مرحبًا {me?.user.name}</p>
          <p className="mt-1 text-sm text-slate-500">
            {me?.user.roleName} — استخدم القائمة الجانبية للوصول إلى مهامك. مؤشرات الأداء متاحة لمن لديه صلاحية التقارير.
          </p>
        </Card>
      </div>
    );
  }

  return (
    <div>
      <PageTitle title="لوحة الإدارة المركزية" />
      <PeriodFilters from={from} setFrom={setFrom} to={to} setTo={setTo} />
      {o && (
        <>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Kpi label="مبيعات اليوم" value={formatMoney(o.todaySales)} hint={`${o.todayInvoices} فاتورة · متوسط ${formatMoney(o.todayAverageInvoice)}`} />
            <Kpi label="مبيعات الفترة" value={formatMoney(o.periodSales)} hint={`${o.periodInvoices} فاتورة · متوسط ${formatMoney(o.periodAverageInvoice)}`} />
            <Kpi label="صافي المبيعات بعد المرتجعات" value={formatMoney(o.netSales)} hint={`مرتجعات ${formatMoney(o.returnsTotal)} (${o.returnsCount}) · استبدالات ${o.exchangesCount}`} />
            <Kpi label="صافي الربح (من القيود)" value={formatMoney(o.netProfit)} hint={`إجمالي الربح ${formatMoney(o.grossProfit)}`} tone={o.netProfit >= 0 ? 'text-emerald-700' : 'text-red-600'} />
            <Kpi label="المبالغ المحصلة" value={formatMoney(o.collected)} hint="تحصيل لا إيراد جديد" />
            <Kpi label="المتبقي على العملاء" value={formatMoney(o.customersOwed)} hint={`للموردين ${formatMoney(o.suppliersOwed)}`} />
            <Kpi label="المشتريات / المصروفات" value={`${formatMoney(o.purchasesTotal)} / ${formatMoney(o.expensesTotal)}`} />
            <Kpi label="قيمة المخزون (متوسط التكلفة)" value={formatMoney(o.stockValue)} hint={`${o.productCount} منتج · ${o.variantCount} صنف`} />
            <Kpi label="تنبيهات المخزون" value={`${o.lowStock} منخفض · ${o.outOfStock} نافد`} hint={`محجوز للشحن ${o.reservedUnits} قطعة`} tone={o.outOfStock > 0 ? 'text-red-600' : undefined} />
            <Kpi label="طلبات قيد الشحن" value={String(o.shippingInProgress)} />
            <Kpi label="الخصومات الممنوحة" value={formatMoney(o.discounts)} />
          </div>
          <p className="mt-3 text-xs text-slate-400">
            آخر تحديث: {new Date(o.generatedAt).toLocaleString('ar')} · المصدر: {o.source}
          </p>
        </>
      )}

      {c && (
        <div className="mt-5 grid gap-5 lg:grid-cols-2">
          <Card>
            <h3 className="mb-3 font-bold">المبيعات اليومية (₪)</h3>
            <ResponsiveContainer width="100%" height={240}>
              <BarChart data={c.dailySales.map((d) => ({ ...d, total: shekel(d.total) }))}>
                <CartesianGrid strokeDasharray="3 3" />
                <XAxis dataKey="day" tick={{ fontSize: 11 }} />
                <YAxis tick={{ fontSize: 11 }} />
                <Tooltip />
                <Bar dataKey="total" name="المبيعات" fill="#2563eb" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </Card>
          <Card>
            <h3 className="mb-3 font-bold">الإيرادات والتكاليف والمصروفات والربح شهريًا (₪)</h3>
            <ResponsiveContainer width="100%" height={240}>
              <LineChart data={c.profitTrend.map((p) => ({
                month: p.month, revenue: shekel(p.revenue), cogs: shekel(p.cogs),
                expenses: shekel(p.expenses), netProfit: shekel(p.netProfit),
              }))}>
                <CartesianGrid strokeDasharray="3 3" />
                <XAxis dataKey="month" tick={{ fontSize: 11 }} />
                <YAxis tick={{ fontSize: 11 }} />
                <Tooltip />
                <Line type="monotone" dataKey="revenue" name="الإيراد" stroke="#10b981" strokeWidth={2} />
                <Line type="monotone" dataKey="cogs" name="تكلفة البضاعة" stroke="#f59e0b" strokeWidth={2} />
                <Line type="monotone" dataKey="expenses" name="المصروفات" stroke="#ef4444" strokeWidth={2} />
                <Line type="monotone" dataKey="netProfit" name="صافي الربح" stroke="#2563eb" strokeWidth={2} />
              </LineChart>
            </ResponsiveContainer>
          </Card>
          <Card>
            <h3 className="mb-3 font-bold">المبيعات حسب التصنيف</h3>
            <ResponsiveContainer width="100%" height={240}>
              <PieChart>
                <Pie data={c.categorySales.map((x) => ({ name: x.name, value: shekel(x.total) }))} dataKey="value" nameKey="name" outerRadius={85} label>
                  {c.categorySales.map((_, i) => <Cell key={i} fill={COLORS[i % COLORS.length]} />)}
                </Pie>
                <Tooltip />
              </PieChart>
            </ResponsiveContainer>
          </Card>
          <Card>
            <h3 className="mb-3 font-bold">المصروفات حسب التصنيف</h3>
            <ResponsiveContainer width="100%" height={240}>
              <PieChart>
                <Pie data={c.expensesByCategory.map((x) => ({ name: x.name, value: shekel(x.total) }))} dataKey="value" nameKey="name" outerRadius={85} label>
                  {c.expensesByCategory.map((_, i) => <Cell key={i} fill={COLORS[(i + 3) % COLORS.length]} />)}
                </Pie>
                <Tooltip />
              </PieChart>
            </ResponsiveContainer>
          </Card>
          <Card>
            <h3 className="mb-3 font-bold">مقارنة الفروع — المبيعات (₪)</h3>
            <ResponsiveContainer width="100%" height={220}>
              <BarChart data={c.branchSales.map((b) => ({ ...b, total: shekel(b.total) }))}>
                <CartesianGrid strokeDasharray="3 3" />
                <XAxis dataKey="name" tick={{ fontSize: 11 }} />
                <YAxis tick={{ fontSize: 11 }} />
                <Tooltip />
                <Bar dataKey="total" name="المبيعات" fill="#06b6d4" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </Card>
          <Card>
            <h3 className="mb-3 font-bold">الأكثر مبيعًا والأقل حركة</h3>
            <div className="grid grid-cols-2 gap-4 text-sm">
              <div>
                <p className="mb-2 font-semibold text-emerald-700">الأكثر مبيعًا</p>
                {c.topProducts.map((p) => (
                  <p key={p.name} className="flex justify-between border-b border-slate-100 py-1">
                    <span>{p.name}</span><span>{p.quantity} قطعة · {formatMoney(p.total)}</span>
                  </p>
                ))}
                {c.topProducts.length === 0 && <p className="text-slate-400">لا مبيعات في الفترة</p>}
              </div>
              <div>
                <p className="mb-2 font-semibold text-amber-700">الأقل حركة</p>
                {c.slowProducts.map((p) => (
                  <p key={p.name} className="flex justify-between border-b border-slate-100 py-1">
                    <span>{p.name}</span><span>{p.quantity} قطعة</span>
                  </p>
                ))}
              </div>
            </div>
          </Card>
        </div>
      )}

      {branches.data && branches.data.length > 0 && (
        <Card>
          <h3 className="mb-3 font-bold">أداء الفروع</h3>
          <div className="overflow-x-auto">
            <table className="w-full text-start text-sm">
              <thead>
                <tr className="border-b text-slate-500">
                  <th className="py-2 text-start font-medium">الفرع</th>
                  <th className="py-2 text-start font-medium">المبيعات</th>
                  <th className="py-2 text-start font-medium">الفواتير</th>
                  <th className="py-2 text-start font-medium">متوسط الفاتورة</th>
                  <th className="py-2 text-start font-medium">صافي المبيعات</th>
                  <th className="py-2 text-start font-medium">صافي الربح</th>
                  <th className="py-2 text-start font-medium">المخزون</th>
                </tr>
              </thead>
              <tbody>
                {branches.data.map((b) => (
                  <tr key={b.branchId} className="border-b border-slate-100 last:border-0">
                    <td className="py-2 font-medium">{b.name}</td>
                    <td className="py-2">{formatMoney(b.sales)}</td>
                    <td className="py-2">{b.invoices}</td>
                    <td className="py-2">{formatMoney(b.averageInvoice)}</td>
                    <td className="py-2">{formatMoney(b.netSales)}</td>
                    <td className={`py-2 font-semibold ${b.netProfit >= 0 ? 'text-emerald-700' : 'text-red-600'}`}>{formatMoney(b.netProfit)}</td>
                    <td className="py-2">{b.stockUnits} قطعة · {formatMoney(b.stockValue)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </div>
  );
}
