import { formatMoney, toMinor } from '@pos/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Card, ErrorNote, Field, GhostButton, Modal, PageTitle, PrimaryButton, inputClass } from '../../components/ui';
import { apiGet, apiPost, can } from '../../lib/api';
import { useAuth } from '../auth/auth';

interface ProductRow {
  id: string;
  name: string;
  sku: string;
  categoryId: string;
  images: string[];
  salePrice: number;
  purchasePrice?: number;
  variantCount: number;
  totalStock: number;
  status: string;
}
interface Category { id: string; name: string }

export default function ProductsPage() {
  const { me, selectedBranchId } = useAuth();
  const [search, setSearch] = useState('');
  const [showNew, setShowNew] = useState(false);
  const [showCategory, setShowCategory] = useState(false);
  const branchQuery = selectedBranchId !== 'all' ? `&branchId=${selectedBranchId}` : '';
  const products = useQuery({
    queryKey: ['products', search, selectedBranchId],
    queryFn: () => apiGet<ProductRow[]>(`/api/v1/products?limit=100&search=${encodeURIComponent(search)}${branchQuery}`),
  });
  const categories = useQuery({ queryKey: ['categories'], queryFn: () => apiGet<Category[]>('/api/v1/categories') });
  const canManage = can(me?.user, 'products.manage');
  const categoryName = new Map((categories.data ?? []).map((c) => [c.id, c.name]));

  return (
    <div>
      <PageTitle
        title="المنتجات"
        action={
          canManage ? (
            <div className="flex gap-2">
              <GhostButton onClick={() => setShowCategory(true)}>تصنيف جديد</GhostButton>
              <PrimaryButton onClick={() => setShowNew(true)}>منتج جديد</PrimaryButton>
            </div>
          ) : undefined
        }
      />
      <input
        className={`${inputClass} mb-4 max-w-md`}
        placeholder="بحث بالاسم أو SKU أو الباركود…"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
      />
      <Card>
        {products.isPending && <p className="text-slate-500">جارٍ التحميل…</p>}
        {products.data && products.data.length === 0 && <p className="text-slate-500">لا منتجات بعد.</p>}
        {products.data && products.data.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full text-start text-sm">
              <thead>
                <tr className="border-b text-slate-500">
                  <th className="py-2 text-start font-medium">المنتج</th>
                  <th className="py-2 text-start font-medium">التصنيف</th>
                  <th className="py-2 text-start font-medium">سعر البيع</th>
                  <th className="py-2 text-start font-medium">الأصناف</th>
                  <th className="py-2 text-start font-medium">المخزون</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {products.data.map((p) => (
                  <tr key={p.id} className="border-b border-slate-100 last:border-0">
                    <td className="py-3">
                      <div className="flex items-center gap-3">
                        {p.images[0] && <img src={p.images[0]} alt="" className="h-10 w-10 rounded-lg object-cover" />}
                        <div>
                          <span className="font-medium">{p.name}</span>
                          <span className="block text-xs text-slate-400" dir="ltr">{p.sku}</span>
                        </div>
                      </div>
                    </td>
                    <td className="py-3">{categoryName.get(p.categoryId) ?? '—'}</td>
                    <td className="py-3">{formatMoney(p.salePrice)}</td>
                    <td className="py-3">{p.variantCount}</td>
                    <td className="py-3">{p.totalStock}</td>
                    <td className="py-3 text-end">
                      <Link to={`/products/${p.id}`} className="text-sm font-medium text-blue-600 hover:underline">التفاصيل</Link>
                      {' · '}
                      <Link to={`/products/${p.id}/labels`} className="text-sm font-medium text-blue-600 hover:underline">ملصقات</Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      {showCategory && <CategoryModal onClose={() => setShowCategory(false)} />}
      {showNew && <ProductModal categories={categories.data ?? []} onClose={() => setShowNew(false)} />}
    </div>
  );
}

function CategoryModal({ onClose }: { onClose: () => void }) {
  const queryClient = useQueryClient();
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const save = useMutation({
    mutationFn: () => apiPost('/api/v1/categories', { name }),
    onSuccess: async () => { await queryClient.invalidateQueries({ queryKey: ['categories'] }); onClose(); },
    onError: (e) => setError(e instanceof Error ? e.message : 'حدث خطأ'),
  });
  return (
    <Modal title="تصنيف جديد" onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        <Field label="اسم التصنيف"><input className={inputClass} value={name} onChange={(e) => setName(e.target.value)} required /></Field>
        {error && <ErrorNote message={error} />}
        <PrimaryButton type="submit" disabled={save.isPending}>حفظ</PrimaryButton>
      </form>
    </Modal>
  );
}

function ProductModal({ categories, onClose }: { categories: Category[]; onClose: () => void }) {
  const { me } = useAuth();
  const queryClient = useQueryClient();
  const [name, setName] = useState('');
  const [sku, setSku] = useState('');
  const [categoryId, setCategoryId] = useState(categories[0]?.id ?? '');
  const [purchasePrice, setPurchasePrice] = useState('');
  const [salePrice, setSalePrice] = useState('');
  const [colors, setColors] = useState('');
  const [sizes, setSizes] = useState('');
  const [branchId, setBranchId] = useState(me?.branches[0]?.id ?? '');
  const [initialQty, setInitialQty] = useState(0);
  const [imageUrl, setImageUrl] = useState('');
  const [error, setError] = useState('');

  const uploadImage = async (file: File) => {
    const form = new FormData();
    form.append('image', file);
    const res = await fetch('/api/v1/uploads/images', { method: 'POST', credentials: 'include', body: form });
    const body = await res.json();
    if (!body.success) throw new Error(body.error.message);
    setImageUrl(body.data.url);
  };

  const save = useMutation({
    mutationFn: () => {
      const colorList = colors.split(/[,،]/).map((s) => s.trim()).filter(Boolean);
      const sizeList = sizes.split(/[,،]/).map((s) => s.trim()).filter(Boolean);
      if (colorList.length === 0 || sizeList.length === 0) throw new Error('أدخل لونًا ومقاسًا واحدًا على الأقل');
      const variants = colorList.flatMap((color) =>
        sizeList.map((size) => ({
          color,
          size,
          initialStock: initialQty > 0 && branchId ? [{ branchId, quantity: initialQty }] : [],
        })),
      );
      return apiPost('/api/v1/products', {
        name,
        sku,
        categoryId,
        images: imageUrl ? [imageUrl] : [],
        purchasePrice: toMinor(Number(purchasePrice)),
        salePrice: toMinor(Number(salePrice)),
        variants,
      });
    },
    onSuccess: async () => { await queryClient.invalidateQueries({ queryKey: ['products'] }); onClose(); },
    onError: (e) => setError(e instanceof Error ? e.message : 'حدث خطأ'),
  });

  return (
    <Modal title="منتج جديد" onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        <Field label="اسم المنتج"><input className={inputClass} value={name} onChange={(e) => setName(e.target.value)} required /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="SKU"><input className={inputClass} value={sku} onChange={(e) => setSku(e.target.value.toUpperCase())} required dir="ltr" placeholder="SHIRT-001" /></Field>
          <Field label="التصنيف">
            <select className={inputClass} value={categoryId} onChange={(e) => setCategoryId(e.target.value)} required>
              {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </Field>
          <Field label="سعر الشراء (₪)"><input className={inputClass} type="number" step="0.01" min="0" value={purchasePrice} onChange={(e) => setPurchasePrice(e.target.value)} required /></Field>
          <Field label="سعر البيع (₪)"><input className={inputClass} type="number" step="0.01" min="0" value={salePrice} onChange={(e) => setSalePrice(e.target.value)} required /></Field>
        </div>
        <Field label="الألوان (افصل بفاصلة)"><input className={inputClass} value={colors} onChange={(e) => setColors(e.target.value)} placeholder="أبيض، أسود" required /></Field>
        <Field label="المقاسات (افصل بفاصلة)"><input className={inputClass} value={sizes} onChange={(e) => setSizes(e.target.value)} placeholder="S، M، L، XL" required /></Field>
        <p className="text-xs text-slate-500">سيُولَّد Variant وباركود مستقل لكل تركيبة لون × مقاس.</p>
        <div className="grid grid-cols-2 gap-3">
          <Field label="فرع المخزون الافتتاحي">
            <select className={inputClass} value={branchId} onChange={(e) => setBranchId(e.target.value)}>
              {me?.branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          </Field>
          <Field label="كمية افتتاحية لكل صنف"><input className={inputClass} type="number" min="0" value={initialQty} onChange={(e) => setInitialQty(Number(e.target.value))} /></Field>
        </div>
        <Field label="صورة المنتج">
          <input
            className={inputClass}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) uploadImage(file).catch((err) => setError(err.message));
            }}
          />
        </Field>
        {imageUrl && <img src={imageUrl} alt="" className="h-24 rounded-lg object-cover" />}
        {error && <ErrorNote message={error} />}
        <PrimaryButton type="submit" disabled={save.isPending}>{save.isPending ? 'جارٍ الحفظ…' : 'إنشاء المنتج'}</PrimaryButton>
      </form>
    </Modal>
  );
}
