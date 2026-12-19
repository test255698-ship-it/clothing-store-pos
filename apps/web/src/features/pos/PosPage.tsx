import { formatMoney, toMinor } from '@pos/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useRef, useState } from 'react';
import { Card, ErrorNote, Field, GhostButton, Modal, PageTitle, PrimaryButton, inputClass } from '../../components/ui';
import { apiGet, apiPost } from '../../lib/api';
import { useAuth } from '../auth/auth';
import { ReceiptView } from './Receipt';

interface ProductRow { id: string; name: string; sku: string; images: string[]; salePrice: number; totalStock: number }
interface VariantRow { totalStock?: number; id: string; color: string; size: string; barcode: string; salePrice: number; stock: { branchId: string; quantity: number; reservedQuantity?: number }[] }
interface CartLine { variantId: string; name: string; color: string; size: string; price: number; quantity: number; available: number }
interface Register { id: string; branchId: string; openingCash: number; openedAt: string }
interface Customer { id: string; name: string; phone: string; balance: number }

export default function PosPage() {
  const { me, selectedBranchId } = useAuth();
  const queryClient = useQueryClient();
  const branchId = selectedBranchId !== 'all' ? selectedBranchId : (me?.branches[0]?.id ?? '');
  const [search, setSearch] = useState('');
  const [cart, setCart] = useState<CartLine[]>([]);
  const [picking, setPicking] = useState<ProductRow | null>(null);
  const [error, setError] = useState('');
  const [receiptId, setReceiptId] = useState<string | null>(null);
  const idempotencyKey = useRef(crypto.randomUUID());

  const register = useQuery({ queryKey: ['register-current'], queryFn: () => apiGet<Register | null>('/api/v1/registers/current') });
  // Selling always happens on the open shift's branch, whatever the top selector shows.
  const effectiveBranchId = register.data?.branchId ?? branchId;
  const products = useQuery({
    queryKey: ['pos-products', search, effectiveBranchId],
    queryFn: () => apiGet<ProductRow[]>(`/api/v1/products?limit=60&status=active&branchId=${effectiveBranchId}&search=${encodeURIComponent(search)}`),
    enabled: !!effectiveBranchId,
  });

  const addLine = (line: Omit<CartLine, 'quantity'>) => {
    setError('');
    setCart((prev) => {
      const existing = prev.find((l) => l.variantId === line.variantId);
      if (existing) {
        if (existing.quantity + 1 > existing.available) {
          setError('الكمية تتجاوز المخزون المتاح في الفرع');
          return prev;
        }
        return prev.map((l) => (l.variantId === line.variantId ? { ...l, quantity: l.quantity + 1 } : l));
      }
      if (line.available <= 0) {
        setError('هذا الصنف نافد في الفرع');
        return prev;
      }
      return [...prev, { ...line, quantity: 1 }];
    });
  };

  const scanBarcode = async (barcode: string) => {
    try {
      const found = await apiGet<{ variant: VariantRow & { productName: string }; product: { name: string } }>(
        `/api/v1/products/barcode/${encodeURIComponent(barcode)}?branchId=${effectiveBranchId}`,
      );
      const row = found.variant.stock.find((s) => s.branchId === effectiveBranchId);
      const available = row ? row.quantity - (row.reservedQuantity ?? 0) : 0;
      addLine({
        variantId: found.variant.id,
        name: found.product.name,
        color: found.variant.color,
        size: found.variant.size,
        price: found.variant.salePrice,
        available,
      });
      setSearch('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'الباركود غير موجود');
    }
  };

  if (register.isPending) return <p className="text-slate-500">جارٍ التحميل…</p>;
  if (!register.data) {
    return (
      <OpenRegister
        branchId={branchId}
        onOpened={() => queryClient.invalidateQueries({ queryKey: ['register-current'] })}
      />
    );
  }

  return (
    <div>
      <PageTitle
        title="نقطة البيع"
        action={<CloseRegisterButton register={register.data} />}
      />
      <p className="mb-4 text-sm text-slate-600">
        وردية مفتوحة منذ {new Date(register.data.openedAt).toLocaleTimeString('ar')} · رصيد افتتاحي {formatMoney(register.data.openingCash)}
        · فرع الوردية: {me?.branches.find((b) => b.id === effectiveBranchId)?.name ?? ''}
        {selectedBranchId !== 'all' && selectedBranchId !== effectiveBranchId && ' · تنبيه: البيع يتم على فرع الوردية لا الفرع المختار من الأعلى — أغلق الوردية وافتحها على الفرع الصحيح للتبديل'}
      </p>
      <div className="grid gap-5 lg:grid-cols-5">
        <div className="lg:col-span-3">
          <input
            className={`${inputClass} mb-4 text-lg`}
            placeholder="ابحث بالاسم أو SKU، أو امسح الباركود ثم Enter…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && search.trim()) void scanBarcode(search.trim());
            }}
            autoFocus
          />
          {error && <div className="mb-3"><ErrorNote message={error} /></div>}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4">
            {products.data?.map((p) => (
              <button
                key={p.id}
                onClick={() => setPicking(p)}
                className="rounded-2xl bg-white p-3 text-start shadow-sm ring-1 ring-slate-200 transition hover:ring-blue-400"
              >
                {p.images[0] ? (
                  <img src={p.images[0]} alt="" className="mb-2 h-20 w-full rounded-lg object-cover" />
                ) : (
                  <div className="mb-2 flex h-20 items-center justify-center rounded-lg bg-slate-100 text-2xl">👕</div>
                )}
                <p className="font-medium leading-tight">{p.name}</p>
                <p className="text-sm text-blue-700">{formatMoney(p.salePrice)}</p>
                <p className={`text-xs ${p.totalStock === 0 ? 'text-red-600' : 'text-slate-500'}`}>
                  المتاح: {p.totalStock}
                </p>
              </button>
            ))}
          </div>
        </div>
        <div className="lg:col-span-2">
          <CheckoutPanel
            cart={cart}
            setCart={setCart}
            branchId={effectiveBranchId}
            idempotencyKey={idempotencyKey}
            onSold={(saleId) => {
              setCart([]);
              idempotencyKey.current = crypto.randomUUID();
              setReceiptId(saleId);
              void queryClient.invalidateQueries({ queryKey: ['pos-products'] });
            }}
          />
        </div>
      </div>

      {picking && (
        <VariantPicker
          product={picking}
          branchId={effectiveBranchId}
          onClose={() => setPicking(null)}
          onPick={(line) => { addLine(line); setPicking(null); }}
        />
      )}
      {receiptId && (
        <Modal title="فاتورة البيع" onClose={() => setReceiptId(null)}>
          <ReceiptView saleId={receiptId} />
          <div className="mt-4 flex gap-2 print:hidden">
            <PrimaryButton onClick={() => window.print()}>طباعة 80مم</PrimaryButton>
            <GhostButton onClick={() => setReceiptId(null)}>بيع جديد</GhostButton>
          </div>
        </Modal>
      )}
    </div>
  );
}

