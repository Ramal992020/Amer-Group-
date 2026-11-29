# Web Push — تذكيرات الميل اللي بتشتغل والتطبيق مقفول

التذكيرات الجوه التطبيق (`src/lib/reminders.ts` + `ReminderCenter`) شغالة
والتطبيق مفتوح. Web Push بيكمّل الناقص: **إشعار نظام حقيقي** من السيرفر في
ميعاد التذكير حتى لو التطبيق/المتصفح مقفول.

| الميعاد (بتوقيت الجهاز) | الإشعار |
| --- | --- |
| `11:55 AM` | ابعت ميل شيت الحضور |
| `06:55 PM` | ابعت ميل الـ Walk in اليومي |

## إزاي بيشتغل

```
المتصفح                                 Supabase                          خدمة Push
────────                                ────────                          ─────────
الإعدادات → «تفعيل»
  ├─ Notification.requestPermission()
  ├─ serviceWorker.register('/push-sw.js')
  ├─ pushManager.subscribe(VAPID public)
  └─ rpc register_push_subscription ──► push_subscriptions (RLS)
                                              ▲
                                              │ كل دقيقة
pg_cron (job: amer-push-reminders) ──► net.http_post ──► Edge Function
                                              │        push-reminders
                                              │        ├─ localTime(timezone)
                                              │        ├─ 11:55 / 18:55 window
                                              │        ├─ claim_push_slot() (مرة/يوم)
                                              │        └─ web-push encrypt + VAPID
                                              ▼
                                        push service ──► /push-sw.js ──► إشعار النظام
```

* **كل جهاز** بيسجّل اشتراكه ومعاه `timezone` (من `Intl`)، فالمواعيد دايمًا
  بتوقيت صاحب الجهاز — مش UTC ثابت.
* **مرة واحدة بس في اليوم لكل تذكير** لكل اشتراك: دالة `claim_push_slot`
  بتعمل UPDATE شرطي ذرّي، فلو الـ cron اتنفّذ مرتين في نفس الدقيقة التانية
  بترجع `false` ومفيش إرسال مكرر.
* **نافذة 5 دقايق** (`WINDOW_MINUTES` في الـ function): لو الـ invocation
  اتأخر (cold start) بيبعت برضه. لو الإرسال فشل، `release_push_slot` بيفك
  الحجز عشان الدقيقة اللي بعدها تجرّب تاني.
* **الاشتراك الميت** (404/410 من خدمة Push) بيتشال من الجدول تلقائيًا.
* **مفيش Service Worker بيخدم التطبيق:** `/push-sw.js` مفيهوش `fetch` ولا
  كاش، فمستحيل يرجّع نسخة قديمة من التطبيق. `index.html` لسه بيمسح أي worker
  أو cache تاني من النسخ القديمة.

## موارد Supabase (المشروع `iteqxdhppinemzuauobm`)

### الجدول `public.push_subscriptions`

| العمود | الغرض |
| --- | --- |
| `id`, `user_id` | صاحب الاشتراك (`auth.users`) |
| `endpoint` (unique), `p256dh`, `auth` | مفاتيح اشتراك المتصفح — **سرّية** |
| `timezone` | توقيت الجهاز، افتراضي `Africa/Cairo` |
| `enabled`, `attendance_enabled`, `walkin_enabled` | مفاتيح التشغيل |
| `last_attendance_date`, `last_walkin_date` | يوم آخر إرسال (منع التكرار) |

RLS: كل مستخدم بيشوف/يعدّل صفوفه بس. الإرسال بيتم بـ service role من الـ
function.

### الدوال

| الدالة | مين بيناديها |
| --- | --- |
| `register_push_subscription(...)` | التطبيق (authenticated) — upsert الآمن |
| `update_push_subscription(...)` | التطبيق — مزامنة المفاتيح/التوقيت |
| `claim_push_slot(id, slot, day)` | service_role (الـ function) |
| `release_push_slot(id, slot)` | service_role (الـ function) |

### الـ Edge Function

* الاسم: `push-reminders` (`verify_jwt: false` — الحماية بنفسها).
* الكود في الريبو: `supabase/functions/push-reminders/index.ts`.
* الحماية:
  * `x-cron-secret` = secret `PUSH_CRON_SECRET` (للـ cron).
  * `Authorization: Bearer <user JWT>` + `{ "test": true }` (زر «جرّب» في
    التطبيق) — بيبعت لاشتراكات صاحب التوكن بس.
