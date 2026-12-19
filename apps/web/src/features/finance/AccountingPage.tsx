import { formatMoney, toMinor } from '@pos/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { Card, ErrorNote, Field, GhostButton, Modal, PageTitle, PrimaryButton, inputClass } from '../../components/ui';
import { apiDelete, apiGet, apiPost, can } from '../../lib/api';
import { useAuth } from '../auth/auth';

interface Account { id: string; code: string; name: string; type: string; parentCode: string | null; isSystem: boolean; isActive: boolean; balance: number }
interface Journal {
  id: string; number: string; date: string; sourceType: string; description: string;
  status: string; totalDebit: number;
  lines: { accountCode: string; debit: number; credit: number }[];
}
interface CashAccount { id: string; name: string; type: string; accountCode: string; balance: number }

const TYPE_LABELS: Record<string, string> = {
  asset: 'أصول', liability: 'التزامات', equity: 'حقوق ملكية', revenue: 'إيرادات', expense: 'مصروفات',
};
const SOURCE_LABELS: Record<string, string> = {
  Sale: 'بيع', SaleCOGS: 'تكلفة بيع', Purchase: 'شراء', Payment: 'دفعة', Return: 'مرتجع',
  ReturnCOGS: 'عكس تكلفة مرتجع', ShippingOrder: 'شحن', ShippingCOGS: 'تكلفة شحن',
  ShippingCollection: 'تحصيل شحن', Expense: 'مصروف', Capital: 'رأس مال',
  CapitalWithdrawal: 'سحب مالك', Manual: 'يدوي', Reversal: 'عكس قيد',
  Transfer: 'تحويل', Receipt: 'قبض', PaymentVoucher: 'صرف', PurchaseCancel: 'إلغاء شراء',
};

export default function AccountingPage() {
  const { selectedBranchId } = useAuth();
  const [tab, setTab] = useState<'accounts' | 'journal' | 'cash' | 'expenses' | 'reports'>('accounts');
  const branchQuery = selectedBranchId !== 'all' ? `?branchId=${selectedBranchId}` : '';
  return (
    <div>
      <PageTitle title="المحاسبة والإدارة المالية" />
      <div className="mb-4 flex flex-wrap gap-2">
        {([
          ['accounts', 'دليل الحسابات'],
          ['journal', 'القيود اليومية'],
          ['cash', 'الصناديق والبنوك ورأس المال'],
          ['expenses', 'المصروفات'],
          ['reports', 'التقارير المالية'],
        ] as const).map(([id, label]) => (
          <button
            key={id}
            onClick={() => setTab(id)}
            className={`rounded-lg px-4 py-2 text-sm font-medium ${tab === id ? 'bg-blue-600 text-white' : 'bg-white ring-1 ring-slate-300'}`}
          >
            {label}
          </button>
        ))}
      </div>
      {tab === 'accounts' && <AccountsTab branchQuery={branchQuery} />}
      {tab === 'journal' && <JournalTab branchQuery={branchQuery} />}
      {tab === 'cash' && <CashTab />}
      {tab === 'expenses' && <ExpensesTab branchQuery={branchQuery} />}
      {tab === 'reports' && <ReportsTab branchQuery={branchQuery} />}
    </div>
  );
}

