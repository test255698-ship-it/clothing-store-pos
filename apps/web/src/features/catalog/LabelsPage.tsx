import { formatMoney, isValidEan13 } from '@pos/shared';
import { useQuery } from '@tanstack/react-query';
import JsBarcode from 'jsbarcode';
import { useEffect, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { GhostButton, PageTitle, PrimaryButton } from '../../components/ui';
import { apiGet } from '../../lib/api';

interface Label {
  variantId: string;
  productName: string;
  color: string;
  size: string;
  barcode: string;
  salePrice: number;
}

const SIZES = [
  { id: '50x30', label: '50×30 مم', width: 50, height: 30 },
  { id: '40x30', label: '40×30 مم', width: 40, height: 30 },
  { id: '58x40', label: '58×40 مم', width: 58, height: 40 },
] as const;

function BarcodeSvg({ value }: { value: string }) {
  const ref = useRef<SVGSVGElement>(null);
  useEffect(() => {
    if (ref.current) {
      JsBarcode(ref.current, value, {
        format: isValidEan13(value) ? 'EAN13' : 'CODE128',
        width: 1.6,
        height: 36,
        fontSize: 11,
        margin: 2,
        displayValue: true,
      });
    }
  }, [value]);
  return <svg ref={ref} />;
}

export default function LabelsPage() {
  const { id } = useParams();
  const [sizeId, setSizeId] = useState<(typeof SIZES)[number]['id']>('50x30');
  const [copies, setCopies] = useState(1);
  const labels = useQuery({
    queryKey: ['labels', id],
    queryFn: () => apiGet<Label[]>(`/api/v1/products/${id}/labels`),
  });
  const size = SIZES.find((s) => s.id === sizeId)!;

  return (
    <div>
      <div className="print:hidden">
        <PageTitle title="ملصقات الباركود" />
        <div className="mb-5 flex flex-wrap items-end gap-4">
          <label className="text-sm">
            مقاس الملصق
            <select
              className="mt-1 block rounded-lg border border-slate-300 px-3 py-2"
              value={sizeId}
              onChange={(e) => setSizeId(e.target.value as typeof sizeId)}
            >
              {SIZES.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
            </select>
          </label>
          <label className="text-sm">
            نسخ لكل صنف
            <input
              type="number"
              min={1}
              max={100}
              className="mt-1 block w-24 rounded-lg border border-slate-300 px-3 py-2"
              value={copies}
              onChange={(e) => setCopies(Math.max(1, Number(e.target.value)))}
            />
          </label>
          <PrimaryButton onClick={() => window.print()}>طباعة الملصقات</PrimaryButton>
          <GhostButton onClick={() => history.back()}>رجوع</GhostButton>
        </div>
        <p className="mb-4 text-sm text-slate-500">
          عند الطباعة اختر مقاس الورق مطابقًا للملصق وبدون هوامش. كل صنف (لون × مقاس) له باركوده المستقل.
        </p>
      </div>

      <style>{`@media print { @page { size: ${size.width}mm ${size.height}mm; margin: 0; } body { background: white; } }`}</style>
      <div className="flex flex-wrap gap-2 print:block">
        {labels.data?.flatMap((label) =>
          Array.from({ length: copies }, (_, i) => (
            <div
              key={`${label.variantId}-${i}`}
              className="flex flex-col items-center justify-center overflow-hidden rounded border border-dashed border-slate-300 bg-white text-center print:rounded-none print:border-0"
              style={{ width: `${size.width}mm`, height: `${size.height}mm`, pageBreakAfter: 'always' }}
            >
              <p className="px-1 text-[11px] font-bold leading-tight">{label.productName}</p>
              <p className="text-[10px] leading-tight">{label.color} · {label.size} · {formatMoney(label.salePrice)}</p>
              <BarcodeSvg value={label.barcode} />
            </div>
          )),
        )}
      </div>
    </div>
  );
}
