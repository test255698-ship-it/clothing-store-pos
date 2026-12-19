import { useState, type ReactNode } from 'react';
import { useIsFetching, useIsMutating } from '@tanstack/react-query';
import { Navigate, NavLink, Route, Routes, useNavigate } from 'react-router-dom';
import { Card, ErrorNote, Field, GhostButton, Modal, PageTitle, PrimaryButton, inputClass } from './components/ui';
import { AuthProvider, useAuth } from './features/auth/auth';
import LoginPage from './features/auth/LoginPage';
import BranchesPage from './features/admin/BranchesPage';
import RolesPage from './features/admin/RolesPage';
import UsersPage from './features/admin/UsersPage';
import InventoryPage from './features/catalog/InventoryPage';
import LabelsPage from './features/catalog/LabelsPage';
import ProductDetailPage from './features/catalog/ProductDetailPage';
import ProductsPage from './features/catalog/ProductsPage';
import PurchasesPage from './features/purchasing/PurchasesPage';
import SuppliersPage from './features/purchasing/SuppliersPage';
import PosPage from './features/pos/PosPage';
import SalesPage from './features/pos/SalesPage';
import PromotionsPage from './features/operations/PromotionsPage';
import ReturnsPage from './features/operations/ReturnsPage';
import ShippingPage from './features/operations/ShippingPage';
import AccountingPage from './features/finance/AccountingPage';
import CustomersPage from './features/finance/CustomersPage';
import DashboardPage from './features/analytics/DashboardPage';
import ReportsPage from './features/analytics/ReportsPage';
import SettingsPage from './features/system/SettingsPage';
import { apiPost, can } from './lib/api';

function ChangePasswordModal({ onClose }: { onClose: () => void }) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);
  return (
    <Modal title="تغيير كلمة المرور" onClose={onClose}>
      {done ? (
        <p className="text-emerald-700">تم تغيير كلمة المرور، وأُلغيت الجلسات الأخرى.</p>
      ) : (
        <form
          className="space-y-4"
          onSubmit={async (e) => {
            e.preventDefault();
            setError('');
            try {
              await apiPost('/api/v1/auth/change-password', { currentPassword: current, newPassword: next });
              setDone(true);
            } catch (err) {
              setError(err instanceof Error ? err.message : 'حدث خطأ');
            }
          }}
        >
          <Field label="كلمة المرور الحالية"><input className={inputClass} type="password" value={current} onChange={(e) => setCurrent(e.target.value)} required dir="ltr" /></Field>
          <Field label="كلمة المرور الجديدة (8 أحرف على الأقل)"><input className={inputClass} type="password" value={next} onChange={(e) => setNext(e.target.value)} required minLength={8} dir="ltr" /></Field>
          {error && <ErrorNote message={error} />}
          <PrimaryButton type="submit">تغيير</PrimaryButton>
        </form>
      )}
    </Modal>
  );
}

