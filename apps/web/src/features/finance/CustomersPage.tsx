import { formatMoney, toMinor } from '@pos/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { Card, ErrorNote, Field, GhostButton, Modal, PageTitle, PrimaryButton, inputClass } from '../../components/ui';
import { apiGet, apiPost, apiPut, can } from '../../lib/api';
import { useAuth } from '../auth/auth';

interface Customer {
  id: string; name: string; phone: string; address: string;
  balance: number; creditLimit: number; isActive: boolean;
}
interface StatementEntry {
  date: string; type: string; reference: string;
  debit: number; credit: number; note: string; balanceAfter: number;
}

export default function CustomersPage() {
  const { me } = useAuth();
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState<Customer | 'new' | null>(null);
  const [statementOf, setStatementOf] = useState<Customer | null>(null);
  const [paying, setPaying] = useState<Customer | null>(null);
  const customers = useQuery({ queryKey: ['customers'], queryFn: () => apiGet<Customer[]>('/api/v1/customers') });
  const canManage = can(me?.user, 'customers.manage');
  const totalOwed = (customers.data ?? []).reduce((s, c) => s + c.balance, 0);

  return (
    <div>
      <PageTitle title="العملاء والذمم" action={canManage ? <PrimaryButton onClick={() => setEditing('new')}>عميل جديد</PrimaryButton> : undefined} />
      <p className="mb-4 text-sm text-slate-600">إجمالي المستحق على العملاء: <span className="font-bold">{formatMoney(totalOwed)}</span></p>
      <Card>
        {customers.data?.length === 0 && <p className="text-slate-500">لا عملاء بعد.</p>}
        {customers.data && customers.data.length > 0 && (
          <table className="w-full text-start text-sm">
            <thead>
              <tr className="border-b text-slate-500">
                <th className="py-2 text-start font-medium">العميل</th>
                <th className="py-2 text-start font-medium">الهاتف</th>
                <th className="py-2 text-start font-medium">المستحق عليه</th>
                <th className="py-2 text-start font-medium">حد الائتمان</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {customers.data.map((c) => (
                <tr key={c.id} className="border-b border-slate-100 last:border-0">
                  <td className="py-3 font-medium">{c.name}{!c.isActive && <span className="text-xs text-red-500"> (معطّل)</span>}</td>
                  <td className="py-3">{c.phone || '—'}</td>
                  <td className={`py-3 font-semibold ${c.balance > 0 ? 'text-amber-700' : ''}`}>{formatMoney(c.balance)}</td>
                  <td className="py-3">{c.creditLimit > 0 ? formatMoney(c.creditLimit) : 'بدون حد'}</td>
                  <td className="py-3 text-end">
                    <div className="flex justify-end gap-2">
                      <GhostButton onClick={() => setStatementOf(c)}>كشف حساب</GhostButton>
                      {canManage && c.balance > 0 && <GhostButton onClick={() => setPaying(c)}>تسديد</GhostButton>}
                      {canManage && <GhostButton onClick={() => setEditing(c)}>تعديل</GhostButton>}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
      {editing && (
        <Modal title={editing === 'new' ? 'عميل جديد' : 'تعديل عميل'} onClose={() => setEditing(null)}>
          <CustomerForm
            initial={editing === 'new' ? undefined : editing}
            onDone={async () => { setEditing(null); await queryClient.invalidateQueries({ queryKey: ['customers'] }); }}
          />
        </Modal>
      )}
      {statementOf && <StatementModal customer={statementOf} onClose={() => setStatementOf(null)} />}
      {paying && (
        <PayModal
          customer={paying}
          onClose={() => setPaying(null)}
          onDone={async () => { setPaying(null); await queryClient.invalidateQueries({ queryKey: ['customers'] }); }}
        />
      )}
    </div>
  );
}

function CustomerForm({ initial, onDone }: { initial?: Customer; onDone: () => void }) {
  const [name, setName] = useState(initial?.name ?? '');
  const [phone, setPhone] = useState(initial?.phone ?? '');
  const [address, setAddress] = useState(initial?.address ?? '');
  const [creditLimit, setCreditLimit] = useState(initial ? String(initial.creditLimit / 100) : '0');
  const [error, setError] = useState('');
  const save = useMutation({
    mutationFn: () => {
      const payload = { name, phone, address, creditLimit: toMinor(Number(creditLimit || 0)) };
      return initial ? apiPut(`/api/v1/customers/${initial.id}`, payload) : apiPost('/api/v1/customers', payload);
    },
    onSuccess: onDone,
    onError: (e) => setError(e instanceof Error ? e.message : 'حدث خطأ'),
  });
  return (
    <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
      <Field label="الاسم"><input className={inputClass} value={name} onChange={(e) => setName(e.target.value)} required /></Field>
      <Field label="الهاتف"><input className={inputClass} value={phone} onChange={(e) => setPhone(e.target.value)} /></Field>
      <Field label="العنوان"><input className={inputClass} value={address} onChange={(e) => setAddress(e.target.value)} /></Field>
      <Field label="حد الائتمان (₪) — صفر يعني بدون حد">
        <input className={inputClass} type="number" step="0.01" min="0" value={creditLimit} onChange={(e) => setCreditLimit(e.target.value)} />
      </Field>
      {error && <ErrorNote message={error} />}
      <PrimaryButton type="submit" disabled={save.isPending}>حفظ</PrimaryButton>
    </form>
  );
}

function StatementModal({ customer, onClose }: { customer: Customer; onClose: () => void }) {
  const statement = useQuery({
    queryKey: ['customer-statement', customer.id],
    queryFn: () => apiGet<{ entries: StatementEntry[]; closingBalance: number }>(`/api/v1/customers/${customer.id}/statement`),
  });
  return (
    <Modal title={`كشف حساب: ${customer.name}`} onClose={onClose}>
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
          <p className="mt-4 font-bold">الرصيد الختامي: {formatMoney(statement.data.closingBalance)}</p>
          <div className="mt-3 print:hidden"><GhostButton onClick={() => window.print()}>طباعة</GhostButton></div>
        </div>
      )}
    </Modal>
  );
}

function PayModal({ customer, onClose, onDone }: { customer: Customer; onClose: () => void; onDone: () => void }) {
  const { me } = useAuth();
  const idempotencyKey = useRef(crypto.randomUUID());
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState<'cash' | 'bank' | 'card'>('cash');
  const [branchId, setBranchId] = useState(me?.branches[0]?.id ?? '');
  const [error, setError] = useState('');
  const pay = useMutation({
    mutationFn: () =>
      apiPost(`/api/v1/customers/${customer.id}/payments`, {
        branchId, amount: toMinor(Number(amount)), method, idempotencyKey: idempotencyKey.current,
      }),
    onSuccess: onDone,
    onError: (e) => setError(e instanceof Error ? e.message : 'حدث خطأ'),
  });
  return (
    <Modal title={`تسديد من العميل: ${customer.name}`} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); pay.mutate(); }}>
        <p className="text-sm text-slate-600">المستحق الحالي: {formatMoney(customer.balance)} — التسديد يخفّض الدين ولا يُعد إيرادًا جديدًا.</p>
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
