import { formatMoney } from '@pos/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Card, ErrorNote, Field, GhostButton, PageTitle, PrimaryButton, inputClass } from '../../components/ui';
import { apiGet, apiPost, apiPut } from '../../lib/api';
import { useAuth } from '../auth/auth';

interface Settings {
  storeName: string; logoUrl: string; phone: string; address: string;
  currency: string; currencySymbol: string; taxEnabled: boolean; taxPercent: number;
  invoiceFooter: string; receiptWidthMm: number; labelSize: string;
  lowStockAlertsEnabled: boolean; backupIntervalHours: number;
}
interface BackupRow {
  id: string; fileName: string; sizeBytes: number; collections: number;
  documents: number; status: string; createdAt: string;
}
interface Integrity {
  journalsChecked: number; unbalancedJournals: string[];
  receivablesDifference: number; payablesDifference: number;
  inventoryDifference: number; inventoryDifferenceNote: string;
  cashBalance: number; bankBalance: number;
  duplicateSaleNumbers: string[]; duplicatePurchaseNumbers: string[];
  orphanSaleItems: number; negativeStockRows: number; healthy: boolean;
}

export default function SettingsPage() {
  const { me } = useAuth();
  const queryClient = useQueryClient();
  const [form, setForm] = useState<Settings | null>(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => apiGet<Settings>('/api/v1/system/settings') });
  const backups = useQuery({ queryKey: ['backups'], queryFn: () => apiGet<BackupRow[]>('/api/v1/system/backups') });
  const integrity = useQuery({ queryKey: ['integrity'], queryFn: () => apiGet<Integrity>('/api/v1/system/integrity') });

  useEffect(() => {
    if (settings.data && !form) setForm(settings.data);
  }, [settings.data, form]);

  const save = useMutation({
    mutationFn: () => apiPut<Settings>('/api/v1/system/settings', form),
    onSuccess: async () => {
      setMessage('تم حفظ الإعدادات — سيظهر اسم المتجر وشعاره في الفواتير والتقارير');
      await queryClient.invalidateQueries({ queryKey: ['settings'] });
      await queryClient.invalidateQueries({ queryKey: ['store-public'] });
    },
    onError: (e) => setError(e instanceof Error ? e.message : 'حدث خطأ'),
  });
  const backup = useMutation({
    mutationFn: () => apiPost<{ fileName: string; documents: number }>('/api/v1/system/backups'),
    onSuccess: async (data) => {
      setMessage(`تم إنشاء النسخة الاحتياطية ${data.fileName} (${data.documents} مستند)`);
      await queryClient.invalidateQueries({ queryKey: ['backups'] });
    },
    onError: (e) => setError(e instanceof Error ? e.message : 'حدث خطأ'),
  });
  const restoreTest = useMutation({
    mutationFn: (id: string) => {
      const target = window.prompt('اسم قاعدة الاختبار المنفصلة (لن تُمس قاعدة التشغيل):', 'clothing_pos_restore_test');
      if (!target) throw new Error('أُلغيت الاستعادة');
      return apiPost<{ documents: number }>(`/api/v1/system/backups/${id}/restore-test`, { targetDatabase: target });
    },
    onSuccess: (data) => setMessage(`تمت الاستعادة في قاعدة الاختبار بنجاح (${data.documents} مستند) دون مساس بقاعدة التشغيل`),
    onError: (e) => setError(e instanceof Error ? e.message : 'حدث خطأ'),
  });

  if (!form) return <p className="text-slate-500">جارٍ التحميل…</p>;
  const set = (patch: Partial<Settings>) => setForm({ ...form, ...patch });

  return (
    <div>
      <PageTitle title="إعدادات النظام" />
      {message && <p className="mb-4 rounded-lg bg-emerald-50 px-4 py-3 text-emerald-800">{message}</p>}
      {error && <div className="mb-4"><ErrorNote message={error} /></div>}

      <Card>
        <h2 className="mb-4 font-bold">بيانات المتجر</h2>
        <div className="grid gap-3 md:grid-cols-2">
          <Field label="اسم المتجر (يظهر في الفواتير)"><input className={inputClass} value={form.storeName} onChange={(e) => set({ storeName: e.target.value })} /></Field>
          <Field label="رابط الشعار"><input className={inputClass} value={form.logoUrl} onChange={(e) => set({ logoUrl: e.target.value })} placeholder="/uploads/products/… أو رابط" /></Field>
          <Field label="الهاتف"><input className={inputClass} value={form.phone} onChange={(e) => set({ phone: e.target.value })} /></Field>
          <Field label="العنوان"><input className={inputClass} value={form.address} onChange={(e) => set({ address: e.target.value })} /></Field>
          <Field label="العملة"><input className={inputClass} value={form.currency} onChange={(e) => set({ currency: e.target.value })} dir="ltr" /></Field>
          <Field label="رمز العملة"><input className={inputClass} value={form.currencySymbol} onChange={(e) => set({ currencySymbol: e.target.value })} /></Field>
          <Field label="تذييل الفاتورة"><input className={inputClass} value={form.invoiceFooter} onChange={(e) => set({ invoiceFooter: e.target.value })} /></Field>
          <Field label="عرض الفاتورة الحرارية">
            <select className={inputClass} value={form.receiptWidthMm} onChange={(e) => set({ receiptWidthMm: Number(e.target.value) })}>
              <option value={80}>80mm</option>
              <option value={58}>58mm</option>
            </select>
          </Field>
          <Field label="مقاس ملصق الباركود">
            <select className={inputClass} value={form.labelSize} onChange={(e) => set({ labelSize: e.target.value })}>
              <option value="50x30">50×30</option>
              <option value="40x30">40×30</option>
              <option value="58x40">58×40</option>
            </select>
          </Field>
          <Field label="جدولة النسخ الاحتياطي (ساعات، 0 = يدوي فقط)">
            <input className={inputClass} type="number" min="0" value={form.backupIntervalHours} onChange={(e) => set({ backupIntervalHours: Number(e.target.value) })} />
          </Field>
        </div>
        <div className="mt-4 flex flex-wrap gap-6">
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={form.taxEnabled} onChange={(e) => set({ taxEnabled: e.target.checked })} />
            تفعيل الضريبة (معطلة افتراضيًا كما اعتمدت)
          </label>
          {form.taxEnabled && (
            <Field label="نسبة الضريبة %">
              <input className={`${inputClass} w-28`} type="number" min="0" max="100" value={form.taxPercent} onChange={(e) => set({ taxPercent: Number(e.target.value) })} />
            </Field>
          )}
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={form.lowStockAlertsEnabled} onChange={(e) => set({ lowStockAlertsEnabled: e.target.checked })} />
            تنبيهات المخزون المنخفض
          </label>
        </div>
        <p className="mt-3 text-xs text-slate-500">
          ترقيم الفواتير تسلسلي ذري لكل فرع (INV-B1-السنة-رقم) ولا يُعدّل يدويًا لحماية التسلسل.
          إدارة الفروع من صفحة الفروع، والصلاحيات من صفحة الأدوار.
        </p>
        <div className="mt-4">
          <PrimaryButton onClick={() => save.mutate()} disabled={save.isPending}>حفظ الإعدادات</PrimaryButton>
        </div>
      </Card>

      <Card>
        <div className="mb-3 flex items-center justify-between">
          <h2 className="font-bold">النسخ الاحتياطي والاستعادة</h2>
          <PrimaryButton onClick={() => backup.mutate()} disabled={backup.isPending}>إنشاء نسخة احتياطية الآن</PrimaryButton>
        </div>
        <p className="mb-3 text-xs text-slate-500">
          ملفات النسخ محفوظة خارج جذر الويب بصلاحيات مقيدة ولا تُتاح إلا للمدير عبر هذه الصفحة.
          الاستعادة من هنا تتم في قاعدة منفصلة للاختبار فقط؛ استعادة الإنتاج خطوة يدوية موثقة في README.
        </p>
        {backups.data?.length === 0 && <p className="text-sm text-slate-500">لا نسخ بعد.</p>}
        {backups.data && backups.data.length > 0 && (
          <table className="w-full text-start text-sm">
            <thead>
              <tr className="border-b text-slate-500">
                <th className="py-2 text-start font-medium">الملف</th>
                <th className="py-2 text-start font-medium">الحجم</th>
                <th className="py-2 text-start font-medium">المستندات</th>
                <th className="py-2 text-start font-medium">التاريخ</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {backups.data.map((b) => (
                <tr key={b.id} className="border-b border-slate-100 last:border-0">
                  <td className="py-2" dir="ltr">{b.fileName}</td>
                  <td className="py-2">{Math.max(1, Math.round(b.sizeBytes / 1024))} KB</td>
                  <td className="py-2">{b.documents}</td>
                  <td className="py-2">{new Date(b.createdAt).toLocaleString('ar')}</td>
                  <td className="py-2 text-end">
                    {me?.user.isSuperAdmin && (
                      <GhostButton onClick={() => restoreTest.mutate(b.id)}>استعادة في قاعدة اختبار</GhostButton>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>

      <Card>
        <h2 className="mb-3 font-bold">فحص سلامة البيانات</h2>
        {integrity.data && (
          <div className="space-y-2 text-sm">
            <p className={integrity.data.healthy ? 'font-bold text-emerald-700' : 'font-bold text-red-600'}>
              {integrity.data.healthy ? 'البيانات سليمة ✓' : 'توجد ملاحظات تحتاج مراجعة'}
            </p>
            <p>قيود مفحوصة: {integrity.data.journalsChecked} · غير متوازنة: {integrity.data.unbalancedJournals.length}</p>
            <p>فرق ذمم العملاء: {formatMoney(integrity.data.receivablesDifference)} · فرق ذمم الموردين: {formatMoney(integrity.data.payablesDifference)}</p>
            <p>فرق حساب المخزون: {formatMoney(integrity.data.inventoryDifference)} — {integrity.data.inventoryDifferenceNote}</p>
            <p>الصندوق: {formatMoney(integrity.data.cashBalance)} · البنك: {formatMoney(integrity.data.bankBalance)}</p>
            <p>
              أرقام فواتير مكررة: بيع {integrity.data.duplicateSaleNumbers.length} / شراء {integrity.data.duplicatePurchaseNumbers.length} ·
              بنود يتيمة: {integrity.data.orphanSaleItems} · مخزون سالب: {integrity.data.negativeStockRows}
            </p>
          </div>
        )}
      </Card>
    </div>
  );
}
