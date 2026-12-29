/* ============================================================
   Service Worker — بيخلي التطبيق يفتح بسرعة (ومني غير نت) بعد أول مرة
   ============================================================
   الفكرة: بنحفظ نسخة من ملفات الواجهة (الصفحة والستايل والبرمجة)
   على الجهاز. البيانات نفسها (الأصناف) مش بتتحفظ هنا خالص —
   بتيجي من السيرفر على طول عشان تبقى آخر نسخة ومتزامنة بين الأجهزة.
   ============================================================ */

const CACHE = 'gumla-v3';
const SHELL = [
  './',
  './index.html',
  './style.css',
  './app.js',
  './manifest.json',
  './icon-192.png',
  './icon-512.png'
];

// أول مرة: بنحفظ ملفات الواجهة
self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

// لما نسخة جديدة تيجي: بنمسح الكاش القديم
self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);

  // أي طلب للـ API أو لمنفذ تاني: ممنوع نتدخّل — لازم يروح للسيرفر على طول
  if(e.request.method !== 'GET' || url.pathname.startsWith('/api')) return;
  if(url.origin !== self.location.origin) return;   // مكتبات CDN زي إكسيل

  // الشبكة الأول (عشان أي تعديل في الملفات يوصل)، ولو النت قطع نستخدم المحفوظ
  e.respondWith(
    fetch(e.request)
      .then(res => {
        const copy = res.clone();
        caches.open(CACHE).then(c => c.put(e.request, copy)).catch(() => {});
        return res;
      })
      .catch(() => caches.match(e.request).then(hit => hit || caches.match('./index.html')))
  );
});