function OpenRegister({ branchId, onOpened }: { branchId: string; onOpened: () => void }) {
  const { me } = useAuth();
  const [selectedBranch, setSelectedBranch] = useState(branchId);
  const [openingCash, setOpeningCash] = useState('0');
  const [error, setError] = useState('');
  const open = useMutation({
    mutationFn: () => apiPost('/api/v1/registers/open', { branchId: selectedBranch, openingCash: toMinor(Number(openingCash || 0)) }),
    onSuccess: onOpened,
    onError: (e) => setError(e instanceof Error ? e.message : 'حدث خطأ'),
  });
  return (
    <div className="mx-auto max-w-md">
      <PageTitle title="فتح وردية صندوق" />
      <Card>
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); open.mutate(); }}>
          <p className="text-sm text-slate-600">لا يمكن البيع دون وردية مفتوحة. أدخل النقد الموجود في الصندوق عند بدء الوردية.</p>
          <Field label="الفرع">
            <select className={inputClass} value={selectedBranch} onChange={(e) => setSelectedBranch(e.target.value)} required>
              {me?.branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          </Field>
          <Field label="الرصيد الافتتاحي (₪)">
            <input className={inputClass} type="number" step="0.01" min="0" value={openingCash} onChange={(e) => setOpeningCash(e.target.value)} />
          </Field>
          {error && <ErrorNote message={error} />}
          <PrimaryButton type="submit" disabled={open.isPending}>فتح الوردية</PrimaryButton>
        </form>
      </Card>
    </div>
  );
}

