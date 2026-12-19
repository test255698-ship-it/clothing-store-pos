import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Card, ErrorNote, Field, GhostButton, Modal, PageTitle, PrimaryButton, inputClass } from '../../components/ui';
import { apiGet, apiPost, apiPut, can } from '../../lib/api';
import { useAuth } from '../auth/auth';

interface Branch {
  id: string;
  name: string;
  code: string;
  address: string;
  phone: string;
  isMain: boolean;
  isActive: boolean;
}

export default function BranchesPage() {
  const { me } = useAuth();
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState<Branch | 'new' | null>(null);
  const [error, setError] = useState('');
  const branches = useQuery({ queryKey: ['branches'], queryFn: () => apiGet<Branch[]>('/api/v1/branches') });
  const canManage = can(me?.user, 'branches.manage');

  const save = useMutation({
    mutationFn: (values: Record<string, unknown>) =>
      editing === 'new'
        ? apiPost('/api/v1/branches', values)
        : apiPut(`/api/v1/branches/${(editing as Branch).id}`, values),
    onSuccess: async () => {
      setEditing(null);
      await queryClient.invalidateQueries({ queryKey: ['branches'] });
      await queryClient.invalidateQueries({ queryKey: ['me'] });
    },
    onError: (err) => setError(err instanceof Error ? err.message : 'حدث خطأ'),
  });

  return (
    <div>
      <PageTitle
        title="الفروع"
        action={canManage ? <PrimaryButton onClick={() => setEditing('new')}>فرع جديد</PrimaryButton> : undefined}
      />
      <Card>
        {branches.isPending && <p className="text-slate-500">جارٍ التحميل…</p>}
        {branches.isError && <ErrorNote message="تعذّر تحميل الفروع" />}
        {branches.data && (
          <table className="w-full text-start text-sm">
            <thead>
              <tr className="border-b text-slate-500">
                <th className="py-2 text-start font-medium">الاسم</th>
                <th className="py-2 text-start font-medium">الرمز</th>
                <th className="py-2 text-start font-medium">الهاتف</th>
                <th className="py-2 text-start font-medium">الحالة</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {branches.data.map((b) => (
                <tr key={b.id} className="border-b border-slate-100 last:border-0">
                  <td className="py-3 font-medium">
                    {b.name} {b.isMain && <span className="text-xs text-blue-600">(الرئيسي)</span>}
                  </td>
                  <td dir="ltr" className="py-3 text-start">{b.code}</td>
                  <td className="py-3">{b.phone || '—'}</td>
                  <td className="py-3">{b.isActive ? 'مفعّل' : 'معطّل'}</td>
                  <td className="py-3 text-end">
                    {canManage && <GhostButton onClick={() => setEditing(b)}>تعديل</GhostButton>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>

      {editing && (
        <Modal title={editing === 'new' ? 'فرع جديد' : 'تعديل فرع'} onClose={() => setEditing(null)}>
          <BranchForm
            initial={editing === 'new' ? undefined : editing}
            error={error}
            saving={save.isPending}
            onSave={(v) => save.mutate(v)}
          />
        </Modal>
      )}
    </div>
  );
}

function BranchForm({
  initial,
  error,
  saving,
  onSave,
}: {
  initial?: Branch;
  error: string;
  saving: boolean;
  onSave: (v: Record<string, unknown>) => void;
}) {
  const [name, setName] = useState(initial?.name ?? '');
  const [code, setCode] = useState(initial?.code ?? '');
  const [phone, setPhone] = useState(initial?.phone ?? '');
  const [address, setAddress] = useState(initial?.address ?? '');
  const [isMain, setIsMain] = useState(initial?.isMain ?? false);
  const [isActive, setIsActive] = useState(initial?.isActive ?? true);
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        onSave({ name, code, phone, address, isMain, ...(initial ? { isActive } : {}) });
      }}
    >
      <Field label="اسم الفرع"><input className={inputClass} value={name} onChange={(e) => setName(e.target.value)} required /></Field>
      <Field label="رمز الفرع (يظهر في أرقام الفواتير)"><input className={inputClass} value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} required dir="ltr" placeholder="B2" /></Field>
      <Field label="الهاتف"><input className={inputClass} value={phone} onChange={(e) => setPhone(e.target.value)} /></Field>
      <Field label="العنوان"><input className={inputClass} value={address} onChange={(e) => setAddress(e.target.value)} /></Field>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={isMain} onChange={(e) => setIsMain(e.target.checked)} /> الفرع الرئيسي</label>
      {initial && (
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={isActive} onChange={(e) => setIsActive(e.target.checked)} /> مفعّل</label>
      )}
      {error && <ErrorNote message={error} />}
      <PrimaryButton type="submit" disabled={saving}>{saving ? 'جارٍ الحفظ…' : 'حفظ'}</PrimaryButton>
    </form>
  );
}
