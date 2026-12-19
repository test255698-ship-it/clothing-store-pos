import { formatMoney, toMinor } from '@pos/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Card, ErrorNote, Field, GhostButton, Modal, PageTitle, PrimaryButton, inputClass } from '../../components/ui';
import { apiGet, apiPost, apiPut, can } from '../../lib/api';
import { useAuth } from '../auth/auth';

interface Supplier {
  id: string;
  name: string;
  phone: string;
  address: string;
  notes: string;
  balance: number;
  isActive: boolean;
}
interface StatementEntry {
  date: string;
  type: string;
  reference: string;
  debit: number;
  credit: number;
  note: string;
  balanceAfter: number;
}

export default function SuppliersPage() {
  const { me } = useAuth();
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState<Supplier | 'new' | null>(null);
  const [statementOf, setStatementOf] = useState<Supplier | null>(null);
  const [paying, setPaying] = useState<Supplier | null>(null);
  const [error, setError] = useState('');
  const suppliers = useQuery({ queryKey: ['suppliers'], queryFn: () => apiGet<Supplier[]>('/api/v1/suppliers') });
  const canManage = can(me?.user, 'suppliers.manage');
  const totalOwed = (suppliers.data ?? []).reduce((s, x) => s + x.balance, 0);

  const save = useMutation({
    mutationFn: (values: Record<string, unknown>) =>
      editing === 'new' ? apiPost('/api/v1/suppliers', values) : apiPut(`/api/v1/suppliers/${(editing as Supplier).id}`, values),
    onSuccess: async () => { setEditing(null); await queryClient.invalidateQueries({ queryKey: ['suppliers'] }); },
    onError: (e) => setError(e instanceof Error ? e.message : 'حدث خطأ'),
  });

  return (
    <div>
      <PageTitle title="الموردون" action={canManage ? <PrimaryButton onClick={() => setEditing('new')}>مورد جديد</PrimaryButton> : undefined} />
      <p className="mb-4 text-sm text-slate-600">إجمالي المستحق للموردين: <span className="font-bold">{formatMoney(totalOwed)}</span></p>
      <Card>
        {suppliers.data && suppliers.data.length === 0 && <p className="text-slate-500">لا موردين بعد.</p>}
        {suppliers.data && suppliers.data.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full text-start text-sm">
              <thead>
                <tr className="border-b text-slate-500">
                  <th className="py-2 text-start font-medium">المورد</th>
                  <th className="py-2 text-start font-medium">الهاتف</th>
                  <th className="py-2 text-start font-medium">المستحق له</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {suppliers.data.map((s) => (
                  <tr key={s.id} className="border-b border-slate-100 last:border-0">
                    <td className="py-3 font-medium">{s.name}{!s.isActive && <span className="text-xs text-red-500"> (معطّل)</span>}</td>
                    <td className="py-3">{s.phone || '—'}</td>
                    <td className={`py-3 font-semibold ${s.balance > 0 ? 'text-amber-700' : ''}`}>{formatMoney(s.balance)}</td>
                    <td className="py-3 text-end">
                      <div className="flex justify-end gap-2">
                        <GhostButton onClick={() => setStatementOf(s)}>كشف حساب</GhostButton>
                        {canManage && s.balance > 0 && <GhostButton onClick={() => setPaying(s)}>تسديد</GhostButton>}
                        {canManage && <GhostButton onClick={() => setEditing(s)}>تعديل</GhostButton>}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {editing && (
        <Modal title={editing === 'new' ? 'مورد جديد' : 'تعديل مورد'} onClose={() => setEditing(null)}>
          <SupplierForm initial={editing === 'new' ? undefined : editing} error={error} saving={save.isPending} onSave={(v) => save.mutate(v)} />
        </Modal>
      )}
      {statementOf && <StatementModal supplier={statementOf} onClose={() => setStatementOf(null)} />}
      {paying && (
        <PayModal
          supplier={paying}
          onClose={() => setPaying(null)}
          onDone={async () => { setPaying(null); await queryClient.invalidateQueries({ queryKey: ['suppliers'] }); }}
        />
      )}
    </div>
  );
}

function SupplierForm({ initial, error, saving, onSave }: { initial?: Supplier; error: string; saving: boolean; onSave: (v: Record<string, unknown>) => void }) {
  const [name, setName] = useState(initial?.name ?? '');
  const [phone, setPhone] = useState(initial?.phone ?? '');
  const [address, setAddress] = useState(initial?.address ?? '');
  const [notes, setNotes] = useState(initial?.notes ?? '');
  const [isActive, setIsActive] = useState(initial?.isActive ?? true);
  return (
    <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); onSave({ name, phone, address, notes, ...(initial ? { isActive } : {}) }); }}>
      <Field label="اسم المورد"><input className={inputClass} value={name} onChange={(e) => setName(e.target.value)} required /></Field>
      <Field label="الهاتف"><input className={inputClass} value={phone} onChange={(e) => setPhone(e.target.value)} /></Field>
      <Field label="العنوان"><input className={inputClass} value={address} onChange={(e) => setAddress(e.target.value)} /></Field>
      <Field label="ملاحظات"><input className={inputClass} value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
      {initial && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={isActive} onChange={(e) => setIsActive(e.target.checked)} /> مفعّل</label>}
      {error && <ErrorNote message={error} />}
      <PrimaryButton type="submit" disabled={saving}>حفظ</PrimaryButton>
    </form>
  );
}

function StatementModal({ supplier, onClose }: { supplier: Supplier; onClose: () => void }) {
  const statement = useQuery({
    queryKey: ['supplier-statement', supplier.id],
    queryFn: () => apiGet<{ entries: StatementEntry[]; closingBalance: number }>(`/api/v1/suppliers/${supplier.id}/statement`),
  });
  return (
    <Modal title={`كشف حساب: ${supplier.name}`} onClose={onClose}>
      {statement.isPending && <p className="text-slate-500">جارٍ التحميل…</p>}
      {statement.data && (
        <div>
          <div className="max-h-96 overflow-y-auto">
            <table className="w-full text-start text-sm">
              <thead>
                <tr className="border-b text-slate-500">
                  <th className="py-2 text-start font-medium">التاريخ</th>
                  <th className="py-2 text-start font-medium">البيان</th>
                  <th className="py-2 text-start font-medium">عليه</th>
                  <th className="py-2 text-start font-medium">له</th>
                  <th className="py-2 text-start font-medium">الرصيد</th>
                </tr>
              </thead>
              <tbody>
                {statement.data.entries.map((e, i) => (
                  <tr key={i} className="border-b border-slate-100 last:border-0">
                    <td className="py-2">{new Date(e.date).toLocaleDateString('ar')}</td>
                    <td className="py-2">{e.note} {e.reference && <span dir="ltr" className="text-xs text-slate-400">{e.reference}</span>}</td>
                    <td className="py-2">{e.debit ? formatMoney(e.debit) : '—'}</td>
                    <td className="py-2">{e.credit ? formatMoney(e.credit) : '—'}</td>
                    <td className="py-2 font-semibold">{formatMoney(e.balanceAfter)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-4 font-bold">الرصيد الختامي المستحق: {formatMoney(statement.data.closingBalance)}</p>
          <div className="mt-4 print:hidden">
            <GhostButton onClick={() => window.print()}>طباعة كشف الحساب</GhostButton>
          </div>
        </div>
      )}
    </Modal>
  );
}

function PayModal({ supplier, onClose, onDone }: { supplier: Supplier; onClose: () => void; onDone: () => void }) {
  const { me } = useAuth();
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState<'cash' | 'bank' | 'card'>('cash');
  const [branchId, setBranchId] = useState(me?.branches[0]?.id ?? '');
  const [error, setError] = useState('');
  const pay = useMutation({
    mutationFn: () => apiPost(`/api/v1/suppliers/${supplier.id}/payments`, { branchId, amount: toMinor(Number(amount)), method }),
    onSuccess: onDone,
    onError: (e) => setError(e instanceof Error ? e.message : 'حدث خطأ'),
  });
  return (
    <Modal title={`تسديد للمورد: ${supplier.name}`} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); pay.mutate(); }}>
        <p className="text-sm text-slate-600">المستحق الحالي: {formatMoney(supplier.balance)}</p>
        <Field label="المبلغ (₪)"><input className={inputClass} type="number" step="0.01" min="0" value={amount} onChange={(e) => setAmount(e.target.value)} required /></Field>
        <Field label="طريقة الدفع">
          <select className={inputClass} value={method} onChange={(e) => setMethod(e.target.value as typeof method)}>
            <option value="cash">نقدي</option>
            <option value="bank">تحويل بنكي</option>
            <option value="card">بطاقة</option>
          </select>
        </Field>
        <Field label="الفرع">
          <select className={inputClass} value={branchId} onChange={(e) => setBranchId(e.target.value)}>
            {me?.branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
        </Field>
        {error && <ErrorNote message={error} />}
        <PrimaryButton type="submit" disabled={pay.isPending}>تسجيل التسديد</PrimaryButton>
      </form>
    </Modal>
  );
}
