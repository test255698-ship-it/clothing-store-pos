import { formatMoney } from '@pos/shared';
import { useQuery } from '@tanstack/react-query';
import { Link, useParams } from 'react-router-dom';
import { Card, PageTitle } from '../../components/ui';
import { apiGet } from '../../lib/api';
import { useAuth } from '../auth/auth';

interface Variant {
  id: string;
  color: string;
  size: string;
  sku: string;
  barcode: string;
  salePrice: number;
  purchasePrice?: number;
  isActive: boolean;
  stock: { branchId: string; quantity: number }[];
  totalStock: number;
}
interface ProductDetail {
  id: string;
  name: string;
  sku: string;
  description: string;
  images: string[];
  salePrice: number;
  variants: Variant[];
}

export default function ProductDetailPage() {
  const { id } = useParams();
  const { me } = useAuth();
  const product = useQuery({
    queryKey: ['product', id],
    queryFn: () => apiGet<ProductDetail>(`/api/v1/products/${id}`),
  });
  const branchName = new Map((me?.branches ?? []).map((b) => [b.id, b.name]));

  if (product.isPending) return <p className="text-slate-500">جارٍ التحميل…</p>;
  if (!product.data) return <p className="text-red-600">المنتج غير موجود</p>;
  const p = product.data;

  return (
    <div>
      <PageTitle
        title={p.name}
        action={<Link to={`/products/${p.id}/labels`} className="rounded-lg bg-blue-600 px-4 py-2 font-semibold text-white">طباعة ملصقات</Link>}
      />
      <div className="mb-4 flex gap-4">
        {p.images[0] && <img src={p.images[0]} alt="" className="h-32 w-32 rounded-2xl object-cover" />}
        <div className="text-sm text-slate-600">
          <p dir="ltr" className="text-start">{p.sku}</p>
          <p>{p.description}</p>
          <p className="mt-1">سعر البيع: {formatMoney(p.salePrice)}</p>
        </div>
      </div>
      <Card>
        <div className="overflow-x-auto">
          <table className="w-full text-start text-sm">
            <thead>
              <tr className="border-b text-slate-500">
                <th className="py-2 text-start font-medium">اللون</th>
                <th className="py-2 text-start font-medium">المقاس</th>
                <th className="py-2 text-start font-medium">الباركود</th>
                <th className="py-2 text-start font-medium">السعر</th>
                <th className="py-2 text-start font-medium">المخزون حسب الفرع</th>
                <th className="py-2 text-start font-medium">الإجمالي</th>
              </tr>
            </thead>
            <tbody>
              {p.variants.map((v) => (
                <tr key={v.id} className="border-b border-slate-100 last:border-0">
                  <td className="py-3">{v.color}</td>
                  <td className="py-3">{v.size}</td>
                  <td className="py-3" dir="ltr">{v.barcode}</td>
                  <td className="py-3">{formatMoney(v.salePrice)}</td>
                  <td className="py-3">
                    {v.stock.length === 0
                      ? '—'
                      : v.stock.map((s) => `${branchName.get(s.branchId) ?? 'فرع'}: ${s.quantity}`).join(' · ')}
                  </td>
                  <td className="py-3 font-semibold">{v.totalStock}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
