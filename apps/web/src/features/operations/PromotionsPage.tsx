import { formatMoney, toMinor } from '@pos/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Card, ErrorNote, Field, GhostButton, Modal, PageTitle, PrimaryButton, inputClass } from '../../components/ui';
import { apiGet, apiPost, apiPut, can } from '../../lib/api';
import { useAuth } from '../auth/auth';

interface Promotion {
  id: string; name: string; type: 'percent' | 'fixed'; value: number;
  scope: 'all' | 'product' | 'category'; targetId: string | null;
  minQuantity: number; minSubtotal: number;
  startDate: string; endDate: string; priority: number;
  stackableWithManual: boolean; isActive: boolean;
}

export default function PromotionsPage() {
  const { me } = useAuth();
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState<Promotion | 'new' | null>(null);
  const promotions = useQuery({ queryKey: ['promotions'], queryFn: () => apiGet<Promotion[]>('/api/v1/promotions') });
  const canManage = can(me?.user, 'promotions.manage');
  const now = Date.now();

  const toggle = useMutation({
    mutationFn: (p: Promotion) => apiPut(`/api/v1/promotions/${p.id}`, { isActive: !p.isActive }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['promotions'] }),
  });

  return (
    <div>
      <PageTitle title="العروض الترويجية" action={canManage ? <PrimaryButton onClick={() => setEditing('new')}>عرض جديد</PrimaryButton> : undefined} />
      <p className="mb-4 text-sm text-slate-600">
        يُطبق أفضل عرض واحد فقط تلقائيًا في نقطة البيع، ولا يتراكم مع الخصم اليدوي إلا إذا سمحت بذلك صراحة في العرض.
      </p>
      <Card>
        {promotions.data?.length === 0 && <p className="text-slate-500">لا عروض بعد.</p>}
        {promotions.data && promotions.data.length > 0 && (
          <table className="w-full text-start text-sm">
            <thead>
              <tr className="border-b text-slate-500">
                <th className="py-2 text-start font-medium">العرض</th>
                <th className="py-2 text-start font-medium">القيمة</th>
                <th className="py-2 text-start font-medium">الفترة</th>
                <th className="py-2 text-start font-medium">الأولوية</th>
                <th className="py-2 text-start font-medium">الحالة</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {promotions.data.map((p) => {
                const live = p.isActive && new Date(p.startDate).getTime() <= now && new Date(p.endDate).getTime() >= now;
                return (
                  <tr key={p.id} className="border-b border-slate-100 last:border-0">
                    <td className="py-3 font-medium">{p.name}{p.stackableWithManual && <span className="text-xs text-slate-400"> (قابل للتراكم)</span>}</td>
                    <td className="py-3">{p.type === 'percent' ? `${p.value}%` : formatMoney(p.value)}</td>
                    <td className="py-3">{new Date(p.startDate).toLocaleDateString('ar')} ← {new Date(p.endDate).toLocaleDateString('ar')}</td>
                    <td className="py-3">{p.priority}</td>
                    <td className="py-3">{live ? <span className="text-emerald-600">فعّال الآن</span> : p.isActive ? 'خارج الفترة' : 'معطّل'}</td>
                    <td className="py-3 text-end">
                      {canManage && (
                        <div className="flex justify-end gap-2">
                          <GhostButton onClick={() => toggle.mutate(p)}>{p.isActive ? 'تعطيل' : 'تفعيل'}</GhostButton>
                          <GhostButton onClick={() => setEditing(p)}>تعديل</GhostButton>
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </Card>
      {editing && (
        <Modal title={editing === 'new' ? 'عرض جديد' : 'تعديل عرض'} onClose={() => setEditing(null)}>
          <PromotionForm
            initial={editing === 'new' ? undefined : editing}
            onDone={async () => { setEditing(null); await queryClient.invalidateQueries({ queryKey: ['promotions'] }); }}
          />
        </Modal>
      )}
    </div>
  );
}

function PromotionForm({ initial, onDone }: { initial?: Promotion; onDone: () => void }) {
  const today = new Date().toISOString().slice(0, 10);
  const [name, setName] = useState(initial?.name ?? '');
  const [type, setType] = useState<'percent' | 'fixed'>(initial?.type ?? 'percent');
  const [value, setValue] = useState(initial ? String(initial.type === 'fixed' ? initial.value / 100 : initial.value) : '');
  const [scope, setScope] = useState<'all' | 'product' | 'category'>(initial?.scope ?? 'all');
  const [targetId, setTargetId] = useState(initial?.targetId ?? '');
  const [minQuantity, setMinQuantity] = useState(initial?.minQuantity ?? 0);
  const [minSubtotal, setMinSubtotal] = useState(initial ? String(initial.minSubtotal / 100) : '0');
  const [startDate, setStartDate] = useState(initial ? initial.startDate.slice(0, 10) : today);
  const [endDate, setEndDate] = useState(initial ? initial.endDate.slice(0, 10) : today);
  const [priority, setPriority] = useState(initial?.priority ?? 0);
  const [stackable, setStackable] = useState(initial?.stackableWithManual ?? false);
  const [error, setError] = useState('');

  const products = useQuery({ queryKey: ['products-picker'], queryFn: () => apiGet<{ id: string; name: string }[]>('/api/v1/products?limit=100'), enabled: scope === 'product' });
  const categories = useQuery({ queryKey: ['categories'], queryFn: () => apiGet<{ id: string; name: string }[]>('/api/v1/categories'), enabled: scope === 'category' });

  const save = useMutation({
    mutationFn: () => {
      const payload = {
        name, type,
        value: type === 'percent' ? Number(value) : toMinor(Number(value)),
        scope,
        targetId: scope === 'all' ? null : targetId,
        minQuantity,
        minSubtotal: toMinor(Number(minSubtotal || 0)),
        startDate: new Date(`${startDate}T00:00:00`).toISOString(),
        endDate: new Date(`${endDate}T23:59:59`).toISOString(),
        priority,
        stackableWithManual: stackable,
      };
      return initial ? apiPut(`/api/v1/promotions/${initial.id}`, payload) : apiPost('/api/v1/promotions', payload);
    },
    onSuccess: onDone,
    onError: (e) => setError(e instanceof Error ? e.message : 'حدث خطأ'),
  });

  return (
    <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
      <Field label="اسم العرض"><input className={inputClass} value={name} onChange={(e) => setName(e.target.value)} required /></Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="النوع">
          <select className={inputClass} value={type} onChange={(e) => setType(e.target.value as typeof type)}>
            <option value="percent">نسبة مئوية %</option>
            <option value="fixed">مبلغ ثابت ₪</option>
          </select>
        </Field>
        <Field label={type === 'percent' ? 'النسبة %' : 'المبلغ ₪'}>
          <input className={inputClass} type="number" step="0.01" min="0" value={value} onChange={(e) => setValue(e.target.value)} required />
        </Field>
        <Field label="النطاق">
          <select className={inputClass} value={scope} onChange={(e) => setScope(e.target.value as typeof scope)}>
            <option value="all">كل المنتجات</option>
            <option value="product">منتج محدد</option>
            <option value="category">تصنيف محدد</option>
          </select>
        </Field>
        {scope === 'product' && (
          <Field label="المنتج">
            <select className={inputClass} value={targetId} onChange={(e) => setTargetId(e.target.value)} required>
              <option value="">اختر…</option>
              {products.data?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </Field>
        )}
        {scope === 'category' && (
          <Field label="التصنيف">
            <select className={inputClass} value={targetId} onChange={(e) => setTargetId(e.target.value)} required>
              <option value="">اختر…</option>
              {categories.data?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </Field>
        )}
        <Field label="من تاريخ"><input className={inputClass} type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} required /></Field>
        <Field label="إلى تاريخ"><input className={inputClass} type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} required /></Field>
        <Field label="حد أدنى للكمية"><input className={inputClass} type="number" min="0" value={minQuantity} onChange={(e) => setMinQuantity(Number(e.target.value))} /></Field>
        <Field label="حد أدنى لقيمة السلة (₪)"><input className={inputClass} type="number" step="0.01" min="0" value={minSubtotal} onChange={(e) => setMinSubtotal(e.target.value)} /></Field>
        <Field label="الأولوية (الأعلى يفوز عند التساوي)"><input className={inputClass} type="number" value={priority} onChange={(e) => setPriority(Number(e.target.value))} /></Field>
      </div>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={stackable} onChange={(e) => setStackable(e.target.checked)} />
        يتراكم مع خصم الكاشير اليدوي (افتراضيًا: يُطبق الأكبر فقط)
      </label>
      {error && <ErrorNote message={error} />}
      <PrimaryButton type="submit" disabled={save.isPending}>حفظ العرض</PrimaryButton>
    </form>
  );
}
