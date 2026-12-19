import { PERMISSIONS, type Permission } from '@pos/shared';
import bcrypt from 'bcryptjs';
import { ensureChartOfAccounts } from '../modules/accounting/journal.service.js';
import { Branch } from '../modules/branches/branch.model.js';
import { Role } from '../modules/roles/role.model.js';
import { User } from '../modules/users/user.model.js';

export const SYSTEM_ROLES: { name: string; description: string; permissions: Permission[] }[] = [
  {
    name: 'مدير النظام',
    description: 'صلاحيات كاملة ضمن الفروع المسندة',
    permissions: [...PERMISSIONS],
  },
  {
    name: 'كاشير',
    description: 'بيع ومرتجعات وورديات ضمن فرعه',
    permissions: [
      'branches.view',
      'products.view',
      'inventory.view',
      'customers.view',
      'customers.manage',
      'sales.view',
      'sales.create',
      'returns.view',
      'returns.create',
      'promotions.view',
      'shipping.view',
      'shipping.create',
      'shipping.manage',
      'cashRegister.open',
      'cashRegister.close',
    ],
  },
  {
    name: 'مسؤول مخزن',
    description: 'منتجات ومخزون ونقل بين الفروع',
    permissions: [
      'branches.view',
      'products.view',
      'products.manage',
      'inventory.view',
      'inventory.adjust',
      'inventory.transfer',
      'suppliers.view',
      'purchases.view',
      'reports.view',
    ],
  },
  {
    name: 'محاسب',
    description: 'محاسبة وتقارير ومصروفات وحسابات آجلة',
    permissions: [
      'branches.view',
      'suppliers.view',
      'purchases.view',
      'customers.view',
      'customers.manage',
      'sales.view',
      'expenses.view',
      'expenses.manage',
      'accounting.view',
      'accounting.manage',
      'reports.view',
      'reports.profit.view',
      'audit.view',
    ],
  },
];

/**
 * Idempotent foundation seed: system roles, main branch, demo users.
 * Opening balances are ZERO by design — no financial seed data.
 * Demo passwords come from env or documented defaults and must be changed
 * at first login (mustChangePassword).
 */
export async function seedFoundation(): Promise<void> {
  await ensureChartOfAccounts();
  const roleByName = new Map<string, string>();
  for (const def of SYSTEM_ROLES) {
    const role = await Role.findOneAndUpdate(
      { name: def.name },
      { $setOnInsert: { ...def, isSystem: true } },
      { upsert: true, new: true },
    );
    roleByName.set(def.name, String(role._id));
  }

  const mainBranch = await Branch.findOneAndUpdate(
    { code: 'B1' },
    { $setOnInsert: { name: 'الفرع الرئيسي', code: 'B1', isMain: true, isActive: true } },
    { upsert: true, new: true },
  );

  const demoUsers = [
    {
      name: 'المدير الرئيسي',
      username: 'admin',
      password: process.env.SEED_ADMIN_PASSWORD ?? 'Admin@123',
      role: 'مدير النظام',
      isSuperAdmin: true,
      maxDiscountPercent: 100,
    },
    {
      name: 'كاشير تجريبي',
      username: 'cashier',
      password: process.env.SEED_CASHIER_PASSWORD ?? 'Cashier@123',
      role: 'كاشير',
      isSuperAdmin: false,
      maxDiscountPercent: 10,
    },
    {
      name: 'مسؤول مخزن تجريبي',
      username: 'warehouse',
      password: process.env.SEED_WAREHOUSE_PASSWORD ?? 'Warehouse@123',
      role: 'مسؤول مخزن',
      isSuperAdmin: false,
      maxDiscountPercent: 0,
    },
    {
      name: 'محاسب تجريبي',
      username: 'accountant',
      password: process.env.SEED_ACCOUNTANT_PASSWORD ?? 'Accountant@123',
      role: 'محاسب',
      isSuperAdmin: false,
      maxDiscountPercent: 0,
    },
  ];

  for (const demo of demoUsers) {
    const exists = await User.findOne({ username: demo.username }).lean();
    if (exists) continue;
    await User.create({
      name: demo.name,
      username: demo.username,
      passwordHash: await bcrypt.hash(demo.password, 12),
      roleId: roleByName.get(demo.role),
      branchIds: [mainBranch._id],
      isSuperAdmin: demo.isSuperAdmin,
      maxDiscountPercent: demo.maxDiscountPercent,
      mustChangePassword: true,
    });
  }
}
