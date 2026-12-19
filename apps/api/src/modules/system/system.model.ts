import { Schema, model, type InferSchemaType } from 'mongoose';

const settingsSchema = new Schema(
  {
    key: { type: String, required: true, unique: true, default: 'store' },
    storeName: { type: String, trim: true, default: 'متجر الملابس' },
    logoUrl: { type: String, trim: true, default: '' },
    phone: { type: String, trim: true, default: '' },
    address: { type: String, trim: true, default: '' },
    currency: { type: String, trim: true, default: 'ILS' },
    currencySymbol: { type: String, trim: true, default: '₪' },
    taxEnabled: { type: Boolean, default: false },
    taxPercent: { type: Number, default: 0, min: 0, max: 100 },
    invoiceFooter: { type: String, trim: true, default: 'شكرًا لزيارتكم' },
    receiptWidthMm: { type: Number, enum: [58, 80], default: 80 },
    labelSize: { type: String, enum: ['50x30', '40x30', '58x40'], default: '50x30' },
    lowStockAlertsEnabled: { type: Boolean, default: true },
    backupIntervalHours: { type: Number, default: 0, min: 0 },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true },
);
export type SettingsDoc = InferSchemaType<typeof settingsSchema>;
export const Settings = model('Settings', settingsSchema);

const backupSchema = new Schema(
  {
    fileName: { type: String, required: true, unique: true },
    sizeBytes: { type: Number, required: true },
    collections: { type: Number, required: true },
    documents: { type: Number, required: true },
    status: { type: String, enum: ['completed', 'failed', 'restored-test'], default: 'completed' },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    note: { type: String, trim: true, default: '' },
  },
  { timestamps: true },
);
export type BackupDoc = InferSchemaType<typeof backupSchema>;
export const Backup = model('Backup', backupSchema);
