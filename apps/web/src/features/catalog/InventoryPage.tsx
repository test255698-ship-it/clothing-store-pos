import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Card, ErrorNote, Field, GhostButton, Modal, PageTitle, PrimaryButton, inputClass } from '../../components/ui';
import { apiGet, apiPost, apiPut, can } from '../../lib/api';
import { useAuth } from '../auth/auth';

interface StockRow {
  variantId: string;
  branchId: string;
  branchName: string;
  productName: string;
  color: string;
  size: string;
  barcode: string;
  quantity: number;
  isLow: boolean;
  isOut: boolean;
}
interface Alerts { outOfStock: StockRow[]; lowStock: StockRow[]; total: number }
interface Movement {
  id: string;
  type: string;
  quantityDelta: number;
  quantityAfter: number;
  note: string;
  productName: string;
  color: string;
  size: string;
  branchName: string;
  createdAt: string;
}

const TYPE_LABELS: Record<string, string> = {
  opening: 'افتتاحي',
  adjustment: 'تسوية',
  stocktake: 'جرد',
  purchase: 'شراء',
  sale: 'بيع',
  return: 'مرتجع',
  transfer_out: 'نقل صادر',
  transfer_in: 'نقل وارد',
};

export default function InventoryPage() {
  const { me, selectedBranchId } = useAuth();
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<'stock' | 'movements' | 'stocktake'>('stock');
  const [adjusting, setAdjusting] = useState<StockRow | null>(null);
  const branchQuery = selectedBranchId !== 'all' ? `?branchId=${selectedBranchId}&limit=200` : '?limit=200';

  const stock = useQuery({ queryKey: ['inventory', selectedBranchId], queryFn: () => apiGet<StockRow[]>(`/api/v1/inventory${branchQuery}`) });
  const alerts = useQuery({ queryKey: ['inventory-alerts', selectedBranchId], queryFn: () => apiGet<Alerts>(`/api/v1/inventory/alerts${selectedBranchId !== 'all' ? `?branchId=${selectedBranchId}` : ''}`) });
  const movements = useQuery({
    queryKey: ['movements', selectedBranchId],
    queryFn: () => apiGet<Movement[]>(`/api/v1/inventory/movements${branchQuery}`),
    enabled: tab === 'movements',
  });
  const canAdjust = can(me?.user, 'inventory.adjust');

  return (
    <div>
      <PageTitle title="المخزون" />
      {alerts.data && alerts.data.total > 0 && (
        <div className="mb-4 rounded-lg bg-amber-50 px-4 py-3 text-sm text-amber-800 ring-1 ring-amber-200">
          تنبيهات مخزون: {alerts.data.outOfStock.length} صنف نافد، {alerts.data.lowStock.length} صنف منخفض
          {alerts.data.outOfStock.slice(0, 3).map((a) => ` · ${a.productName} ${a.color}/${a.size} (${a.branchName})`)}
        </div>
      )}
      <div className="mb-4 flex gap-2">
        {([['stock', 'المخزون الحالي'], ['movements', 'حركات المخزون'], ['stocktake', 'الجرد']] as const).map(([id, label]) => (
          <button
            key={id}
            onClick={() => setTab(id)}
            className={`rounded-lg px-4 py-2 text-sm font-medium ${tab === id ? 'bg-blue-600 text-white' : 'bg-white ring-1 ring-slate-300'}`}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === 'stock' && (
        <Card>
          {stock.data && stock.data.length === 0 && <p className="text-slate-500">لا مخزون مسجل بعد.</p>}
          {stock.data && stock.data.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full text-start text-sm">
                <thead>
                  <tr className="border-b text-slate-500">
                    <th className="py-2 text-start font-medium">المنتج</th>
                    <th className="py-2 text-start font-medium">اللون/المقاس</th>
                    <th className="py-2 text-start font-medium">الفرع</th>
                    <th className="py-2 text-start font-medium">الكمية</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {stock.data.map((r) => (
                    <tr key={`${r.variantId}-${r.branchId}`} className="border-b border-slate-100 last:border-0">
                      <td className="py-3 font-medium">{r.productName}</td>
                      <td className="py-3">{r.color} / {r.size}</td>
                      <td className="py-3">{r.branchName}</td>
                      <td className={`py-3 font-semibold ${r.isOut ? 'text-red-600' : r.isLow ? 'text-amber-600' : ''}`}>
                        {r.quantity}{r.isOut ? ' (نافد)' : r.isLow ? ' (منخفض)' : ''}
                      </td>
                      <td className="py-3 text-end">
                        {canAdjust && <GhostButton onClick={() => setAdjusting(r)}>تسوية</GhostButton>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      )}

      {tab === 'movements' && (
        <Card>
          {movements.data && (
            <div className="overflow-x-auto">
              <table className="w-full text-start text-sm">
                <thead>
                  <tr className="border-b text-slate-500">
                    <th className="py-2 text-start font-medium">التاريخ</th>
                    <th className="py-2 text-start font-medium">النوع</th>
                    <th className="py-2 text-start font-medium">الصنف</th>
                    <th className="py-2 text-start font-medium">الفرع</th>
                    <th className="py-2 text-start font-medium">التغيير</th>
                    <th className="py-2 text-start font-medium">بعد الحركة</th>
                    <th className="py-2 text-start font-medium">ملاحظة</th>
                  </tr>
                </thead>
                <tbody>
                  {movements.data.map((m) => (
                    <tr key={m.id} className="border-b border-slate-100 last:border-0">
                      <td className="py-3">{new Date(m.createdAt).toLocaleString('ar')}</td>
                      <td className="py-3">{TYPE_LABELS[m.type] ?? m.type}</td>
                      <td className="py-3">{m.productName} {m.color}/{m.size}</td>
                      <td className="py-3">{m.branchName}</td>
                      <td className={`py-3 font-semibold ${m.quantityDelta < 0 ? 'text-red-600' : 'text-emerald-600'}`}>
                        {m.quantityDelta > 0 ? `+${m.quantityDelta}` : m.quantityDelta}
                      </td>
                      <td className="py-3">{m.quantityAfter}</td>
                      <td className="py-3 text-slate-500">{m.note}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      )}

      {tab === 'stocktake' && <StocktakePanel onDone={() => queryClient.invalidateQueries()} />}

      {adjusting && (
        <AdjustModal
          row={adjusting}
          onClose={() => setAdjusting(null)}
          onDone={async () => {
            setAdjusting(null);
            await queryClient.invalidateQueries({ queryKey: ['inventory'] });
            await queryClient.invalidateQueries({ queryKey: ['inventory-alerts'] });
          }}
        />
      )}
    </div>
  );
}

function AdjustModal({ row, onClose, onDone }: { row: StockRow; onClose: () => void; onDone: () => void }) {
  const [newQuantity, setNewQuantity] = useState(row.quantity);
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const save = useMutation({
    mutationFn: () => apiPost('/api/v1/inventory/adjust', { branchId: row.branchId, variantId: row.variantId, newQuantity, reason }),
    onSuccess: onDone,
    onError: (e) => setError(e instanceof Error ? e.message : 'حدث خطأ'),
  });
  return (
    <Modal title={`تسوية مخزون: ${row.productName} ${row.color}/${row.size}`} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        <p className="text-sm text-slate-500">الفرع: {row.branchName} · الكمية الحالية: {row.quantity}</p>
        <Field label="الكمية الجديدة"><input className={inputClass} type="number" min="0" value={newQuantity} onChange={(e) => setNewQuantity(Number(e.target.value))} required /></Field>
        <Field label="سبب التسوية"><input className={inputClass} value={reason} onChange={(e) => setReason(e.target.value)} required placeholder="تالف / خطأ إدخال / ..." /></Field>
        {error && <ErrorNote message={error} />}
        <PrimaryButton type="submit" disabled={save.isPending}>حفظ التسوية</PrimaryButton>
      </form>
    </Modal>
  );
}

function StocktakePanel({ onDone }: { onDone: () => void }) {
  const { me, selectedBranchId } = useAuth();
  const [branchId, setBranchId] = useState(selectedBranchId !== 'all' ? selectedBranchId : (me?.branches[0]?.id ?? ''));
  const [stocktakeId, setStocktakeId] = useState<string | null>(null);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  const detail = useQuery({
    queryKey: ['stocktake', stocktakeId],
    queryFn: () => apiGet<{ items: { variantId: string; expectedQuantity: number; productName: string; color: string; size: string }[] }>(`/api/v1/inventory/stocktakes/${stocktakeId}`),
    enabled: !!stocktakeId,
  });

  const start = useMutation({
    mutationFn: () => apiPost<{ id: string }>('/api/v1/inventory/stocktakes', { branchId }),
    onSuccess: (data) => { setStocktakeId(data.id); setError(''); },
    onError: (e) => setError(e instanceof Error ? e.message : 'حدث خطأ'),
  });

  const complete = useMutation({
    mutationFn: async () => {
      const items = detail.data?.items ?? [];
      await apiPut(`/api/v1/inventory/stocktakes/${stocktakeId}/counts`, {
        counts: items.map((i) => ({ variantId: i.variantId, countedQuantity: counts[i.variantId] ?? i.expectedQuantity })),
      });
      return apiPost<{ adjustments: number }>(`/api/v1/inventory/stocktakes/${stocktakeId}/complete`);
    },
    onSuccess: (data) => {
      setMessage(`اكتمل الجرد: ${data.adjustments} تسوية طُبّقت على المخزون.`);
      setStocktakeId(null);
      onDone();
    },
    onError: (e) => setError(e instanceof Error ? e.message : 'حدث خطأ'),
  });

  return (
    <Card>
      {!stocktakeId && (
        <div className="flex flex-wrap items-end gap-4">
          <Field label="فرع الجرد">
            <select className={inputClass} value={branchId} onChange={(e) => setBranchId(e.target.value)}>
              {me?.branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          </Field>
          <PrimaryButton onClick={() => start.mutate()} disabled={start.isPending}>بدء جرد جديد</PrimaryButton>
        </div>
      )}
      {message && <p className="mt-3 text-emerald-700">{message}</p>}
      {error && <div className="mt-3"><ErrorNote message={error} /></div>}
      {stocktakeId && detail.data && (
        <div className="mt-4">
          <table className="w-full text-start text-sm">
            <thead>
              <tr className="border-b text-slate-500">
                <th className="py-2 text-start font-medium">الصنف</th>
                <th className="py-2 text-start font-medium">المتوقع</th>
                <th className="py-2 text-start font-medium">المعدود فعليًا</th>
              </tr>
            </thead>
            <tbody>
              {detail.data.items.map((i) => (
                <tr key={i.variantId} className="border-b border-slate-100 last:border-0">
                  <td className="py-2">{i.productName} {i.color}/{i.size}</td>
                  <td className="py-2">{i.expectedQuantity}</td>
                  <td className="py-2">
                    <input
                      type="number"
                      min="0"
                      className="w-24 rounded-lg border border-slate-300 px-2 py-1"
                      value={counts[i.variantId] ?? i.expectedQuantity}
                      onChange={(e) => setCounts((prev) => ({ ...prev, [i.variantId]: Number(e.target.value) }))}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="mt-4 flex gap-2">
            <PrimaryButton onClick={() => complete.mutate()} disabled={complete.isPending}>إكمال الجرد وتطبيق التسويات</PrimaryButton>
            <GhostButton
              onClick={async () => {
                await apiPost(`/api/v1/inventory/stocktakes/${stocktakeId}/cancel`).catch(() => undefined);
                setStocktakeId(null);
              }}
            >
              إلغاء الجرد
            </GhostButton>
          </div>
        </div>
      )}
    </Card>
  );
}
