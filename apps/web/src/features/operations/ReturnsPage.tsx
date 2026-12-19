import { formatMoney, toMinor } from '@pos/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { Card, ErrorNote, Field, GhostButton, PageTitle, PrimaryButton, inputClass } from '../../components/ui';
import { apiGet, apiPost } from '../../lib/api';
import { useAuth } from '../auth/auth';

interface SaleRow { id: string; number: string; customerName: string; total: number; remainingAmount: number }
interface SaleItem {
  id: string; variantId: string; productName: string; color: string; size: string;
  quantity: number; returnedQuantity: number; unitPrice: number;
}
interface SaleDetail { id: string; number: string; total: number; subtotal: number; items: SaleItem[] }
interface ProductOption { id: string; name: string }
interface VariantOption { id: string; color: string; size: string; salePrice: number }

export default function ReturnsPage() {
  const { selectedBranchId } = useAuth();
  const [search, setSearch] = useState('');
  const [saleId, setSaleId] = useState<string | null>(null);
  const params = new URLSearchParams({ limit: '50' });
  if (selectedBranchId !== 'all') params.set('branchId', selectedBranchId);
  if (search.trim()) params.set('search', search.trim());
  const sales = useQuery({
    queryKey: ['sales-for-returns', selectedBranchId, search],
    queryFn: () => apiGet<SaleRow[]>(`/api/v1/sales?${params.toString()}`),
  });
  const returns = useQuery({
    queryKey: ['returns', selectedBranchId],
    queryFn: () => apiGet<{ id: string; number: string; saleNumber: string; totalRefund: number; refundMethod: string; date: string }[]>(
      `/api/v1/returns${selectedBranchId !== 'all' ? `?branchId=${selectedBranchId}` : ''}`,
    ),
  });

  return (
    <div>
      <PageTitle title="المرتجعات والاستبدال" />
      {!saleId && (
        <>
          <input
            className={`${inputClass} mb-4 max-w-md`}
            placeholder="ابحث برقم فاتورة البيع الأصلية…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <Card>
            {sales.data?.length === 0 && <p className="text-slate-500">لا فواتير.</p>}
            {sales.data && sales.data.length > 0 && (
              <table className="w-full text-start text-sm">
                <thead>
                  <tr className="border-b text-slate-500">
                    <th className="py-2 text-start font-medium">الفاتورة</th>
                    <th className="py-2 text-start font-medium">العميل</th>
                    <th className="py-2 text-start font-medium">الإجمالي</th>
                    <th className="py-2 text-start font-medium">المتبقي</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {sales.data.map((s) => (
                    <tr key={s.id} className="border-b border-slate-100 last:border-0">
                      <td className="py-3" dir="ltr">{s.number}</td>
                      <td className="py-3">{s.customerName}</td>
                      <td className="py-3 font-semibold">{formatMoney(s.total)}</td>
                      <td className="py-3">{formatMoney(s.remainingAmount)}</td>
                      <td className="py-3 text-end"><GhostButton onClick={() => setSaleId(s.id)}>إرجاع / استبدال</GhostButton></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Card>
          {returns.data && returns.data.length > 0 && (
            <Card>
              <h2 className="mb-3 font-bold">آخر المرتجعات</h2>
              <table className="w-full text-start text-sm">
                <tbody>
                  {returns.data.slice(0, 10).map((r) => (
                    <tr key={r.id} className="border-b border-slate-100 last:border-0">
                      <td className="py-2" dir="ltr">{r.number}</td>
                      <td className="py-2">من فاتورة <span dir="ltr">{r.saleNumber}</span></td>
                      <td className="py-2 font-semibold">{formatMoney(r.totalRefund)}</td>
                      <td className="py-2">{new Date(r.date).toLocaleDateString('ar')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
          )}
        </>
      )}
      {saleId && <ReturnForm saleId={saleId} onBack={() => setSaleId(null)} />}
    </div>
  );
}

function ReturnForm({ saleId, onBack }: { saleId: string; onBack: () => void }) {
  const queryClient = useQueryClient();
  const idempotencyKey = useRef(crypto.randomUUID());
  const [mode, setMode] = useState<'return' | 'exchange'>('return');
  const [quantities, setQuantities] = useState<Record<string, number>>({});
  const [conditions, setConditions] = useState<Record<string, 'resellable' | 'damaged'>>({});
  const [refundMethod, setRefundMethod] = useState<'cash' | 'bank' | 'card'>('cash');
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [done, setDone] = useState('');
  const [newProductId, setNewProductId] = useState('');
  const [newVariantId, setNewVariantId] = useState('');
  const [newQty, setNewQty] = useState(1);
  const [payDifference, setPayDifference] = useState('');

  const detail = useQuery({ queryKey: ['sale-detail', saleId], queryFn: () => apiGet<SaleDetail>(`/api/v1/sales/${saleId}`) });
  const products = useQuery({
    queryKey: ['products-picker'],
    queryFn: () => apiGet<ProductOption[]>('/api/v1/products?limit=100'),
    enabled: mode === 'exchange',
  });
  const newProduct = useQuery({
    queryKey: ['exchange-product', newProductId],
    queryFn: () => apiGet<{ variants: VariantOption[] }>(`/api/v1/products/${newProductId}`),
    enabled: !!newProductId,
  });

  const selectedItems = (detail.data?.items ?? [])
    .filter((i) => (quantities[i.id] ?? 0) > 0)
    .map((i) => ({ saleItemId: i.id, quantity: quantities[i.id], condition: conditions[i.id] ?? 'resellable' as const }));

  const submit = useMutation<
    | { number: string; totalRefund: number; cashRefund: number; receivableCredit: number }
    | { number: string; returnValue: number; newSaleTotal: number; netPaidByCustomer: number }
  >({
    mutationFn: () =>
      mode === 'return'
        ? apiPost<{ number: string; totalRefund: number; cashRefund: number; receivableCredit: number }>('/api/v1/returns', {
            saleId, items: selectedItems, refundMethod, reason, idempotencyKey: idempotencyKey.current,
          })
        : apiPost<{ number: string; returnValue: number; newSaleTotal: number; netPaidByCustomer: number }>('/api/v1/returns/exchange', {
            saleId,
            returnItems: selectedItems,
            newItems: [{ variantId: newVariantId, quantity: newQty }],
            payments: payDifference ? [{ method: 'cash', amount: toMinor(Number(payDifference)) }] : [],
            reason,
            idempotencyKey: idempotencyKey.current,
          }),
    onSuccess: async (data) => {
      if ('totalRefund' in data) {
        setDone(`تم المرتجع ${data.number}: إجمالي ${formatMoney(data.totalRefund)} — تخفيض دين ${formatMoney(data.receivableCredit)} واسترداد ${formatMoney(data.cashRefund)}`);
      } else {
        setDone(`تم الاستبدال ${data.number}: قيمة المرتجع ${formatMoney(data.returnValue)} والجديد ${formatMoney(data.newSaleTotal)} والصافي المدفوع ${formatMoney(data.netPaidByCustomer)}`);
      }
      idempotencyKey.current = crypto.randomUUID();
      await queryClient.invalidateQueries({ queryKey: ['returns'] });
      await queryClient.invalidateQueries({ queryKey: ['sale-detail', saleId] });
    },
    onError: (e) => setError(e instanceof Error ? e.message : 'حدث خطأ'),
  });

  if (detail.isPending) return <p className="text-slate-500">جارٍ التحميل…</p>;
  if (!detail.data) return <p className="text-red-600">الفاتورة غير موجودة</p>;

  return (
    <div>
      <div className="mb-4 flex items-center gap-3">
        <GhostButton onClick={onBack}>← رجوع للفواتير</GhostButton>
        <h2 className="font-bold">فاتورة <span dir="ltr">{detail.data.number}</span></h2>
        <div className="flex gap-2">
          {(['return', 'exchange'] as const).map((m) => (
            <button
              key={m}
              onClick={() => setMode(m)}
              className={`rounded-lg px-4 py-2 text-sm font-medium ${mode === m ? 'bg-blue-600 text-white' : 'bg-white ring-1 ring-slate-300'}`}
            >
              {m === 'return' ? 'إرجاع' : 'استبدال'}
            </button>
          ))}
        </div>
      </div>
      <Card>
        <table className="w-full text-start text-sm">
          <thead>
            <tr className="border-b text-slate-500">
              <th className="py-2 text-start font-medium">الصنف</th>
              <th className="py-2 text-start font-medium">المباع</th>
              <th className="py-2 text-start font-medium">أُرجع سابقًا</th>
              <th className="py-2 text-start font-medium">كمية الإرجاع</th>
              <th className="py-2 text-start font-medium">الحالة</th>
            </tr>
          </thead>
          <tbody>
            {detail.data.items.map((i) => {
              const returnable = i.quantity - i.returnedQuantity;
              return (
                <tr key={i.id} className="border-b border-slate-100 last:border-0">
                  <td className="py-3">{i.productName} {i.color}/{i.size} · {formatMoney(i.unitPrice)}</td>
                  <td className="py-3">{i.quantity}</td>
                  <td className="py-3">{i.returnedQuantity}</td>
                  <td className="py-3">
                    <input
                      type="number" min="0" max={returnable}
                      className="w-20 rounded-lg border border-slate-300 px-2 py-1"
                      value={quantities[i.id] ?? 0}
                      onChange={(e) => setQuantities((prev) => ({ ...prev, [i.id]: Math.min(returnable, Math.max(0, Number(e.target.value))) }))}
                    />
                  </td>
                  <td className="py-3">
                    <select
                      className="rounded-lg border border-slate-300 px-2 py-1"
                      value={conditions[i.id] ?? 'resellable'}
                      onChange={(e) => setConditions((prev) => ({ ...prev, [i.id]: e.target.value as 'resellable' | 'damaged' }))}
                    >
                      <option value="resellable">صالح لإعادة البيع (يعود للمخزون)</option>
                      <option value="damaged">تالف (لا يعود للمخزون)</option>
                    </select>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>

        {mode === 'exchange' && (
          <div className="mt-4 grid grid-cols-2 gap-3 border-t pt-4 md:grid-cols-4">
            <Field label="المنتج الجديد">
              <select className={inputClass} value={newProductId} onChange={(e) => { setNewProductId(e.target.value); setNewVariantId(''); }}>
                <option value="">اختر…</option>
                {products.data?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </Field>
            <Field label="اللون/المقاس">
              <select className={inputClass} value={newVariantId} onChange={(e) => setNewVariantId(e.target.value)}>
                <option value="">اختر…</option>
                {newProduct.data?.variants.map((v) => (
                  <option key={v.id} value={v.id}>{v.color}/{v.size} — {formatMoney(v.salePrice)}</option>
                ))}
              </select>
            </Field>
            <Field label="الكمية">
              <input className={inputClass} type="number" min="1" value={newQty} onChange={(e) => setNewQty(Number(e.target.value))} />
            </Field>
            <Field label="فرق يدفعه العميل نقدًا (₪)">
              <input className={inputClass} type="number" step="0.01" min="0" value={payDifference} onChange={(e) => setPayDifference(e.target.value)} />
            </Field>
          </div>
        )}

        <div className="mt-4 grid grid-cols-2 gap-3 border-t pt-4">
          {mode === 'return' && (
            <Field label="طريقة الاسترداد">
              <select className={inputClass} value={refundMethod} onChange={(e) => setRefundMethod(e.target.value as typeof refundMethod)}>
                <option value="cash">نقدي (يتطلب وردية مفتوحة)</option>
                <option value="bank">تحويل بنكي</option>
                <option value="card">بطاقة</option>
              </select>
            </Field>
          )}
          <Field label="السبب">
            <input className={inputClass} value={reason} onChange={(e) => setReason(e.target.value)} required />
          </Field>
        </div>
        {error && <div className="mt-3"><ErrorNote message={error} /></div>}
        {done && <p className="mt-3 rounded-lg bg-emerald-50 px-4 py-3 text-emerald-800">{done}</p>}
        <div className="mt-4">
          <PrimaryButton
            disabled={submit.isPending || selectedItems.length === 0 || !reason.trim() || (mode === 'exchange' && !newVariantId)}
            onClick={() => { setError(''); setDone(''); submit.mutate(); }}
          >
            {mode === 'return' ? 'اعتماد المرتجع' : 'اعتماد الاستبدال'}
          </PrimaryButton>
        </div>
      </Card>
    </div>
  );
}
