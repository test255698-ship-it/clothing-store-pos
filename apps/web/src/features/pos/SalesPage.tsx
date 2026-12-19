import { formatMoney } from '@pos/shared';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Card, GhostButton, Modal, PageTitle, PrimaryButton, inputClass } from '../../components/ui';
import { apiGet } from '../../lib/api';
import { useAuth } from '../auth/auth';
import { ReceiptView } from './Receipt';

interface SaleRow {
  id: string;
  number: string;
  branchName: string;
  customerName: string;
  cashierName: string;
  total: number;
  paidAmount: number;
  remainingAmount: number;
  paymentStatus: string;
  status: string;
  date: string;
}

const PAYMENT_LABELS: Record<string, string> = { paid: 'مدفوعة', partial: 'جزئية', unpaid: 'آجلة' };

export default function SalesPage() {
  const { selectedBranchId } = useAuth();
  const [search, setSearch] = useState('');
  const [receiptId, setReceiptId] = useState<string | null>(null);
  const params = new URLSearchParams({ limit: '100' });
  if (selectedBranchId !== 'all') params.set('branchId', selectedBranchId);
  if (search.trim()) params.set('search', search.trim());
  const sales = useQuery({
    queryKey: ['sales', selectedBranchId, search],
    queryFn: () => apiGet<SaleRow[]>(`/api/v1/sales?${params.toString()}`),
  });

  return (
    <div>
      <PageTitle title="فواتير البيع" />
      <input
        className={`${inputClass} mb-4 max-w-md`}
        placeholder="بحث برقم الفاتورة…"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
      />
      <Card>
        {sales.data && sales.data.length === 0 && <p className="text-slate-500">لا فواتير بيع بعد.</p>}
        {sales.data && sales.data.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full text-start text-sm">
              <thead>
                <tr className="border-b text-slate-500">
                  <th className="py-2 text-start font-medium">الرقم</th>
                  <th className="py-2 text-start font-medium">العميل</th>
                  <th className="py-2 text-start font-medium">الفرع</th>
                  <th className="py-2 text-start font-medium">الكاشير</th>
                  <th className="py-2 text-start font-medium">الإجمالي</th>
                  <th className="py-2 text-start font-medium">المدفوع</th>
                  <th className="py-2 text-start font-medium">المتبقي</th>
                  <th className="py-2 text-start font-medium">الحالة</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {sales.data.map((s) => (
                  <tr key={s.id} className="border-b border-slate-100 last:border-0">
                    <td className="py-3" dir="ltr">{s.number}</td>
                    <td className="py-3">{s.customerName}</td>
                    <td className="py-3">{s.branchName}</td>
                    <td className="py-3">{s.cashierName}</td>
                    <td className="py-3 font-semibold">{formatMoney(s.total)}</td>
                    <td className="py-3">{formatMoney(s.paidAmount)}</td>
                    <td className="py-3">{formatMoney(s.remainingAmount)}</td>
                    <td className="py-3">{s.status === 'cancelled' ? 'ملغاة' : PAYMENT_LABELS[s.paymentStatus]}</td>
                    <td className="py-3 text-end">
                      <GhostButton onClick={() => setReceiptId(s.id)}>عرض / إعادة طباعة</GhostButton>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      {receiptId && (
        <Modal title="فاتورة البيع" onClose={() => setReceiptId(null)}>
          <ReceiptView saleId={receiptId} />
          <div className="mt-4 flex gap-2 print:hidden">
            <PrimaryButton onClick={() => window.print()}>طباعة 80مم</PrimaryButton>
            <GhostButton onClick={() => setReceiptId(null)}>إغلاق</GhostButton>
          </div>
        </Modal>
      )}
    </div>
  );
}