* الأسرار: `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`,
  `PUSH_CRON_SECRET`.

### الجدولة (pg_cron)

| Job | Schedule | الوظيفة |
| --- | --- | --- |
| `amer-push-reminders` | `* * * * *` | `net.http_post` للـ function بالسر من Vault |
| `amer-push-cleanup` | `17 3 * * *` | مسح ردود `net._http_response` الأقدم من يومين |

السر متخزّن في `vault.secrets` باسم `push_cron_secret` (الـ cron بيقرأه من
`vault.decrypted_secrets`)، مش مكتوب في الكود.

## تفعيله للمستخدم

1. افتح التطبيق على الرابط الرسمي (HTTPS) وسجّل دخول.
2. تاب «الهيكل» → «تذكيرات الميل» → «إعداد التذكيرات» (أو جرس الهيدر).
3. في كارت **إشعارات Web Push** اضغط «تفعيل» ووافق على الإشعارات.
4. اضغط «جرّب إشعار Web Push» — لازم يوصلك إشعار خلال ثواني.
5. التطبيق بيوقف «إشعار المتصفح» المحلي تلقائيًا عشان مفيش إشعارين لنفس
   الميعاد؛ التنبيه الجوه التطبيق + النغمة بيفضلوا شغالين.

### آيفون / iPad

Web Push على iOS محتاج **iOS 16.4+** والتطبيق **مضاف للشاشة الرئيسية**
(Share → Add to Home Screen) قبل التفعيل. من داخل تاب Safari العادي مش
هيشتغل. أندرويد (Chrome) وكروم/إيدج على الكمبيوتر بيشتغلوا مباشرة.

## اختبار ومراقبة

من SQL Editor (المشروع):

```sql
-- هل الـ cron بينفّذ؟
select jobid, status, return_message, start_time
from cron.job_run_details order by start_time desc limit 5;

-- آخر ردود الـ function
select id, status_code, left(content, 200), error_msg
from net._http_response order by id desc limit 5;

-- إيه اللي هيتبعت دلوقتي (بدون إرسال) — نفس الـ dryRun
select net.http_post(
  url := 'https://iteqxdhppinemzuauobm.supabase.co/functions/v1/push-reminders?dryRun=1',
  body := '{}'::jsonb,
  headers := jsonb_build_object(
    'Content-Type','application/json',
    'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'push_cron_secret')
  )
);
```

* `?dryRun=1` بيرجّع عدد الاشتراكات والمواعيد المستحقة بدون إرسال.
* `?selfTest=1` بيعمل تشفير + توقيع VAPID لبيانات وهمية (بدون إرسال) —
  للتأكد إن المفاتيح والـ runtime سليمين.
* زر «جرّب إشعار Web Push» في التطبيق بيستخدم مسار المستخدم (JWT).

## تغيير المواعيد

المواعيد في مكانين لازم يتزامنوا:

1. العميل: `REMINDERS` في `src/lib/reminders.ts` (التنبيه الجوه التطبيق).
2. السيرفر: `SLOTS` في `supabase/functions/push-reminders/index.ts`، وبعدها
   أعد نشر الـ function.

`WINDOW_MINUTES` بتحدد سماحية التأخير (افتراضي 5 دقايق).

## الأمان والخصوصية

* المفتاح الخاص VAPID في Supabase secrets فقط — مش في الريبو ولا في
  `dist`.
* `endpoint`/`p256dh`/`auth` بتاعة كل جهاز في جدول محمي بـ RLS.
* الـ function ما بتبعتش لأي اشتراك غير المسجّلين، والـ cron محمي بسر عشوائي
  32 بايت.
* إيقاف التفعيل من التطبيق بيحذف الصف من السيرفر + بيلغي اشتراك المتصفح.

## حدود معروفة

* المتصفح لازم يدعم Web Push: Chrome/Edge/Firefox على الكمبيوتر، Chrome على
  أندرويد، Safari على iOS 16.4+ **مع تثبيت PWA**.
* لو المستخدم حذف بيانات الموقع أو أعاد تثبيت التطبيق، لازم يفعّل تاني.
* pg_cron بيشتغل كل دقيقة → حوالي 43,200 استدعاء/شهر للـ function. كفاءة
  الاستدعاء بسيطة (قراءة جدول صغير) ومفيش إرسال إلا في نافذة الميعاد.