function CloseRegisterButton({ register }: { register: Register }) {
  const queryClient = useQueryClient();
  const [show, setShow] = useState(false);
  const [counted, setCounted] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [result, setResult] = useState<{ expectedCash: number; difference: number; salesCount: number; salesTotal: number } | null>(null);
  const close = useMutation({
    mutationFn: () =>
      apiPost<{ expectedCash: number; difference: number; salesCount: number; salesTotal: number }>(
        `/api/v1/registers/${register.id}/close`,
        { countedCash: toMinor(Number(counted || 0)), differenceReason: reason },
      ),
    onSuccess: (data) => setResult(data),
    onError: (e) => setError(e instanceof Error ? e.message : 'حدث خطأ'),
  });
  return (
    <>
      <GhostButton onClick={() => setShow(true)}>إغلاق الوردية</GhostButton>
      {show && (
        <Modal title="إغلاق الوردية ومطابقة الصندوق" onClose={() => { setShow(false); if (result) void queryClient.invalidateQueries({ queryKey: ['register-current'] }); }}>
          {!result ? (
            <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); close.mutate(); }}>
              <Field label="النقد المعدود فعليًا في الصندوق (₪)">
                <input className={inputClass} type="number" step="0.01" min="0" value={counted} onChange={(e) => setCounted(e.target.value)} required />
              </Field>
              <Field label="سبب الفرق (إن وجد)">
                <input className={inputClass} value={reason} onChange={(e) => setReason(e.target.value)} />
              </Field>
              {error && <ErrorNote message={error} />}
              <PrimaryButton type="submit" disabled={close.isPending}>إغلاق ومطابقة</PrimaryButton>
            </form>
          ) : (
            <div className="space-y-2 text-sm">
              <p>النقد المتوقع: <span className="font-bold">{formatMoney(result.expectedCash)}</span></p>
              <p>الفرق: <span className={`font-bold ${result.difference === 0 ? 'text-emerald-600' : 'text-red-600'}`}>{formatMoney(result.difference)}</span></p>
              <p>فواتير الوردية: {result.salesCount} · إجمالي المبيعات: {formatMoney(result.salesTotal)}</p>
              <PrimaryButton onClick={() => { setShow(false); void queryClient.invalidateQueries({ queryKey: ['register-current'] }); }}>تم</PrimaryButton>
            </div>
          )}
        </Modal>
      )}
    </>
  );
}

function VariantPicker({ product, branchId, onClose, onPick }: {
  product: ProductRow;
  branchId: string;
  onClose: () => void;
  onPick: (line: Omit<CartLine, 'quantity'>) => void;
}) {
  const detail = useQuery({
    queryKey: ['pos-product', product.id, branchId],
    queryFn: () => apiGet<{ variants: VariantRow[] }>(`/api/v1/products/${product.id}?branchId=${branchId}`),
  });
  return (
    <Modal title={`${product.name} — اختر اللون والمقاس`} onClose={onClose}>
      <div className="grid grid-cols-2 gap-2">
        {detail.data?.variants.map((v) => {
          const row = v.stock.find((s) => s.branchId === branchId);
          const available = row ? row.quantity - (row.reservedQuantity ?? 0) : v.totalStock ?? 0;
          return (
            <button
              key={v.id}
              disabled={available === 0}
              onClick={() => onPick({ variantId: v.id, name: product.name, color: v.color, size: v.size, price: v.salePrice, available })}
              className="rounded-lg bg-slate-50 p-3 text-start ring-1 ring-slate-200 enabled:hover:ring-blue-400 disabled:opacity-40"
            >
              <p className="font-medium">{v.color} / {v.size}</p>
              <p className="text-sm text-blue-700">{formatMoney(v.salePrice)}</p>
              <p className="text-xs text-slate-500">المتاح: {available}</p>
            </button>
          );
        })}
      </div>
    </Modal>
  );
}

