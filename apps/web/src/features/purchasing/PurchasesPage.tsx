import { formatMoney, toMinor } from '@pos/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { Card, ErrorNote, Field, GhostButton, Modal, PageTitle, PrimaryButton, inputClass } from '../../components/ui';
import { apiGet, apiPost, can } from '../../lib/api';
import { useAuth } from '../auth/auth';

interface PurchaseRow {
  id: string;
  number: string;
  branchName: string;
  supplierName: string;
  total: number;
  paidAmount: number;
  remainingAmount: number;
  paymentStatus: string;
  status: string;
  date: string;
}
interface Supplier { id: string; name: string; balance: number }
interface ProductOption { id: string; name: string; sku: string }
interface VariantOption { id: string; color: string; size: string; barcode: string; purchasePrice?: number }

const PAYMENT_LABELS: Record<string, string> = { paid: 'مدفوعة', partial: 'جزئية', unpaid: 'آجلة' };

export default function PurchasesPage() {
  const { me, selectedBranchId } = useAuth();
  const queryClient = useQueryClient();
  const [showNew, setShowNew] = useState(false);
  const [detailId, setDetailId] = useState<string | null>(null);
  const branchQuery = selectedBranchId !== 'all' ? `?branchId=${selectedBranchId}&limit=100` : '?limit=100';
  const purchases = useQuery({
    queryKey: ['purchases', selectedBranchId],
    queryFn: () => apiGet<PurchaseRow[]>(`/api/v1/purchases${branchQuery}`),
  });
  const canCreate = can(me?.user, 'purchases.create');

  return (
    <div>
      <PageTitle title="المشتريات" action={canCreate ? <PrimaryButton onClick={() => setShowNew(true)}>فاتورة شراء جديدة</PrimaryButton> : undefined} />
      <Card>
        {purchases.data && purchases.data.length === 0 && <p className="text-slate-500">لا فواتير شراء بعد.</p>}
        {purchases.data && purchases.data.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full text-start text-sm">
              <thead>
                <tr className="border-b text-slate-500">
                  <th className="py-2 text-start font-medium">الرقم</th>
                  <th className="py-2 text-start font-medium">المورد</th>
                  <th className="py-2 text-start font-medium">الفرع</th>
                  <th className="py-2 text-start font-medium">الإجمالي</th>
                  <th className="py-2 text-start font-medium">المدفوع</th>
                  <th className="py-2 text-start font-medium">المتبقي</th>
                  <th className="py-2 text-start font-medium">الحالة</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {purchases.data.map((p) => (
                  <tr key={p.id} className={`border-b border-slate-100 last:border-0 ${p.status === 'cancelled' ? 'opacity-50' : ''}`}>
                    <td className="py-3" dir="ltr">{p.number}</td>
                    <td className="py-3">{p.supplierName}</td>
                    <td className="py-3">{p.branchName}</td>
                    <td className="py-3 font-semibold">{formatMoney(p.total)}</td>
                    <td className="py-3">{formatMoney(p.paidAmount)}</td>
                    <td className="py-3">{formatMoney(p.remainingAmount)}</td>
                    <td className="py-3">{p.status === 'cancelled' ? 'ملغاة' : PAYMENT_LABELS[p.paymentStatus]}</td>
                    <td className="py-3 text-end"><GhostButton onClick={() => setDetailId(p.id)}>التفاصيل</GhostButton></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      {showNew && (
        <PurchaseModal
          onClose={() => setShowNew(false)}
          onDone={async () => {
            setShowNew(false);
            await queryClient.invalidateQueries({ queryKey: ['purchases'] });
            await queryClient.invalidateQueries({ queryKey: ['suppliers'] });
            await queryClient.invalidateQueries({ queryKey: ['inventory'] });
          }}
        />
      )}
      {detailId && <PurchaseDetailModal id={detailId} onClose={() => setDetailId(null)} />}
    </div>
  );
}

interface Line { productId: string; variantId: string; quantity: number; unitCost: string }

function PurchaseModal({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { me } = useAuth();
  const idempotencyKey = useRef(crypto.randomUUID());
  const [supplierId, setSupplierId] = useState('');
  const [branchId, setBranchId] = useState(me?.branches[0]?.id ?? '');
  const [lines, setLines] = useState<Line[]>([{ productId: '', variantId: '', quantity: 1, unitCost: '' }]);
  const [discount, setDiscount] = useState('0');
  const [paid, setPaid] = useState('0');
  const [method, setMethod] = useState<'cash' | 'bank' | 'card'>('cash');
  const [error, setError] = useState('');

  const suppliers = useQuery({ queryKey: ['suppliers'], queryFn: () => apiGet<Supplier[]>('/api/v1/suppliers') });
  const products = useQuery({ queryKey: ['products-picker'], queryFn: () => apiGet<ProductOption[]>('/api/v1/products?limit=100') });

  const subtotal = lines.reduce((s, l) => s + l.quantity * toMinor(Number(l.unitCost || 0)), 0);
  const total = subtotal - toMinor(Number(discount || 0));

  const save = useMutation({
    mutationFn: () =>
      apiPost('/api/v1/purchases', {
        branchId,
        supplierId,
        items: lines.filter((l) => l.variantId).map((l) => ({
          variantId: l.variantId,
          quantity: l.quantity,
          unitCost: toMinor(Number(l.unitCost)),
        })),
        discount: toMinor(Number(discount || 0)),
        paidAmount: toMinor(Number(paid || 0)),
        paymentMethod: method,
        idempotencyKey: idempotencyKey.current,
      }),
    onSuccess: onDone,
    onError: (e) => setError(e instanceof Error ? e.message : 'حدث خطأ'),
  });

  const updateLine = (idx: number, patch: Partial<Line>) =>
    setLines((prev) => prev.map((l, i) => (i === idx ? { ...l, ...patch } : l)));

  return (
    <Modal title="فاتورة شراء جديدة" onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        <div className="grid grid-cols-2 gap-3">
          <Field label="المورد">
            <select className={inputClass} value={supplierId} onChange={(e) => setSupplierId(e.target.value)} required>
              <option value="">اختر المورد…</option>
              {suppliers.data?.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </Field>
          <Field label="فرع الاستلام">
            <select className={inputClass} value={branchId} onChange={(e) => setBranchId(e.target.value)} required>
              {me?.branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          </Field>
        </div>

        <div className="space-y-3">
          <p className="text-sm font-medium">الأصناف</p>
          {lines.map((line, idx) => (
            <LineEditor
              key={idx}
              line={line}
              products={products.data ?? []}
              onChange={(patch) => updateLine(idx, patch)}
              onRemove={() => setLines((prev) => prev.filter((_, i) => i !== idx))}
            />
          ))}
          <GhostButton type="button" onClick={() => setLines((prev) => [...prev, { productId: '', variantId: '', quantity: 1, unitCost: '' }])}>
            + صنف آخر
          </GhostButton>
        </div>

        <div className="grid grid-cols-3 gap-3">
          <Field label="خصم (₪)"><input className={inputClass} type="number" step="0.01" min="0" value={discount} onChange={(e) => setDiscount(e.target.value)} /></Field>
          <Field label="المدفوع الآن (₪)"><input className={inputClass} type="number" step="0.01" min="0" value={paid} onChange={(e) => setPaid(e.target.value)} /></Field>
          <Field label="طريقة الدفع">
            <select className={inputClass} value={method} onChange={(e) => setMethod(e.target.value as typeof method)}>
              <option value="cash">نقدي</option>
              <option value="bank">تحويل بنكي</option>
              <option value="card">بطاقة</option>
            </select>
          </Field>
        </div>
        <p className="text-sm">
          الإجمالي: <span className="font-bold">{formatMoney(Math.max(0, total))}</span>
          {' · '}المتبقي للمورد: <span className="font-bold">{formatMoney(Math.max(0, total - toMinor(Number(paid || 0))))}</span>
        </p>
        {error && <ErrorNote message={error} />}
        <PrimaryButton type="submit" disabled={save.isPending}>{save.isPending ? 'جارٍ الحفظ…' : 'اعتماد فاتورة الشراء'}</PrimaryButton>
      </form>
    </Modal>
  );
}

function LineEditor({ line, products, onChange, onRemove }: {
  line: Line;
  products: ProductOption[];
  onChange: (patch: Partial<Line>) => void;
  onRemove: () => void;
}) {
  const detail = useQuery({
    queryKey: ['product-variants', line.productId],
    queryFn: () => apiGet<{ variants: VariantOption[] }>(`/api/v1/products/${line.productId}`),
    enabled: !!line.productId,
  });
  return (
    <div className="grid grid-cols-12 items-end gap-2 rounded-lg bg-slate-50 p-3">
      <div className="col-span-4">
        <Field label="المنتج">
          <select className={inputClass} value={line.productId} onChange={(e) => onChange({ productId: e.target.value, variantId: '' })} required>
            <option value="">اختر…</option>
            {products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </Field>
      </div>
      <div className="col-span-3">
        <Field label="اللون/المقاس">
          <select
            className={inputClass}
            value={line.variantId}
            onChange={(e) => {
              const variant = detail.data?.variants.find((v) => v.id === e.target.value);
              onChange({
                variantId: e.target.value,
                unitCost: variant?.purchasePrice ? String(variant.purchasePrice / 100) : line.unitCost,
              });
            }}
            required
          >
            <option value="">اختر…</option>
            {detail.data?.variants.map((v) => (
              <option key={v.id} value={v.id}>{v.color} / {v.size}</option>
            ))}
          </select>
        </Field>
      </div>
      <div className="col-span-2">
        <Field label="الكمية"><input className={inputClass} type="number" min="1" value={line.quantity} onChange={(e) => onChange({ quantity: Number(e.target.value) })} required /></Field>
      </div>
      <div className="col-span-2">
        <Field label="تكلفة الوحدة (₪)"><input className={inputClass} type="number" step="0.01" min="0" value={line.unitCost} onChange={(e) => onChange({ unitCost: e.target.value })} required /></Field>
      </div>
      <div className="col-span-1">
        <GhostButton type="button" onClick={onRemove}>حذف</GhostButton>
      </div>
    </div>
  );
}

function PurchaseDetailModal({ id, onClose }: { id: string; onClose: () => void }) {
  const { me } = useAuth();
  const queryClient = useQueryClient();
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const detail = useQuery({
    queryKey: ['purchase', id],
    queryFn: () =>
      apiGet<{
        number: string; supplierName: string; branchName: string; total: number; paidAmount: number;
        remainingAmount: number; status: string;
        items: { productName: string; color: string; size: string; quantity: number; unitCost: number; lineTotal: number; avgCostBefore: number; avgCostAfter: number }[];
      }>(`/api/v1/purchases/${id}`),
  });
  const cancel = useMutation({
    mutationFn: () => apiPost(`/api/v1/purchases/${id}/cancel`, { reason }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['purchases'] });
      await queryClient.invalidateQueries({ queryKey: ['suppliers'] });
      onClose();
    },
    onError: (e) => setError(e instanceof Error ? e.message : 'حدث خطأ'),
  });

  return (
    <Modal title={detail.data ? `فاتورة ${detail.data.number}` : 'تفاصيل الفاتورة'} onClose={onClose}>
      {detail.data && (
        <div className="space-y-4">
          <p className="text-sm text-slate-600">
            {detail.data.supplierName} · {detail.data.branchName} · الإجمالي {formatMoney(detail.data.total)} ·
            المدفوع {formatMoney(detail.data.paidAmount)} · المتبقي {formatMoney(detail.data.remainingAmount)}
            {detail.data.status === 'cancelled' && ' · ملغاة'}
          </p>
          <table className="w-full text-start text-sm">
            <thead>
              <tr className="border-b text-slate-500">
                <th className="py-2 text-start font-medium">الصنف</th>
                <th className="py-2 text-start font-medium">الكمية</th>
                <th className="py-2 text-start font-medium">التكلفة</th>
                <th className="py-2 text-start font-medium">متوسط التكلفة</th>
              </tr>
            </thead>
            <tbody>
              {detail.data.items.map((i, idx) => (
                <tr key={idx} className="border-b border-slate-100 last:border-0">
                  <td className="py-2">{i.productName} {i.color}/{i.size}</td>
                  <td className="py-2">{i.quantity}</td>
                  <td className="py-2">{formatMoney(i.unitCost)}</td>
                  <td className="py-2">{formatMoney(i.avgCostBefore)} ← {formatMoney(i.avgCostAfter)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {detail.data.status !== 'cancelled' && can(me?.user, 'purchases.cancel') && (
            <div className="space-y-2 border-t pt-4">
              <Field label="سبب الإلغاء">
                <input className={inputClass} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="مطلوب لإلغاء الفاتورة" />
              </Field>
              {error && <ErrorNote message={error} />}
              <button
                className="rounded-lg bg-red-600 px-4 py-2 font-semibold text-white disabled:opacity-50"
                disabled={!reason.trim() || cancel.isPending}
                onClick={() => cancel.mutate()}
              >
                إلغاء الفاتورة وعكس آثارها
              </button>
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}
