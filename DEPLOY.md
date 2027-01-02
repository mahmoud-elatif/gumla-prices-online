# النشر على Cloudflare Pages

الموقع: https://gumla.pages.dev

كل نشر = ملف zip فيه محتويات `public/` + `_worker.js` في الجذر.
من غير `_worker.js` الـ API بيقف والتطبيق مش بيقرا ولا يحفظ.
قاعدة البيانات: Neon، والرابط في متغير بيئة اسمه `DATABASE_URL` على بيئة Production.
