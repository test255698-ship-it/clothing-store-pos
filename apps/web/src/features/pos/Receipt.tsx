import { formatMoney } from '@pos/shared';
import { useQuery } from '@tanstack/react-query';
import { apiGet } from '../../lib/api';

export interface ReceiptData {
  number: string;
  branchName: string;
  customerName: string;
  cashierName: string;
  subtotal: number;
  discountTotal: number;
  total: number;
  paidAmount: number;
  remainingAmount: number;
  date: string;
  payments: { method: string; amount: number }[];
  items: { productName: string; color: string; size: string; quantity: number; unitPrice: number; lineTotal: number }[];
}

const METHOD_LABELS: Record<string, string> = { cash: 'نقدي', bank: 'تحويل بنكي', card: 'بطاقة' };

export function ReceiptView({ saleId }: { saleId: string }) {
  const receipt = useQuery({
    queryKey: ['receipt', saleId],
    queryFn: () => apiGet<ReceiptData>(`/api/v1/sales/${saleId}`),
  });
  const store = useQuery({
    queryKey: ['store-public'],
    queryFn: () =>
      apiGet<{ storeName: string; logoUrl: string; phone: string; address: string; invoiceFooter: string; receiptWidthMm: number }>(
        '/api/v1/system/settings/public',
      ),
  });
  if (receipt.isPending) return <p className="text-slate-500">جارٍ تحميل الفاتورة…</p>;
  if (!receipt.data) return <p className="text-red-600">تعذر تحميل الفاتورة</p>;
  const r = receipt.data;
  return (
    <div>
      <style>{`@media print { @page { size: ${store.data?.receiptWidthMm ?? 80}mm auto; margin: 2mm; } body { background: white; } }`}</style>
      <div
        className="mx-auto bg-white p-2 text-[13px] leading-relaxed text-black"
        style={{ width: `${(store.data?.receiptWidthMm ?? 80) - 4}mm` }}
        dir="rtl"
      >
        {store.data?.logoUrl && (
          <img src={store.data.logoUrl} alt="" className="mx-auto mb-1 max-h-16 object-contain" />
        )}
        <p className="text-center text-lg font-bold">{store.data?.storeName ?? 'متجر الملابس'}</p>
        {store.data?.address && <p className="text-center text-xs">{store.data.address}</p>}
        {store.data?.phone && <p className="text-center text-xs">{store.data.phone}</p>}
        <p className="text-center">{r.branchName}</p>
        <p className="text-center" dir="ltr">{r.number}</p>
        <p className="text-center">{new Date(r.date).toLocaleString('ar')}</p>
        <p>الكاشير: {r.cashierName} · العميل: {r.customerName}</p>
        <hr className="my-2 border-dashed border-black" />
        {r.items.map((i, idx) => (
          <div key={idx} className="mb-1">
            <p className="font-medium">{i.productName} ({i.color}/{i.size})</p>
            <p className="flex justify-between">
              <span>{i.quantity} × {formatMoney(i.unitPrice)}</span>
              <span>{formatMoney(i.lineTotal)}</span>
            </p>
          </div>
        ))}
        <hr className="my-2 border-dashed border-black" />
        <p className="flex justify-between"><span>المجموع</span><span>{formatMoney(r.subtotal)}</span></p>
        {r.discountTotal > 0 && (
          <p className="flex justify-between"><span>الخصم</span><span>-{formatMoney(r.discountTotal)}</span></p>
        )}
        <p className="flex justify-between text-base font-bold"><span>الإجمالي</span><span>{formatMoney(r.total)}</span></p>
        {r.payments.map((p, idx) => (
          <p key={idx} className="flex justify-between">
            <span>مدفوع ({METHOD_LABELS[p.method] ?? p.method})</span>
            <span>{formatMoney(p.amount)}</span>
          </p>
        ))}
        {r.remainingAmount > 0 && (
          <p className="flex justify-between font-bold"><span>المتبقي على العميل</span><span>{formatMoney(r.remainingAmount)}</span></p>
        )}
        <hr className="my-2 border-dashed border-black" />
        <p className="text-center">{store.data?.invoiceFooter ?? 'شكرًا لزيارتكم'}</p>
      </div>
    </div>
  );
}
