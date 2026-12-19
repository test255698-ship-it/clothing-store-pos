# هيكل قاعدة البيانات

MongoDB (Replica Set إلزامي للـ Transactions) عبر Mongoose. المبالغ أعداد صحيحة
بأصغر وحدة. كل كيان مالي/مخزني يحمل `branchId` لعزل الفروع.

| المجموعة | الغرض | قيود مهمة |
|---|---|---|
| branches | الفروع | code فريد |
| roles / users | الأدوار والصلاحيات والمستخدمون | username فريد، branchIds[]، isSuperAdmin، maxDiscountPercent |
| refreshtokens | جلسات دوّارة | hash فقط، family revocation عند إعادة الاستخدام |
| auditlogs | سجل تدقيق | كل عملية حساسة |
| categories / products / productvariants | الكتالوج | SKU فريد، barcode فريد لكل Variant، (product,color,size) فريد |
| inventories / stockmovements / stocktakes | مخزون كل فرع وحركاته والجرد | (variant,branch) فريد، كمية لا تسالب، محجوز منفصل |
| suppliers / purchases / purchaseitems | الموردون والمشتريات | رقم فاتورة فريد لكل فرع، idempotencyKey فريد |
| customers / sales / saleitems / cashregisters | العملاء والمبيعات والورديات | رقم فاتورة فريد، حد ائتماني، snapshot تكلفة |
| payments | كل الدفعات | نوع/طريقة/فرع/روابط المصدر، idempotency اختياري فريد |
| returns / returnitems / exchanges | المرتجعات والاستبدال | مرتبط بالفاتورة وبنودها، حالة القطعة |
| promotions | العروض | فترة/نطاق/شروط/أولوية/تراكم |
| shippingorders / shippingitems | طلبات الشحن | حجز عند الإنشاء، إيراد عند الشحن |
| accounts / journalentries | دليل الحسابات والقيود | قيد متوازن، مصدر موثق، عكس فقط |
| cashaccounts / expensecategories / expenses | صناديق وبنوك ومصروفات | حساب فرعي لكل صندوق/تصنيف |
| settings / backups | إعدادات المتجر والنسخ | سجل إعدادات واحد، بيانات النسخ |
| counters | ترقيم ذري | فواتير/قيود/باركود دون تكرار تحت التزامن |

## قواعد المحاسبة
- قيد مزدوج دائمًا؛ رفض القيد غير المتوازن في الخدمة نفسها.
- بيع: Dr نقد/بنك/عملاء + Dr خصومات / Cr إيراد؛ وDr COGS / Cr مخزون بالتكلفة snapshot.
- شراء: Dr مخزون / Cr موردون؛ الدفع تسوية التزام لا مصروف.
- مرتجع: عكس إيراد وتكلفة (للصالح فقط) وتخفيض دين العميل أولًا.
- شحن: لا قيد عند الإنشاء؛ إيراد وتكلفة عند الشحن؛ التحصيل تسوية ذمة.
- رأس مال/سحوبات: حقوق ملكية فقط.
- متوسط تكلفة مرجّح لكل Variant عبر الفروع؛ المخزون مستقل لكل فرع.
