# نشر النظام على Render + MongoDB Atlas

## 1) MongoDB Atlas
1. أنشئ Cluster مجاني (M0) — اختر منطقة قريبة (Frankfurt مثلًا).
2. Database Access: أنشئ مستخدم قاعدة بيانات بكلمة مرور قوية واحفظها.
3. Network Access: أضف `0.0.0.0/0` (لأن عناوين Render المجانية متغيرة).
4. Connect ← Drivers: انسخ رابط الاتصال `mongodb+srv://...` وضع كلمة المرور واسم القاعدة `clothing_pos`:
   `mongodb+srv://USER:PASSWORD@cluster.xxxx.mongodb.net/clothing_pos?retryWrites=true&w=majority`

## 2) رفع الكود إلى GitHub
Render ينشر من مستودع Git. ارفع مجلد المشروع إلى مستودع خاص (Private) على GitHub.
ملف `.gitignore` جاهز ويستثني `node_modules` و`.env` والبيانات المحلية — لا ترفع أي أسرار.

## 3) Render
1. New ← Blueprint واختر المستودع (سيقرأ `render.yaml` تلقائيًا)، أو New ← Web Service يدويًا:
   - Build Command: `npm install --include=dev && npm run build`
   - Start Command: `node apps/api/dist/server.js`
   - Health Check Path: `/api/v1/health/ready`
2. Environment Variables:
   - `NODE_ENV=production`
   - `MONGODB_URI=` رابط Atlas من الخطوة 1
   - `WEB_ORIGIN=https://<اسم-خدمتك>.onrender.com` (رابط Render نفسه، بدون شرطة أخيرة)
   - `JWT_ACCESS_SECRET=` قيمة عشوائية طويلة (64 حرفًا)
3. Deploy وانتظر حتى يصبح الرابط يعمل.

## 4) إنشاء المدير الرئيسي (مرة واحدة)
1. في Render أضف مؤقتًا:
   - `ALLOW_DEMO_SEED=true`
   - `SEED_ADMIN_PASSWORD=` كلمة مرور قوية خاصة بك
   - (اختياري) `SEED_CASHIER_PASSWORD` / `SEED_WAREHOUSE_PASSWORD` / `SEED_ACCOUNTANT_PASSWORD`
2. غيّر Start Command مؤقتًا إلى:
   `node apps/api/dist/seed/run-seed.js && node apps/api/dist/server.js`
3. بعد نجاح النشر والدخول بحساب `admin`، احذف `ALLOW_DEMO_SEED` وكلمات `SEED_*` وأعد Start Command إلى `node apps/api/dist/server.js`.

## ملاحظات
- خطة Render المجانية تنام بعد الخمول؛ أول طلب بعد النوم بطيء (مثل موقع زاد الخير). للتشغيل التجاري اليومي يُنصح بخطة مدفوعة.
- النسخ الاحتياطي داخل النظام يعمل، لكن ملفاته على قرص Render المؤقت؛ اعتمد أيضًا على نسخ Atlas الاحتياطية عند الترقية.
- لا تضع رابط Atlas أو أي كلمة مرور في GitHub أو في المحادثة.
