import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Router } from 'express';
import multer from 'multer';
import sharp from 'sharp';
import { asyncHandler } from '../../common/async-handler.js';
import { ApiError } from '../../common/errors.js';
import { requireAuth, requirePermission } from '../../common/middleware/auth.js';

export const uploadsDir = resolve(dirname(fileURLToPath(import.meta.url)), '../../../uploads');
mkdirSync(resolve(uploadsDir, 'products'), { recursive: true });

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, cb) => {
    if (/^image\/(jpeg|png|webp)$/.test(file.mimetype)) cb(null, true);
    else cb(new ApiError(400, 'INVALID_FILE', 'يُسمح بصور JPG أو PNG أو WebP فقط'));
  },
});

export const uploadRouter = Router();
uploadRouter.use(requireAuth);

/** Product image: resized to max 1000px + 300px thumbnail, stored as WebP. */
uploadRouter.post(
  '/images',
  requirePermission('products.manage'),
  upload.single('image'),
  asyncHandler(async (req, res) => {
    if (!req.file) throw ApiError.badRequest('لم تُرفع صورة');
    const id = randomUUID();
    const main = `products/${id}.webp`;
    const thumb = `products/${id}-thumb.webp`;
    await sharp(req.file.buffer)
      .rotate()
      .resize({ width: 1000, height: 1000, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 82 })
      .toFile(resolve(uploadsDir, main));
    await sharp(req.file.buffer)
      .rotate()
      .resize({ width: 300, height: 300, fit: 'cover' })
      .webp({ quality: 75 })
      .toFile(resolve(uploadsDir, thumb));
    res.status(201).json({
      success: true,
      data: { url: `/uploads/${main}`, thumbnailUrl: `/uploads/${thumb}` },
    });
  }),
);