function Shell({ children }: { children: ReactNode }) {
  const busy = useIsFetching() + useIsMutating() > 0;
  const { me, logout, selectedBranchId, setSelectedBranchId } = useAuth();
  const navigate = useNavigate();
  const [showPassword, setShowPassword] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const links = [
    { to: '/', label: 'اللوحة', show: true },
    { to: '/pos', label: 'نقطة البيع', show: can(me?.user, 'sales.create') },
    { to: '/sales', label: 'فواتير البيع', show: can(me?.user, 'sales.view') },
    { to: '/returns', label: 'المرتجعات والاستبدال', show: can(me?.user, 'returns.view') },
    { to: '/promotions', label: 'العروض', show: can(me?.user, 'promotions.view') },
    { to: '/shipping', label: 'طلبات الشحن', show: can(me?.user, 'shipping.view') },
    { to: '/products', label: 'المنتجات', show: can(me?.user, 'products.view') },
    { to: '/inventory', label: 'المخزون', show: can(me?.user, 'inventory.view') },
    { to: '/suppliers', label: 'الموردون', show: can(me?.user, 'suppliers.view') },
    { to: '/purchases', label: 'المشتريات', show: can(me?.user, 'purchases.view') },
    { to: '/customers', label: 'العملاء', show: can(me?.user, 'customers.view') },
    { to: '/accounting', label: 'المحاسبة', show: can(me?.user, 'accounting.view') },
    { to: '/reports', label: 'التقارير', show: can(me?.user, 'reports.view') },
    { to: '/branches', label: 'الفروع', show: can(me?.user, 'branches.view') },
    { to: '/users', label: 'المستخدمون', show: can(me?.user, 'users.view') },
    { to: '/roles', label: 'الأدوار والصلاحيات', show: can(me?.user, 'roles.view') },
    { to: '/settings', label: 'الإعدادات والنسخ الاحتياطي', show: can(me?.user, 'settings.manage') },
  ].filter((l) => l.show);

  return (
    <div className="flex min-h-screen">
      <aside className="hidden w-60 shrink-0 flex-col bg-slate-900 p-5 text-white print:hidden md:flex">
        <p className="text-lg font-bold">محل الملابس — POS</p>
        <p className="mb-6 text-xs text-slate-400">إدارة مركزية متعددة الفروع</p>
        <nav className="space-y-1">
          {links.map((l) => (
            <NavLink
              key={l.to}
              to={l.to}
              end={l.to === '/'}
              className={({ isActive }) =>
                `block rounded-lg px-3 py-2 text-sm ${isActive ? 'bg-blue-600 font-semibold' : 'text-slate-300 hover:bg-slate-800'}`
              }
            >
              {l.label}
            </NavLink>
          ))}
        </nav>
        <div className="mt-auto space-y-3 text-sm">
          <p className="text-slate-300">{me?.user.name}<span className="block text-xs text-slate-500">{me?.user.roleName}</span></p>
          <button className="block text-slate-300 hover:text-white" onClick={() => setShowPassword(true)}>تغيير كلمة المرور</button>
          <button
            className="block text-slate-300 hover:text-white"
            onClick={async () => { await logout(); navigate('/login'); }}
          >
            تسجيل الخروج
          </button>
        </div>
      </aside>

      <div className="min-w-0 flex-1">
        <header className="flex items-center justify-between border-b bg-white px-5 py-3 print:hidden">
          <div className="flex items-center gap-2 text-sm">
            <button aria-label="فتح القائمة" onClick={() => setMenuOpen(true)} className="rounded-lg bg-blue-600 px-3 py-2 text-lg leading-none text-white md:hidden">☰</button>
            <span className="text-slate-500">الفرع:</span>
            <select
              className="rounded-lg border border-slate-300 px-2 py-1.5"
              value={selectedBranchId}
              onChange={(e) => setSelectedBranchId(e.target.value)}
            >
              {me?.user.isSuperAdmin && <option value="all">كل الفروع (موحّد)</option>}
              {me?.branches.map((b) => (
                <option key={b.id} value={b.id}>{b.name}</option>
              ))}
            </select>
          </div>
          <GhostButton onClick={async () => { await logout(); navigate('/login'); }}>خروج</GhostButton>
        </header>
        {me?.user.mustChangePassword && (
          <div className="mx-5 mt-4 flex items-center justify-between rounded-lg bg-amber-50 px-4 py-3 text-sm text-amber-800 ring-1 ring-amber-200">
            <span>كلمة مرورك مؤقتة — غيّرها الآن لحماية حسابك.</span>
            <button className="font-semibold underline" onClick={() => setShowPassword(true)}>تغيير الآن</button>
          </div>
        )}
        {busy && (<div className="loading-bar" role="status" aria-label="جارٍ التحميل"><span className="spinner" /> جارٍ تحميل البيانات…</div>)}
        <main className="mx-auto max-w-6xl px-5 py-6">{children}</main>
      </div>

      {menuOpen && (
        <div className="fixed inset-0 z-50 md:hidden print:hidden">
          <div className="absolute inset-0 bg-black/50" onClick={() => setMenuOpen(false)} />
          <aside className="absolute inset-y-0 right-0 flex w-72 max-w-[85vw] flex-col overflow-y-auto bg-slate-900 p-5 text-white shadow-2xl">
            <div className="mb-1 flex items-center justify-between">
              <p className="text-lg font-bold">محل الملابس — POS</p>
              <button aria-label="إغلاق القائمة" onClick={() => setMenuOpen(false)} className="rounded-lg px-2 py-1 text-xl text-slate-300 hover:bg-slate-800">✕</button>
            </div>
            <p className="mb-5 text-xs text-slate-400">{me?.user.name} · {me?.user.roleName}</p>
            <nav className="space-y-1">
              {links.map((l) => (
                <NavLink key={l.to} to={l.to} end={l.to === '/'} onClick={() => setMenuOpen(false)}
                  className={({ isActive }) => `block rounded-lg px-3 py-2.5 text-sm ${isActive ? 'bg-blue-600 font-semibold' : 'text-slate-300 hover:bg-slate-800'}`}>
                  {l.label}
                </NavLink>
              ))}
            </nav>
            <div className="mt-auto space-y-3 pt-6 text-sm">
              <button className="block text-slate-300" onClick={() => { setMenuOpen(false); setShowPassword(true); }}>تغيير كلمة المرور</button>
              <button className="block text-slate-300" onClick={async () => { await logout(); navigate('/login'); }}>تسجيل الخروج</button>
            </div>
          </aside>
        </div>
      )}
      {showPassword && <ChangePasswordModal onClose={() => setShowPassword(false)} />}
    </div>
  );
}

function ProtectedRoutes() {
  const { me, isLoading } = useAuth();
  if (isLoading) return <p className="p-10 text-center text-slate-500">جارٍ التحميل…</p>;
  if (!me) return <Navigate to="/login" replace />;
  return (
    <Shell>
      <Routes>
        <Route path="/" element={<DashboardPage />} />
        <Route path="/reports" element={<ReportsPage />} />
        <Route path="/settings" element={<SettingsPage />} />
        <Route path="/pos" element={<PosPage />} />
        <Route path="/sales" element={<SalesPage />} />
        <Route path="/returns" element={<ReturnsPage />} />
        <Route path="/promotions" element={<PromotionsPage />} />
        <Route path="/shipping" element={<ShippingPage />} />
        <Route path="/products" element={<ProductsPage />} />
        <Route path="/products/:id" element={<ProductDetailPage />} />
        <Route path="/products/:id/labels" element={<LabelsPage />} />
        <Route path="/inventory" element={<InventoryPage />} />
        <Route path="/suppliers" element={<SuppliersPage />} />
        <Route path="/purchases" element={<PurchasesPage />} />
        <Route path="/customers" element={<CustomersPage />} />
        <Route path="/accounting" element={<AccountingPage />} />
        <Route path="/branches" element={<BranchesPage />} />
        <Route path="/users" element={<UsersPage />} />
        <Route path="/roles" element={<RolesPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </Shell>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/*" element={<ProtectedRoutes />} />
      </Routes>
    </AuthProvider>
  );
}
