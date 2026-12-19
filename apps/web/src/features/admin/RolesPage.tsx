import { PERMISSIONS, PERMISSION_LABELS, type Permission } from '@pos/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Card, ErrorNote, Field, GhostButton, Modal, PageTitle, PrimaryButton, inputClass } from '../../components/ui';
import { apiDelete, apiGet, apiPost, apiPut, can } from '../../lib/api';
import { useAuth } from '../auth/auth';

interface Role {
  id: string;
  name: string;
  description: string;
  permissions: Permission[];
  isSystem: boolean;
}

export default function RolesPage() {
  const { me } = useAuth();
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState<Role | 'new' | null>(null);
  const [error, setError] = useState('');
  const roles = useQuery({ queryKey: ['roles'], queryFn: () => apiGet<Role[]>('/api/v1/roles') });
  const canManage = can(me?.user, 'roles.manage');

  const invalidate = async () => {
    await queryClient.invalidateQueries({ queryKey: ['roles'] });
    await queryClient.invalidateQueries({ queryKey: ['me'] });
  };
  const save = useMutation({
    mutationFn: (values: Record<string, unknown>) =>
      editing === 'new' ? apiPost('/api/v1/roles', values) : apiPut(`/api/v1/roles/${(editing as Role).id}`, values),
    onSuccess: async () => { setEditing(null); await invalidate(); },
    onError: (err) => setError(err instanceof Error ? err.message : 'حدث خطأ'),
  });
  const remove = useMutation({
    mutationFn: (id: string) => apiDelete(`/api/v1/roles/${id}`),
    onSuccess: invalidate,
    onError: (err) => setError(err instanceof Error ? err.message : 'حدث خطأ'),
  });

  return (
    <div>
      <PageTitle title="الأدوار والصلاحيات" action={canManage ? <PrimaryButton onClick={() => setEditing('new')}>دور جديد</PrimaryButton> : undefined} />
      {error && <div className="mb-4"><ErrorNote message={error} /></div>}
      <div className="grid gap-4 md:grid-cols-2">
        {roles.data?.map((role) => (
          <Card key={role.id}>
            <div className="flex items-start justify-between">
              <div>
                <h2 className="font-bold">{role.name} {role.isSystem && <span className="text-xs text-slate-400">(نظام)</span>}</h2>
                <p className="text-sm text-slate-500">{role.description}</p>
                <p className="mt-2 text-sm text-slate-600">{role.permissions.length} صلاحية</p>
              </div>
              {canManage && (
                <div className="flex gap-2">
                  <GhostButton onClick={() => setEditing(role)}>تعديل</GhostButton>
                  {!role.isSystem && <GhostButton onClick={() => remove.mutate(role.id)}>حذف</GhostButton>}
                </div>
              )}
            </div>
          </Card>
        ))}
      </div>
      {editing && (
        <Modal title={editing === 'new' ? 'دور جديد' : `تعديل: ${(editing as Role).name}`} onClose={() => setEditing(null)}>
          <RoleForm initial={editing === 'new' ? undefined : editing} error={error} saving={save.isPending} onSave={(v) => save.mutate(v)} />
        </Modal>
      )}
    </div>
  );
}

function RoleForm({ initial, error, saving, onSave }: { initial?: Role; error: string; saving: boolean; onSave: (v: Record<string, unknown>) => void }) {
  const [name, setName] = useState(initial?.name ?? '');
  const [description, setDescription] = useState(initial?.description ?? '');
  const [permissions, setPermissions] = useState<Permission[]>(initial?.permissions ?? []);
  const toggle = (p: Permission) =>
    setPermissions((prev) => (prev.includes(p) ? prev.filter((x) => x !== p) : [...prev, p]));
  return (
    <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); onSave({ name, description, permissions }); }}>
      <Field label="اسم الدور"><input className={inputClass} value={name} onChange={(e) => setName(e.target.value)} required /></Field>
      <Field label="الوصف"><input className={inputClass} value={description} onChange={(e) => setDescription(e.target.value)} /></Field>
      <div>
        <p className="mb-2 text-sm font-medium">الصلاحيات</p>
        <div className="grid max-h-72 gap-1 overflow-y-auto rounded-lg ring-1 ring-slate-200 p-3 sm:grid-cols-2">
          {PERMISSIONS.map((p) => (
            <label key={p} className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={permissions.includes(p)} onChange={() => toggle(p)} />
              {PERMISSION_LABELS[p]}
            </label>
          ))}
        </div>
      </div>
      {error && <ErrorNote message={error} />}
      <PrimaryButton type="submit" disabled={saving}>{saving ? 'جارٍ الحفظ…' : 'حفظ'}</PrimaryButton>
    </form>
  );
}