function CheckoutPanel({ cart, setCart, branchId, idempotencyKey, onSold }: {
  cart: CartLine[];
  setCart: (cart: CartLine[]) => void;
  branchId: string;
  idempotencyKey: React.RefObject<string>;
  onSold: (saleId: string) => void;
}) {
  const { me } = useAuth();
  const queryClient = useQueryClient();
  const [discountPercent, setDiscountPercent] = useState(0);
  const [discountReason, setDiscountReason] = useState('');
  const [customerId, setCustomerId] = useState('');
  const [newCustomer, setNewCustomer] = useState('');
  const [cash, setCash] = useState('');
  const [bank, setBank] = useState('');
  const [card, setCard] = useState('');
  const [error, setError] = useState('');

  const customers = useQuery({ queryKey: ['customers'], queryFn: () => apiGet<Customer[]>('/api/v1/customers') });
  const promoPreview = useQuery({
    queryKey: ['promo-preview', cart.map((l) => `${l.variantId}:${l.quantity}`).join(',')],
    queryFn: () =>
      apiPost<{ promotion: { name: string; discount: number; stackableWithManual: boolean } | null }>('/api/v1/promotions/preview', {
        items: cart.map((l) => ({ variantId: l.variantId, quantity: l.quantity })),
      }),
    enabled: cart.length > 0,
  });
  const promo = promoPreview.data?.promotion ?? null;
  const subtotal = useMemo(() => cart.reduce((s, l) => s + l.price * l.quantity, 0), [cart]);
  const manualDiscount = Math.round((subtotal * discountPercent) / 100);
  const discountTotal = promo
    ? promo.stackableWithManual
      ? Math.min(subtotal, manualDiscount + promo.discount)
      : Math.max(manualDiscount, promo.discount)
    : manualDiscount;
  const total = subtotal - discountTotal;
  const paid = toMinor(Number(cash || 0)) + toMinor(Number(bank || 0)) + toMinor(Number(card || 0));
  const remaining = total - paid;

  const createCustomer = useMutation({
    mutationFn: () => apiPost<Customer>('/api/v1/customers', { name: newCustomer }),
    onSuccess: async (c) => {
      await queryClient.invalidateQueries({ queryKey: ['customers'] });
      setCustomerId(c.id);
      setNewCustomer('');
    },
    onError: (e) => setError(e instanceof Error ? e.message : 'حدث خطأ'),
  });

  const checkout = useMutation({
    mutationFn: () =>
      apiPost<{ id: string }>('/api/v1/sales', {
        branchId,
        customerId: customerId || null,
        items: cart.map((l) => ({ variantId: l.variantId, quantity: l.quantity })),
        discountPercent,
        discountReason: discountReason || undefined,
        payments: [
          { method: 'cash', amount: toMinor(Number(cash || 0)) },
          { method: 'bank', amount: toMinor(Number(bank || 0)) },
          { method: 'card', amount: toMinor(Number(card || 0)) },
        ].filter((p) => p.amount > 0),
        idempotencyKey: idempotencyKey.current,
      }),
    onSuccess: (data) => {
      setDiscountPercent(0);
      setDiscountReason('');
      setCash(''); setBank(''); setCard('');
      setCustomerId('');
      onSold(data.id);
    },
    onError: (e) => setError(e instanceof Error ? e.message : 'حدث خطأ'),
  });

  return (
    <Card>
      <h2 className="mb-3 font-bold">سلة البيع</h2>
      {cart.length === 0 && <p className="text-sm text-slate-500">السلة فارغة — اختر منتجًا أو امسح باركود.</p>}
      <div className="space-y-2">
        {cart.map((line) => (
          <div key={line.variantId} className="flex items-center gap-2 rounded-lg bg-slate-50 p-2 text-sm">
            <div className="flex-1">
              <p className="font-medium leading-tight">{line.name}</p>
              <p className="text-xs text-slate-500">{line.color} / {line.size} · {formatMoney(line.price)}</p>
            </div>
            <div className="flex items-center gap-1">
              <button className="h-7 w-7 rounded bg-white ring-1 ring-slate-300" onClick={() => setCart(cart.map((l) => l.variantId === line.variantId ? { ...l, quantity: Math.max(1, l.quantity - 1) } : l))}>−</button>
              <span className="w-8 text-center font-semibold">{line.quantity}</span>
              <button
                className="h-7 w-7 rounded bg-white ring-1 ring-slate-300"
                onClick={() => {
                  if (line.quantity + 1 > line.available) { setError('الكمية تتجاوز المخزون المتاح'); return; }
                  setCart(cart.map((l) => l.variantId === line.variantId ? { ...l, quantity: l.quantity + 1 } : l));
                }}
              >+</button>
            </div>
            <span className="w-20 text-end font-semibold">{formatMoney(line.price * line.quantity)}</span>
            <button className="text-red-600" onClick={() => setCart(cart.filter((l) => l.variantId !== line.variantId))}>✕</button>
          </div>
        ))}
      </div>

      <div className="mt-4 space-y-3 border-t pt-4">
        <div className="grid grid-cols-2 gap-3">
          <Field label={`خصم % (حدك ${me?.user.isSuperAdmin ? 'غير محدود' : `${me?.user.maxDiscountPercent}%`})`}>
            <input className={inputClass} type="number" min="0" max="100" value={discountPercent} onChange={(e) => setDiscountPercent(Number(e.target.value))} />
          </Field>
          <Field label="سبب الخصم">
            <input className={inputClass} value={discountReason} onChange={(e) => setDiscountReason(e.target.value)} placeholder="مطلوب عند وجود خصم" />
          </Field>
        </div>
        <Field label="العميل (مطلوب للآجل/الجزئي)">
          <select className={inputClass} value={customerId} onChange={(e) => setCustomerId(e.target.value)}>
            <option value="">زبون نقدي</option>
            {customers.data?.map((c) => (
              <option key={c.id} value={c.id}>{c.name}{c.balance > 0 ? ` — عليه ${formatMoney(c.balance)}` : ''}</option>
            ))}
          </select>
        </Field>
        <div className="flex gap-2">
          <input className={inputClass} placeholder="عميل جديد سريع…" value={newCustomer} onChange={(e) => setNewCustomer(e.target.value)} />
          <GhostButton type="button" onClick={() => newCustomer.trim() && createCustomer.mutate()}>إضافة</GhostButton>
        </div>
        <div className="grid grid-cols-3 gap-2">
          <Field label="نقدي (₪)"><input className={inputClass} type="number" step="0.01" min="0" value={cash} onChange={(e) => setCash(e.target.value)} /></Field>
          <Field label="بنك (₪)"><input className={inputClass} type="number" step="0.01" min="0" value={bank} onChange={(e) => setBank(e.target.value)} /></Field>
          <Field label="بطاقة (₪)"><input className={inputClass} type="number" step="0.01" min="0" value={card} onChange={(e) => setCard(e.target.value)} /></Field>
        </div>
        <div className="space-y-1 text-sm">
          <p className="flex justify-between"><span>المجموع</span><span>{formatMoney(subtotal)}</span></p>
          {promo && (
            <p className="flex justify-between text-emerald-700">
              <span>عرض: {promo.name}</span><span>-{formatMoney(promo.discount)}</span>
            </p>
          )}
          {discountTotal > 0 && <p className="flex justify-between"><span>إجمالي الخصم</span><span>-{formatMoney(discountTotal)}</span></p>}
          <p className="flex justify-between text-lg font-bold"><span>الإجمالي</span><span>{formatMoney(total)}</span></p>
          <p className={`flex justify-between font-semibold ${remaining > 0 ? 'text-amber-700' : 'text-emerald-700'}`}>
            <span>{remaining > 0 ? 'المتبقي على العميل' : remaining < 0 ? 'زيادة مدفوعة' : 'مدفوع بالكامل'}</span>
            <span>{formatMoney(Math.abs(remaining))}</span>
          </p>
        </div>
        {error && <ErrorNote message={error} />}
        <PrimaryButton
          className="w-full py-3 text-lg"
          disabled={cart.length === 0 || checkout.isPending}
          onClick={() => { setError(''); checkout.mutate(); }}
        >
          {checkout.isPending ? 'جارٍ اعتماد البيع…' : 'اعتماد البيع'}
        </PrimaryButton>
        <GhostButton
          type="button"
          className="w-full"
          onClick={() => setCash(String(total / 100))}
        >
          دفع الإجمالي نقدًا
        </GhostButton>
      </div>
    </Card>
  );
}
