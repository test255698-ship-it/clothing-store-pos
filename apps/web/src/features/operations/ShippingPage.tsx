import { formatMoney, toMinor } from '@pos/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { Card, ErrorNote, Field, GhostButton, Modal, PageTitle, PrimaryButton, inputClass } from '../../components/ui';
import { apiGet, apiPost, can } from '../../lib/api';
import { useAuth } from '../auth/auth';

interface Order {
  id: string; number: string; branchName: string; customerName: string;
  address: string; phone: string; total: number; deliveryFee: number;
  collectedAmount: number; status: string; date: string;
}
interface Customer { id: string; name: string }
interface ProductOption { id: string; name: string }
interface VariantOption { id: string; color: string; size: string; salePrice: number }

const STATUS_LABELS: Record<string, string> = {
  pending: 'قيد الانتظار (محجوز)',
  dispatched: 'تم الشحن',
  delivered: 'تم التسليم',
  cancelled: 'ملغي',
};

export default function ShippingPage() {
  const { me, selectedBranchId } = useAuth();
  const queryClient = useQueryClient();
  const [showNew, setShowNew] = useState(false);
  const [delivering, setDelivering] = useState<Order | null>(null);
  const [error, setError] = useState('');
  const orders = useQuery({
    queryKey: ['shipping', selectedBranchId],
    queryFn: () => apiGet<Order[]>(`/api/v1/shipping${selectedBranchId !== 'all' ? `?branchId=${selectedBranchId}` : ''}`),
  });
  const canManage = can(me?.user, 'shipping.manage');

  const act = useMutation({
    mutationFn: ({ id, action }: { id: string; action: 'dispatch' | 'cancel' }) =>
      apiPost(`/api/v1/shipping/${id}/${action}`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['shipping'] }),
    onError: (e) => setError(e instanceof Error ? e.message : 'حدث خطأ'),
  });

  return (
    <div>
      <PageTitle title="طلبات الشحن" action={can(me?.user, 'shipping.create') ? <PrimaryButton onClick={() => setShowNew(true)}>طلب شحن جديد</PrimaryButton> : undefined} />
      <p className="mb-4 text-sm text-slate-600">
        إنشاء الطلب يحجز المخزون فقط؛ الإيراد يُعترف به عند الشحن، والتحصيل عند التسليم لا يُعد إيرادًا جديدًا.
      </p>
      {error && <div className="mb-3"><ErrorNote message={error} /></div>}
      <Card>
        {orders.data?.length === 0 && <p className="text-slate-500">لا طلبات شحن بعد.</p>}
        {orders.data && orders.data.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full text-start text-sm">
              <thead>
                <tr className="border-b text-slate-500">
                  <th className="py-2 text-start font-medium">الطلب</th>
                  <th className="py-2 text-start font-medium">العميل</th>
                  <th className="py-2 text-start font-medium">العنوان</th>
                  <th className="py-2 text-start font-medium">الإجمالي</th>
                  <th className="py-2 text-start font-medium">المحصّل</th>
                  <th className="py-2 text-start font-medium">الحالة</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {orders.data.map((o) => (
                  <tr key={o.id} className="border-b border-slate-100 last:border-0">
                    <td className="py-3" dir="ltr">{o.number}</td>
                    <td className="py-3">{o.customerName}</td>
                    <td className="py-3">{o.address}</td>
                    <td className="py-3 font-semibold">{formatMoney(o.total)}</td>
                    <td className="py-3">{formatMoney(o.collectedAmount)}</td>
                    <td className="py-3">{STATUS_LABELS[o.status]}</td>
                    <td className="py-3 text-end">
                      {canManage && (
                        <div className="flex justify-end gap-2">
                          {o.status === 'pending' && (
                            <>
                              <GhostButton onClick={() => act.mutate({ id: o.id, action: 'dispatch' })}>شحن الآن</GhostButton>
                              <GhostButton onClick={() => act.mutate({ id: o.id, action: 'cancel' })}>إلغاء</GhostButton>
                            </>
                          )}
                          {o.status === 'dispatched' && (
                            <GhostButton onClick={() => setDelivering(o)}>تسليم وتحصيل</GhostButton>
                          )}
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      {showNew && (
        <NewOrderModal
          onClose={() => setShowNew(false)}
          onDone={async () => { setShowNew(false); await queryClient.invalidateQueries({ queryKey: ['shipping'] }); }}
        />
      )}
      {delivering && (
        <DeliverModal
          order={delivering}
          onClose={() => setDelivering(null)}
          onDone={async () => { setDelivering(null); await queryClient.invalidateQueries({ queryKey: ['shipping'] }); }}
        />
      )}
    </div>
  );
}

function NewOrderModal({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { me } = useAuth();
  const idempotencyKey = useRef(crypto.randomUUID());
  const [branchId, setBranchId] = useState(me?.branches[0]?.id ?? '');
  const [customerId, setCustomerId] = useState('');
  const [address, setAddress] = useState('');
  const [deliveryFee, setDeliveryFee] = useState('0');
  const [productId, setProductId] = useState('');
  const [variantId, setVariantId] = useState('');
  const [quantity, setQuantity] = useState(1);
  const [error, setError] = useState('');

  const customers = useQuery({ queryKey: ['customers'], queryFn: () => apiGet<Customer[]>('/api/v1/customers') });
  const products = useQuery({ queryKey: ['products-picker'], queryFn: () => apiGet<ProductOption[]>('/api/v1/products?limit=100') });
  const product = useQuery({
    queryKey: ['shipping-product', productId],
    queryFn: () => apiGet<{ variants: VariantOption[] }>(`/api/v1/products/${productId}`),
    enabled: !!productId,
  });

  const save = useMutation({
    mutationFn: () =>
      apiPost('/api/v1/shipping', {
        branchId, customerId, address,
        deliveryFee: toMinor(Number(deliveryFee || 0)),
        items: [{ variantId, quantity }],
        idempotencyKey: idempotencyKey.current,
      }),
    onSuccess: onDone,
    onError: (e) => setError(e instanceof Error ? e.message : 'حدث خطأ'),
  });

  return (
    <Modal title="طلب شحن جديد (حجز مخزون)" onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        <div className="grid grid-cols-2 gap-3">
          <Field label="الفرع">
            <select className={inputClass} value={branchId} onChange={(e) => setBranchId(e.target.value)} required>
              {me?.branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          </Field>
          <Field label="العميل">
            <select className={inputClass} value={customerId} onChange={(e) => setCustomerId(e.target.value)} required>
              <option value="">اختر…</option>
              {customers.data?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </Field>
        </div>
        <Field label="عنوان التسليم"><input className={inputClass} value={address} onChange={(e) => setAddress(e.target.value)} required /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="المنتج">
            <select className={inputClass} value={productId} onChange={(e) => { setProductId(e.target.value); setVariantId(''); }} required>
              <option value="">اختر…</option>
              {products.data?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </Field>
          <Field label="اللون/المقاس">
            <select className={inputClass} value={variantId} onChange={(e) => setVariantId(e.target.value)} required>
              <option value="">اختر…</option>
              {product.data?.variants.map((v) => (
                <option key={v.id} value={v.id}>{v.color}/{v.size} — {formatMoney(v.salePrice)}</option>
              ))}
            </select>
          </Field>
          <Field label="الكمية"><input className={inputClass} type="number" min="1" value={quantity} onChange={(e) => setQuantity(Number(e.target.value))} /></Field>
          <Field label="رسوم التوصيل (₪)"><input className={inputClass} type="number" step="0.01" min="0" value={deliveryFee} onChange={(e) => setDeliveryFee(e.target.value)} /></Field>
        </div>
        {error && <ErrorNote message={error} />}
        <PrimaryButton type="submit" disabled={save.isPending}>إنشاء الطلب وحجز المخزون</PrimaryButton>
      </form>
    </Modal>
  );
}

function DeliverModal({ order, onClose, onDone }: { order: Order; onClose: () => void; onDone: () => void }) {
  const [collected, setCollected] = useState(String((order.total - order.collectedAmount) / 100));
  const [method, setMethod] = useState<'cash' | 'bank' | 'card'>('cash');
  const [error, setError] = useState('');
  const deliver = useMutation({
    mutationFn: () => apiPost(`/api/v1/shipping/${order.id}/deliver`, { collectedAmount: toMinor(Number(collected || 0)), method }),
    onSuccess: onDone,
    onError: (e) => setError(e instanceof Error ? e.message : 'حدث خطأ'),
  });
  return (
    <Modal title={`تسليم ${order.number}`} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); deliver.mutate(); }}>
        <p className="text-sm text-slate-600">الإجمالي {formatMoney(order.total)} · المتبقي {formatMoney(order.total - order.collectedAmount)}</p>
        <Field label="المبلغ المحصّل (₪)"><input className={inputClass} type="number" step="0.01" min="0" value={collected} onChange={(e) => setCollected(e.target.value)} /></Field>
        <Field label="طريقة التحصيل">
          <select className={inputClass} value={method} onChange={(e) => setMethod(e.target.value as typeof method)}>
            <option value="cash">نقدي</option>
            <option value="bank">تحويل بنكي</option>
            <option value="card">بطاقة</option>
          </select>
        </Field>
        {error && <ErrorNote message={error} />}
        <PrimaryButton type="submit" disabled={deliver.isPending}>تأكيد التسليم والتحصيل</PrimaryButton>
      </form>
    </Modal>
  );
}