function AccountsTab({ branchQuery }: { branchQuery: string }) {
  const { me } = useAuth();
  const queryClient = useQueryClient();
  const [showNew, setShowNew] = useState(false);
  const [error, setError] = useState('');
  const accounts = useQuery({
    queryKey: ['accounts', branchQuery],
    queryFn: () => apiGet<Account[]>(`/api/v1/accounting/accounts${branchQuery}`),
  });
  const remove = useMutation({
    mutationFn: (id: string) => apiDelete(`/api/v1/accounting/accounts/${id}`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['accounts'] }),
    onError: (e) => setError(e instanceof Error ? e.message : 'حدث خطأ'),
  });
  return (
    <div>
      {can(me?.user, 'accounting.manage') && (
        <div className="mb-3"><PrimaryButton onClick={() => setShowNew(true)}>حساب جديد</PrimaryButton></div>
      )}
      {error && <div className="mb-3"><ErrorNote message={error} /></div>}
      <Card>
        <table className="w-full text-start text-sm">
          <thead>
            <tr className="border-b text-slate-500">
              <th className="py-2 text-start font-medium">الرمز</th>
              <th className="py-2 text-start font-medium">الحساب</th>
              <th className="py-2 text-start font-medium">النوع</th>
              <th className="py-2 text-start font-medium">الأب</th>
              <th className="py-2 text-start font-medium">الرصيد</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {accounts.data?.map((a) => (
              <tr key={a.id} className="border-b border-slate-100 last:border-0">
                <td className="py-2" dir="ltr">{a.code}</td>
                <td className="py-2 font-medium">{a.name}{!a.isActive && ' (معطّل)'}</td>
                <td className="py-2">{TYPE_LABELS[a.type]}</td>
                <td className="py-2" dir="ltr">{a.parentCode ?? '—'}</td>
                <td className="py-2 font-semibold">{formatMoney(a.balance)}</td>
                <td className="py-2 text-end">
                  {!a.isSystem && can(me?.user, 'accounting.manage') && (
                    <GhostButton onClick={() => remove.mutate(a.id)}>حذف</GhostButton>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
      {showNew && (
        <Modal title="حساب جديد" onClose={() => setShowNew(false)}>
          <AccountForm accounts={accounts.data ?? []} onDone={async () => { setShowNew(false); await queryClient.invalidateQueries({ queryKey: ['accounts'] }); }} />
        </Modal>
      )}
    </div>
  );
}

function AccountForm({ accounts, onDone }: { accounts: Account[]; onDone: () => void }) {
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [type, setType] = useState('expense');
  const [parentCode, setParentCode] = useState('');
  const [error, setError] = useState('');
  const save = useMutation({
    mutationFn: () => apiPost('/api/v1/accounting/accounts', { code, name, type, parentCode: parentCode || null }),
    onSuccess: onDone,
    onError: (e) => setError(e instanceof Error ? e.message : 'حدث خطأ'),
  });
  return (
    <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
      <div className="grid grid-cols-2 gap-3">
        <Field label="الرمز"><input className={inputClass} value={code} onChange={(e) => setCode(e.target.value)} required dir="ltr" placeholder="5110" /></Field>
        <Field label="الاسم"><input className={inputClass} value={name} onChange={(e) => setName(e.target.value)} required /></Field>
        <Field label="النوع">
          <select className={inputClass} value={type} onChange={(e) => setType(e.target.value)}>
            {Object.entries(TYPE_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </Field>
        <Field label="الحساب الأب">
          <select className={inputClass} value={parentCode} onChange={(e) => setParentCode(e.target.value)}>
            <option value="">بدون</option>
            {accounts.map((a) => <option key={a.code} value={a.code}>{a.code} — {a.name}</option>)}
          </select>
        </Field>
      </div>
      {error && <ErrorNote message={error} />}
      <PrimaryButton type="submit" disabled={save.isPending}>إنشاء الحساب</PrimaryButton>
    </form>
  );
}

function JournalTab({ branchQuery }: { branchQuery: string }) {
  const { me, selectedBranchId } = useAuth();
  const queryClient = useQueryClient();
  const [showNew, setShowNew] = useState(false);
  const [error, setError] = useState('');
  const journal = useQuery({
    queryKey: ['journal', branchQuery],
    queryFn: () => apiGet<Journal[]>(`/api/v1/accounting/journal${branchQuery}`),
  });
  const reverse = useMutation({
    mutationFn: (id: string) => {
      const reason = window.prompt('سبب عكس القيد:');
      if (!reason) throw new Error('سبب العكس مطلوب');
      return apiPost(`/api/v1/accounting/journal/${id}/reverse`, { reason });
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['journal'] }),
    onError: (e) => setError(e instanceof Error ? e.message : 'حدث خطأ'),
  });
  return (
    <div>
      {can(me?.user, 'accounting.manage') && (
        <div className="mb-3"><PrimaryButton onClick={() => setShowNew(true)}>قيد يدوي جديد</PrimaryButton></div>
      )}
      {error && <div className="mb-3"><ErrorNote message={error} /></div>}
      <Card>
        <div className="max-h-[70vh] overflow-y-auto">
          <table className="w-full text-start text-sm">
            <thead>
              <tr className="border-b text-slate-500">
                <th className="py-2 text-start font-medium">القيد</th>
                <th className="py-2 text-start font-medium">المصدر</th>
                <th className="py-2 text-start font-medium">البيان</th>
                <th className="py-2 text-start font-medium">المبلغ</th>
                <th className="py-2 text-start font-medium">الحالة</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {journal.data?.map((j) => (
                <tr key={j.id} className="border-b border-slate-100 last:border-0">
                  <td className="py-2" dir="ltr">{j.number}</td>
                  <td className="py-2">{SOURCE_LABELS[j.sourceType] ?? j.sourceType}</td>
                  <td className="py-2">{j.description}</td>
                  <td className="py-2 font-semibold">{formatMoney(j.totalDebit)}</td>
                  <td className="py-2">{j.status === 'reversed' ? 'معكوس' : 'مرحّل'}</td>
                  <td className="py-2 text-end">
                    {j.status !== 'reversed' && can(me?.user, 'accounting.manage') && (
                      <GhostButton onClick={() => reverse.mutate(j.id)}>عكس</GhostButton>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
      {showNew && (
        <Modal title="قيد يدوي" onClose={() => setShowNew(false)}>
          <ManualJournalForm
            branchId={selectedBranchId !== 'all' ? selectedBranchId : null}
            onDone={async () => { setShowNew(false); await queryClient.invalidateQueries({ queryKey: ['journal'] }); }}
          />
        </Modal>
      )}
    </div>
  );
}

function ManualJournalForm({ branchId, onDone }: { branchId: string | null; onDone: () => void }) {
  const idempotencyKey = useRef(crypto.randomUUID());
  const [description, setDescription] = useState('');
  const [lines, setLines] = useState([
    { accountCode: '', debit: '', credit: '' },
    { accountCode: '', debit: '', credit: '' },
  ]);
  const [error, setError] = useState('');
  const accounts = useQuery({ queryKey: ['accounts', ''], queryFn: () => apiGet<Account[]>('/api/v1/accounting/accounts') });
  const totalDebit = lines.reduce((s, l) => s + toMinor(Number(l.debit || 0)), 0);
  const totalCredit = lines.reduce((s, l) => s + toMinor(Number(l.credit || 0)), 0);
  const save = useMutation({
    mutationFn: () =>
      apiPost('/api/v1/accounting/journal', {
        branchId,
        description,
        lines: lines.map((l) => ({
          accountCode: l.accountCode,
          debit: toMinor(Number(l.debit || 0)),
          credit: toMinor(Number(l.credit || 0)),
        })),
        idempotencyKey: idempotencyKey.current,
      }),
    onSuccess: onDone,
    onError: (e) => setError(e instanceof Error ? e.message : 'حدث خطأ'),
  });
  return (
    <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
      <Field label="بيان القيد"><input className={inputClass} value={description} onChange={(e) => setDescription(e.target.value)} required /></Field>
      {lines.map((line, idx) => (
        <div key={idx} className="grid grid-cols-3 gap-2">
          <select
            className={inputClass}
            value={line.accountCode}
            onChange={(e) => setLines(lines.map((l, i) => (i === idx ? { ...l, accountCode: e.target.value } : l)))}
            required
          >
            <option value="">الحساب…</option>
            {accounts.data?.map((a) => <option key={a.code} value={a.code}>{a.code} — {a.name}</option>)}
          </select>
          <input className={inputClass} type="number" step="0.01" min="0" placeholder="مدين ₪" value={line.debit}
            onChange={(e) => setLines(lines.map((l, i) => (i === idx ? { ...l, debit: e.target.value } : l)))} />
          <input className={inputClass} type="number" step="0.01" min="0" placeholder="دائن ₪" value={line.credit}
            onChange={(e) => setLines(lines.map((l, i) => (i === idx ? { ...l, credit: e.target.value } : l)))} />
        </div>
      ))}
      <GhostButton type="button" onClick={() => setLines([...lines, { accountCode: '', debit: '', credit: '' }])}>+ سطر</GhostButton>
      <p className={`text-sm font-semibold ${totalDebit === totalCredit && totalDebit > 0 ? 'text-emerald-700' : 'text-red-600'}`}>
        مدين {formatMoney(totalDebit)} · دائن {formatMoney(totalCredit)} {totalDebit === totalCredit ? '(متوازن)' : '(غير متوازن)'}
      </p>
      {error && <ErrorNote message={error} />}
      <PrimaryButton type="submit" disabled={save.isPending || totalDebit !== totalCredit || totalDebit === 0}>ترحيل القيد</PrimaryButton>
    </form>
  );
}

function CashTab() {
  const { me } = useAuth();
  const queryClient = useQueryClient();
  const [error, setError] = useState('');
  const [done, setDone] = useState('');
  const cashAccounts = useQuery({
    queryKey: ['cash-accounts'],
    queryFn: () => apiGet<CashAccount[]>('/api/v1/accounting/cash-accounts'),
  });
  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: ['cash-accounts'] });
    await queryClient.invalidateQueries({ queryKey: ['accounts'] });
  };
  return (
    <div className="space-y-5">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {cashAccounts.data?.map((a) => (
          <Card key={a.id}>
            <p className="text-sm text-slate-500">{a.type === 'cash' ? 'صندوق' : 'بنك'} · <span dir="ltr">{a.accountCode}</span></p>
            <p className="font-bold">{a.name}</p>
            <p className="text-xl font-bold text-blue-700">{formatMoney(a.balance)}</p>
          </Card>
        ))}
      </div>
      {error && <ErrorNote message={error} />}
      {done && <p className="rounded-lg bg-emerald-50 px-4 py-3 text-emerald-800">{done}</p>}
      {can(me?.user, 'accounting.manage') && (
        <div className="grid gap-5 lg:grid-cols-3">
          <NewCashAccountForm onDone={refresh} onError={setError} />
          <CashMovementForm accounts={cashAccounts.data ?? []} onDone={async (msg) => { setDone(msg); await refresh(); }} onError={setError} />
          <CapitalForm accounts={cashAccounts.data ?? []} onDone={async (msg) => { setDone(msg); await refresh(); }} onError={setError} />
        </div>
      )}
    </div>
  );
}

function NewCashAccountForm({ onDone, onError }: { onDone: () => void; onError: (e: string) => void }) {
  const [name, setName] = useState('');
  const [type, setType] = useState<'cash' | 'bank'>('bank');
  const save = useMutation({
    mutationFn: () => apiPost('/api/v1/accounting/cash-accounts', { name, type }),
    onSuccess: () => { setName(''); onDone(); },
    onError: (e) => onError(e instanceof Error ? e.message : 'حدث خطأ'),
  });
  return (
    <Card>
      <h3 className="mb-3 font-bold">صندوق / حساب بنكي جديد</h3>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        <Field label="الاسم"><input className={inputClass} value={name} onChange={(e) => setName(e.target.value)} required placeholder="بنك فلسطين — حساب جارٍ" /></Field>
        <Field label="النوع">
          <select className={inputClass} value={type} onChange={(e) => setType(e.target.value as typeof type)}>
            <option value="bank">بنك</option>
            <option value="cash">صندوق</option>
          </select>
        </Field>
        <PrimaryButton type="submit" disabled={save.isPending}>إنشاء</PrimaryButton>
      </form>
    </Card>
  );
}

function CashMovementForm({ accounts, onDone, onError }: { accounts: CashAccount[]; onDone: (msg: string) => void; onError: (e: string) => void }) {
  const idempotencyKey = useRef(crypto.randomUUID());
  const [kind, setKind] = useState<'transfer' | 'receipt' | 'payment'>('transfer');
  const [from, setFrom] = useState('1000');
  const [to, setTo] = useState('1010');
  const [counter, setCounter] = useState('5100');
  const [amount, setAmount] = useState('');
  const allAccounts = useQuery({ queryKey: ['accounts', ''], queryFn: () => apiGet<Account[]>('/api/v1/accounting/accounts') });
  const save = useMutation({
    mutationFn: () =>
      apiPost('/api/v1/accounting/cash-movements', {
        kind,
        fromAccountCode: kind !== 'receipt' ? from : undefined,
        toAccountCode: kind !== 'payment' ? to : undefined,
        counterAccountCode: kind !== 'transfer' ? counter : undefined,
        amount: toMinor(Number(amount)),
        idempotencyKey: idempotencyKey.current,
      }),
    onSuccess: () => { idempotencyKey.current = crypto.randomUUID(); setAmount(''); onDone('تم تسجيل الحركة وقيدها المحاسبي'); },
    onError: (e) => onError(e instanceof Error ? e.message : 'حدث خطأ'),
  });
  const cashOptions = accounts.map((a) => (
    <option key={a.accountCode} value={a.accountCode}>{a.name} ({formatMoney(a.balance)})</option>
  ));
  return (
    <Card>
      <h3 className="mb-3 font-bold">قبض / صرف / تحويل</h3>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        <Field label="النوع">
          <select className={inputClass} value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>
            <option value="transfer">تحويل بين صندوق وبنك</option>
            <option value="receipt">سند قبض</option>
            <option value="payment">سند صرف</option>
          </select>
        </Field>
        {kind !== 'receipt' && (
          <Field label="من"><select className={inputClass} value={from} onChange={(e) => setFrom(e.target.value)}>{cashOptions}</select></Field>
        )}
        {kind !== 'payment' && (
          <Field label="إلى"><select className={inputClass} value={to} onChange={(e) => setTo(e.target.value)}>{cashOptions}</select></Field>
        )}
        {kind !== 'transfer' && (
          <Field label="الحساب المقابل">
            <select className={inputClass} value={counter} onChange={(e) => setCounter(e.target.value)}>
              {allAccounts.data?.map((a) => <option key={a.code} value={a.code}>{a.code} — {a.name}</option>)}
            </select>
          </Field>
        )}
        <Field label="المبلغ (₪)"><input className={inputClass} type="number" step="0.01" min="0" value={amount} onChange={(e) => setAmount(e.target.value)} required /></Field>
        <PrimaryButton type="submit" disabled={save.isPending}>تسجيل</PrimaryButton>
      </form>
    </Card>
  );
}

function CapitalForm({ accounts, onDone, onError }: { accounts: CashAccount[]; onDone: (msg: string) => void; onError: (e: string) => void }) {
  const idempotencyKey = useRef(crypto.randomUUID());
  const [kind, setKind] = useState<'opening' | 'addition' | 'withdrawal'>('addition');
  const [accountCode, setAccountCode] = useState('1000');
  const [amount, setAmount] = useState('');
  const save = useMutation({
    mutationFn: () =>
      apiPost('/api/v1/accounting/capital', {
        kind, accountCode, amount: toMinor(Number(amount)), idempotencyKey: idempotencyKey.current,
      }),
    onSuccess: () => { idempotencyKey.current = crypto.randomUUID(); setAmount(''); onDone('تم تسجيل حركة رأس المال دون مساس بالإيرادات أو المصروفات'); },
    onError: (e) => onError(e instanceof Error ? e.message : 'حدث خطأ'),
  });
  return (
    <Card>
      <h3 className="mb-3 font-bold">رأس المال وحقوق الملكية</h3>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        <Field label="النوع">
          <select className={inputClass} value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>
            <option value="opening">رأس مال افتتاحي</option>
            <option value="addition">إضافة رأس مال</option>
            <option value="withdrawal">سحب مالك</option>
          </select>
        </Field>
        <Field label="الحساب">
          <select className={inputClass} value={accountCode} onChange={(e) => setAccountCode(e.target.value)}>
            {accounts.map((a) => <option key={a.accountCode} value={a.accountCode}>{a.name}</option>)}
          </select>
        </Field>
        <Field label="المبلغ (₪)"><input className={inputClass} type="number" step="0.01" min="0" value={amount} onChange={(e) => setAmount(e.target.value)} required /></Field>
        <PrimaryButton type="submit" disabled={save.isPending}>تسجيل</PrimaryButton>
      </form>
    </Card>
  );
}

function ExpensesTab({ branchQuery }: { branchQuery: string }) {
  const { me } = useAuth();
  const queryClient = useQueryClient();
  const [showNew, setShowNew] = useState(false);
  const [error, setError] = useState('');
  const expenses = useQuery({
    queryKey: ['expenses', branchQuery],
    queryFn: () => apiGet<{ id: string; number: string; categoryName: string; amount: number; date: string; note: string; status: string }[]>(
      `/api/v1/accounting/expenses${branchQuery}`,
    ),
  });
  const approve = useMutation({
    mutationFn: (id: string) => apiPost(`/api/v1/accounting/expenses/${id}/approve`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['expenses'] }),
    onError: (e) => setError(e instanceof Error ? e.message : 'حدث خطأ'),
  });
  return (
    <div>
      <div className="mb-3 flex gap-2">
        <PrimaryButton onClick={() => setShowNew(true)}>مصروف جديد</PrimaryButton>
        <NewCategoryButton />
      </div>
      {error && <div className="mb-3"><ErrorNote message={error} /></div>}
      <Card>
        {expenses.data?.length === 0 && <p className="text-slate-500">لا مصروفات بعد.</p>}
        {expenses.data && expenses.data.length > 0 && (
          <table className="w-full text-start text-sm">
            <thead>
              <tr className="border-b text-slate-500">
                <th className="py-2 text-start font-medium">الرقم</th>
                <th className="py-2 text-start font-medium">التصنيف</th>
                <th className="py-2 text-start font-medium">المبلغ</th>
                <th className="py-2 text-start font-medium">التاريخ</th>
                <th className="py-2 text-start font-medium">الحالة</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {expenses.data.map((e) => (
                <tr key={e.id} className="border-b border-slate-100 last:border-0">
                  <td className="py-2" dir="ltr">{e.number}</td>
                  <td className="py-2">{e.categoryName} {e.note && <span className="text-slate-400">— {e.note}</span>}</td>
                  <td className="py-2 font-semibold">{formatMoney(e.amount)}</td>
                  <td className="py-2">{new Date(e.date).toLocaleDateString('ar')}</td>
                  <td className="py-2">{e.status === 'approved' ? 'معتمد ومرحّل' : 'قيد الاعتماد'}</td>
                  <td className="py-2 text-end">
                    {e.status === 'pending' && can(me?.user, 'expenses.manage') && (
                      <GhostButton onClick={() => approve.mutate(e.id)}>اعتماد وترحيل</GhostButton>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
      {showNew && (
        <Modal title="مصروف جديد" onClose={() => setShowNew(false)}>
          <ExpenseForm onDone={async () => { setShowNew(false); await queryClient.invalidateQueries({ queryKey: ['expenses'] }); }} />
        </Modal>
      )}
    </div>
  );
}

function NewCategoryButton() {
  const queryClient = useQueryClient();
  const [name, setName] = useState('');
  const save = useMutation({
    mutationFn: () => apiPost('/api/v1/accounting/expense-categories', { name }),
    onSuccess: async () => { setName(''); await queryClient.invalidateQueries({ queryKey: ['expense-categories'] }); },
  });
  return (
    <span className="flex gap-2">
      <input className={`${inputClass} w-44`} placeholder="تصنيف مصروف جديد…" value={name} onChange={(e) => setName(e.target.value)} />
      <GhostButton onClick={() => name.trim() && save.mutate()}>إضافة تصنيف</GhostButton>
    </span>
  );
}

function ExpenseForm({ onDone }: { onDone: () => void }) {
  const { me, selectedBranchId } = useAuth();
  const idempotencyKey = useRef(crypto.randomUUID());
  const [categoryId, setCategoryId] = useState('');
  const [amount, setAmount] = useState('');
  const [branchId, setBranchId] = useState(selectedBranchId !== 'all' ? selectedBranchId : (me?.branches[0]?.id ?? ''));
  const [paidFrom, setPaidFrom] = useState('1000');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const categories = useQuery({
    queryKey: ['expense-categories'],
    queryFn: () => apiGet<{ id: string; name: string }[]>('/api/v1/accounting/expense-categories'),
  });
  const cashAccounts = useQuery({
    queryKey: ['cash-accounts'],
    queryFn: () => apiGet<CashAccount[]>('/api/v1/accounting/cash-accounts'),
  });
  const save = useMutation({
    mutationFn: () =>
      apiPost('/api/v1/accounting/expenses', {
        categoryId, amount: toMinor(Number(amount)), branchId,
        paidFromAccountCode: paidFrom, note, idempotencyKey: idempotencyKey.current,
      }),
    onSuccess: onDone,
    onError: (e) => setError(e instanceof Error ? e.message : 'حدث خطأ'),
  });
  return (
    <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
      <div className="grid grid-cols-2 gap-3">
        <Field label="التصنيف">
          <select className={inputClass} value={categoryId} onChange={(e) => setCategoryId(e.target.value)} required>
            <option value="">اختر…</option>
            {categories.data?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </Field>
        <Field label="المبلغ (₪)"><input className={inputClass} type="number" step="0.01" min="0" value={amount} onChange={(e) => setAmount(e.target.value)} required /></Field>
        <Field label="الفرع">
          <select className={inputClass} value={branchId} onChange={(e) => setBranchId(e.target.value)} required>
            {me?.branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
        </Field>
        <Field label="يُدفع من">
          <select className={inputClass} value={paidFrom} onChange={(e) => setPaidFrom(e.target.value)}>
            {cashAccounts.data?.map((a) => <option key={a.accountCode} value={a.accountCode}>{a.name} ({formatMoney(a.balance)})</option>)}
          </select>
        </Field>
      </div>
      <Field label="ملاحظات"><input className={inputClass} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
      {error && <ErrorNote message={error} />}
      <PrimaryButton type="submit" disabled={save.isPending}>تسجيل المصروف</PrimaryButton>
    </form>
  );
}

function ReportsTab({ branchQuery }: { branchQuery: string }) {
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [ledgerCode, setLedgerCode] = useState('1000');
  const range = `${branchQuery}${from ? `${branchQuery ? '&' : '?'}from=${from}` : ''}${to ? `${branchQuery || from ? '&' : '?'}to=${to}T23:59:59` : ''}`;

  const trial = useQuery({
    queryKey: ['trial', range],
    queryFn: () => apiGet<{ basis: string; rows: { code: string; name: string; totalDebit: number; totalCredit: number; balance: number }[]; totalDebit: number; totalCredit: number }>(
      `/api/v1/accounting/reports/trial-balance${range}`,
    ),
  });
  const income = useQuery({
    queryKey: ['income', range],
    queryFn: () => apiGet<{ totalRevenue: number; cogs: number; grossProfit: number; totalExpenses: number; netProfit: number }>(
      `/api/v1/accounting/reports/income-statement${range}`,
    ),
  });
  const sheet = useQuery({
    queryKey: ['sheet', range],
    queryFn: () => apiGet<{ totalAssets: number; totalLiabilities: number; totalEquity: number; balanced: boolean }>(
      `/api/v1/accounting/reports/balance-sheet${range}`,
    ),
  });
  const cashflow = useQuery({
    queryKey: ['cashflow', range],
    queryFn: () => apiGet<{ operating: { net: number }; financing: { net: number }; netChange: number }>(
      `/api/v1/accounting/reports/cash-flow${range}`,
    ),
  });
  const ledger = useQuery({
    queryKey: ['ledger', ledgerCode, range],
    queryFn: () => apiGet<{ rows: { date: string; journalNumber: string; description: string; debit: number; credit: number; balanceAfter: number }[]; closingBalance: number }>(
      `/api/v1/accounting/reports/ledger/${ledgerCode}${range}`,
    ),
  });
  const reconciliation = useQuery({
    queryKey: ['reconciliation'],
    queryFn: () => apiGet<{
      receivables: { difference: number }; payables: { difference: number };
      inventory: { difference: number; note: string };
    }>('/api/v1/accounting/reconciliation'),
  });

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end gap-3">
        <Field label="من"><input className={inputClass} type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
        <Field label="إلى"><input className={inputClass} type="date" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
        <GhostButton onClick={() => window.print()}>طباعة التقارير</GhostButton>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Card><p className="text-sm text-slate-500">إيرادات الفترة</p><p className="text-xl font-bold">{formatMoney(income.data?.totalRevenue ?? 0)}</p></Card>
        <Card><p className="text-sm text-slate-500">الربح الإجمالي</p><p className="text-xl font-bold">{formatMoney(income.data?.grossProfit ?? 0)}</p></Card>
        <Card><p className="text-sm text-slate-500">صافي الربح / الخسارة</p><p className={`text-xl font-bold ${(income.data?.netProfit ?? 0) >= 0 ? 'text-emerald-700' : 'text-red-600'}`}>{formatMoney(income.data?.netProfit ?? 0)}</p></Card>
        <Card><p className="text-sm text-slate-500">صافي التدفق النقدي</p><p className="text-xl font-bold">{formatMoney(cashflow.data?.netChange ?? 0)}</p></Card>
      </div>

      <Card>
        <h3 className="mb-2 font-bold">الميزانية العمومية</h3>
        <p className="text-sm">
          الأصول {formatMoney(sheet.data?.totalAssets ?? 0)} · الالتزامات {formatMoney(sheet.data?.totalLiabilities ?? 0)} ·
          حقوق الملكية (مع ربح الفترة) {formatMoney(sheet.data?.totalEquity ?? 0)} ·
          {sheet.data?.balanced ? <span className="font-bold text-emerald-700"> متوازنة ✓</span> : <span className="font-bold text-red-600"> غير متوازنة</span>}
        </p>
        <p className="mt-2 text-sm">
          مطابقة الذمم: عملاء فرق {formatMoney(reconciliation.data?.receivables.difference ?? 0)} ·
          موردون فرق {formatMoney(reconciliation.data?.payables.difference ?? 0)} ·
          مخزون فرق {formatMoney(reconciliation.data?.inventory.difference ?? 0)}
        </p>
      </Card>

      <Card>
        <h3 className="mb-1 font-bold">ميزان المراجعة</h3>
        <p className="mb-3 text-xs text-slate-500">{trial.data?.basis}</p>
        <table className="w-full text-start text-sm">
          <thead>
            <tr className="border-b text-slate-500">
              <th className="py-2 text-start font-medium">الحساب</th>
              <th className="py-2 text-start font-medium">مدين</th>
              <th className="py-2 text-start font-medium">دائن</th>
              <th className="py-2 text-start font-medium">الرصيد</th>
            </tr>
          </thead>
          <tbody>
            {trial.data?.rows.map((r) => (
              <tr key={r.code} className="border-b border-slate-100 last:border-0">
                <td className="py-2"><span dir="ltr">{r.code}</span> — {r.name}</td>
                <td className="py-2">{formatMoney(r.totalDebit)}</td>
                <td className="py-2">{formatMoney(r.totalCredit)}</td>
                <td className="py-2 font-semibold">{formatMoney(r.balance)}</td>
              </tr>
            ))}
            <tr className="font-bold">
              <td className="py-2">الإجمالي</td>
              <td className="py-2">{formatMoney(trial.data?.totalDebit ?? 0)}</td>
              <td className="py-2">{formatMoney(trial.data?.totalCredit ?? 0)}</td>
              <td />
            </tr>
          </tbody>
        </table>
      </Card>

      <Card>
        <div className="mb-3 flex items-end gap-3">
          <h3 className="font-bold">دفتر الأستاذ العام</h3>
          <Field label="رمز الحساب">
            <input className={`${inputClass} w-28`} value={ledgerCode} onChange={(e) => setLedgerCode(e.target.value)} dir="ltr" />
          </Field>
        </div>
        <div className="max-h-96 overflow-y-auto">
          <table className="w-full text-start text-sm">
            <tbody>
              {ledger.data?.rows.map((r, i) => (
                <tr key={i} className="border-b border-slate-100 last:border-0">
                  <td className="py-2">{new Date(r.date).toLocaleDateString('ar')}</td>
                  <td className="py-2" dir="ltr">{r.journalNumber}</td>
                  <td className="py-2">{r.description}</td>
                  <td className="py-2">{r.debit ? formatMoney(r.debit) : '—'}</td>
                  <td className="py-2">{r.credit ? formatMoney(r.credit) : '—'}</td>
                  <td className="py-2 font-semibold">{formatMoney(r.balanceAfter)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
