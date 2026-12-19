import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Card, ErrorNote, Field, GhostButton, Modal, PageTitle, PrimaryButton, inputClass } from '../../components/ui';
import { apiGet, apiPost, apiPut, can, type MeBranch } from '../../lib/api';
import { useAuth } from '../auth/auth';

interface UserRow {
  id: string;
  name: string;
  username: string;
  roleId: string;
  roleName: string | null;
  branchIds: string[];
  isSuperAdmin: boolean;
  maxDiscountPercent: number;
  isActive: boolean;
}
interface RoleOption { id: string; name: string }

export default function UsersPage() {
  const { me } = useAuth();
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState<UserRow | 'new' | null>(null);
  const [error, setError] = useState('');
  const users = useQuery({ queryKey: ['users'], queryFn: () => apiGet<UserRow[]>('/api/v1/users?limit=100') });
  const roles = useQuery({ queryKey: ['roles'], queryFn: () => apiGet<RoleOption[]>('/api/v1/roles'), enabled: can(me?.user, 'roles.view') });
  const branches = useQuery({ queryKey: ['branches'], queryFn: () => apiGet<MeBranch[]>('/api/v1/branches') });
  const canManage = can(me?.user, 'users.manage');
  const branchName = new Map((branches.data ?? []).map((b) => [b.id, b.name]));

  const save = useMutation({
    mutationFn: (values: Record<string, unknown>) =>
      editing === 'new' ? apiPost('/api/v1/users', values) : apiPut(`/api/v1/users/${(editing as UserRow).id}`, values),
    onSuccess: async () => { setEditing(null); await queryClient.invalidateQueries({ queryKey: ['users'] }); },
    onError: (err) => setError(err instanceof Error ? err.message : 'حدث خطأ'),
  });

  return (
    <div>
      <PageTitle title="المستخدمون" action={canManage ? <PrimaryButton onClick={() => setEditing('new')}>مستخدم جديد</PrimaryButton> : undefined} />
      <Card>
        {users.isPending && <p className="text-slate-500">جارٍ التحميل…</p>}
        {users.data && (
          <div className="overflow-x-auto">
            <table className="w-full text-start text-sm">
              <thead>
                <tr className="border-b text-slate-500">
                  <th className="py-2 text-start font-medium">الاسم</th>
                  <th className="py-2 text-start font-medium">الدور</th>
                  <th className="py-2 text-start font-medium">الفروع</th>
                  <th className="py-2 text-start font-medium">حد الخصم</th>
                  <th className="py-2 text-start font-medium">الحالة</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {users.data.map((u) => (
                  <tr key={u.id} className="border-b border-slate-100 last:border-0">
                    <td className="py-3">
                      <span className="font-medium">{u.name}</span>
                      {u.isSuperAdmin && <span className="text-xs text-blue-600"> (مدير رئيسي)</span>}
                      <span className="block text-xs text-slate-400" dir="ltr">{u.username}</span>
                    </td>
                    <td className="py-3">{u.roleName ?? '—'}</td>
                    <td className="py-3">{u.isSuperAdmin ? 'كل الفروع' : u.branchIds.map((id) => branchName.get(id) ?? '؟').join('، ') || '—'}</td>
                    <td className="py-3">{u.maxDiscountPercent}%</td>
                    <td className="py-3">{u.isActive ? 'مفعّل' : 'معطّل'}</td>
                    <td className="py-3 text-end">{canManage && <GhostButton onClick={() => setEditing(u)}>تعديل</GhostButton>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      {editing && (
        <Modal title={editing === 'new' ? 'مستخدم جديد' : `تعديل: ${(editing as UserRow).name}`} onClose={() => setEditing(null)}>
          <UserForm
            initial={editing === 'new' ? undefined : editing}
            roles={roles.data ?? []}
            branches={branches.data ?? []}
            isSuperAdminActor={!!me?.user.isSuperAdmin}
            error={error}
            saving={save.isPending}
            onSave={(v) => save.mutate(v)}
          />
        </Modal>
      )}
    </div>
  );
}

function UserForm({ initial, roles, branches, isSuperAdminActor, error, saving, onSave }: {
  initial?: UserRow;
  roles: RoleOption[];
  branches: MeBranch[];
  isSuperAdminActor: boolean;
  error: string;
  saving: boolean;
  onSave: (v: Record<string, unknown>) => void;
}) {
  const [name, setName] = useState(initial?.name ?? '');
  const [username, setUsername] = useState(initial?.username ?? '');
  const [password, setPassword] = useState('');
  const [roleId, setRoleId] = useState(initial?.roleId ?? roles[0]?.id ?? '');
  const [branchIds, setBranchIds] = useState<string[]>(initial?.branchIds ?? []);
  const [isSuperAdmin, setIsSuperAdmin] = useState(initial?.isSuperAdmin ?? false);
  const [maxDiscount, setMaxDiscount] = useState(initial?.maxDiscountPercent ?? 0);
  const [isActive, setIsActive] = useState(initial?.isActive ?? true);
  const toggleBranch = (id: string) =>
    setBranchIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        const base = { name, roleId, branchIds, isSuperAdmin, maxDiscountPercent: Number(maxDiscount) };
        onSave(initial ? { ...base, isActive, ...(password ? { password } : {}) } : { ...base, username, password });
      }}
    >
      <Field label="الاسم"><input className={inputClass} value={name} onChange={(e) => setName(e.target.value)} required /></Field>
      {!initial && (
        <Field label="اسم المستخدم"><input className={inputClass} value={username} onChange={(e) => setUsername(e.target.value)} required dir="ltr" /></Field>
      )}
      <Field label={initial ? 'كلمة مرور جديدة (اتركها فارغة للإبقاء)' : 'كلمة المرور'}>
        <input className={inputClass} type="password" value={password} onChange={(e) => setPassword(e.target.value)} required={!initial} minLength={8} dir="ltr" />
      </Field>
      <Field label="الدور">
        <select className={inputClass} value={roleId} onChange={(e) => setRoleId(e.target.value)} required>
          {roles.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
        </select>
      </Field>
      <div>
        <p className="mb-2 text-sm font-medium">الفروع المسموحة</p>
        <div className="flex flex-wrap gap-3">
          {branches.map((b) => (
            <label key={b.id} className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={branchIds.includes(b.id)} onChange={() => toggleBranch(b.id)} />
              {b.name}
            </label>
          ))}
        </div>
      </div>
      <Field label="حد الخصم المسموح (%)">
        <input className={inputClass} type="number" min={0} max={100} value={maxDiscount} onChange={(e) => setMaxDiscount(Number(e.target.value))} />
      </Field>
      {isSuperAdminActor && (
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={isSuperAdmin} onChange={(e) => setIsSuperAdmin(e.target.checked)} />
          مدير رئيسي (كل الفروع)
        </label>
      )}
      {initial && (
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={isActive} onChange={(e) => setIsActive(e.target.checked)} /> مفعّل
        </label>
      )}
      {error && <ErrorNote message={error} />}
      <PrimaryButton type="submit" disabled={saving}>{saving ? 'جارٍ الحفظ…' : 'حفظ'}</PrimaryButton>
    </form>
  );
}
