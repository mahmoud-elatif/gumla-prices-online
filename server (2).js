/* ============================================================
   سيرفر تطبيق «جدول أسعار جملة أونلاين»
   ============================================================
   إيه اللي بيعمله الملف ده؟
   1) بيقدّم ملفات الواجهة اللي في فولدر public/ — يعني الصفحة اللي بتفتحها
      على الموبايل أو الكمبيوتر (index.html و app.js و style.css).
   2) بيفتح الـ API تحت /api — ده اللي الواجهة بتكلمه:
      تجيب الأصناف، تضيف، تعدّل، تحذف، ترفع مجموعة أصناف مرة واحدة.
   3) بيكلم قاعدة البيانات (Postgres على Neon) ويحفظ فيها الأصناف وسجل الأسعار.

   مكتوب بإيه؟ JavaScript بتشتغل على Node.js.
   الداتابيز إيه؟ Postgres (مستضافة على Neon، خطة مجانية).
   بيشتغل فين؟ Render (خطة مجانية).
   ============================================================ */

const express = require('express');
const path = require('path');
const crypto = require('crypto');
const { Pool } = require('pg');

const app = express();

// بنخلي السيرفر يقبل بيانات JSON كبيرة شوية (ملف إكسيل فيه مئات الأصناف)
app.use(express.json({ limit: '10mb' }));

/* ---------- ١.٥) حماية أساسية ---------- */
/* هيدرز أمان للمتصفح: ما يخمّنش نوع الملف، وما يحمّلش الصفحة جوه موقع تاني. */
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Strict-Transport-Security', 'max-age=15552000; includeSubDomains');
  next();
});

/* ---------- ١.٦) كلمة سر التعديل ---------- */
/* القراءة (شوف الأسعار وشاركها) فضلت مفتوحة زي ما هي.
   التعديل والحذف بس هو اللي بقى محتاج كلمة سر، عشان اللينك لوحده
   ما يبقاش كفاية يعدّل أسعارك. */
const ADMIN_PASSWORD = String(process.env.ADMIN_PASSWORD || '');
/* مفتاح توقيع الجلسات: من متغير بيئة، وإلا مشتق من كلمة السر نفسها
   عشان الجلسة ما تقعش كل مرة السيرفر يقوم (الخطة المجانية بتنام). */
const SESSION_SECRET = process.env.SESSION_SECRET || crypto.createHash('sha256').update('gumla:' + ADMIN_PASSWORD).digest('hex');
if (!process.env.SESSION_SECRET) console.warn('SESSION_SECRET مش متحدد — الجلسات هتضيع مع أي ريستارت.');
if (!ADMIN_PASSWORD) console.warn('ADMIN_PASSWORD مش متحدد — التعديل مقفول لحد ما يتحط.');
const TOKEN_TTL = 7 * 24 * 60 * 60 * 1000;
const COOKIE_NAME = 'gumla_admin';
function signExp(exp){ return crypto.createHmac('sha256', SESSION_SECRET).update(String(exp)).digest('hex'); }
function newToken(){ const exp = Date.now() + TOKEN_TTL; return exp + '.' + signExp(exp); }
function tokenValid(t){
  const parts = String(t || '').split('.');
  if (parts.length !== 2) return false;
  const exp = Number(parts[0]);
  if (!exp || exp < Date.now()) return false;
  const want = Buffer.from(signExp(exp)), got = Buffer.from(parts[1]);
  if (want.length !== got.length) return false;
  return crypto.timingSafeEqual(want, got);
}
function readCookie(req, name){
  const raw = String(req.get('cookie') || '');
  const m = raw.match(new RegExp('(?:^|; )' + name + '=([^;]*)'));
  return m ? decodeURIComponent(m[1]) : '';
}
function isAdmin(req){ return tokenValid(readCookie(req, COOKIE_NAME)); }
function needAdmin(req, res, next){
  if (!isAdmin(req)) return res.status(401).json({ error: 'unauthorized' });
  next();
}
function passwordOk(pw){
  if (!ADMIN_PASSWORD) return false;
  const a = crypto.createHash('sha256').update(String(pw)).digest();
  const b = crypto.createHash('sha256').update(ADMIN_PASSWORD).digest();
  return crypto.timingSafeEqual(a, b);
}
const LOGIN_TRIES = new Map();
function loginBlocked(ip){
  const rec = LOGIN_TRIES.get(ip);
  if (!rec) return 0;
  if (Date.now() - rec.t > 15 * 60 * 1000) { LOGIN_TRIES.delete(ip); return 0; }
  return rec.n >= 5 ? Math.ceil((15 * 60 * 1000 - (Date.now() - rec.t)) / 1000) : 0;
}
function loginFailed(ip){
  const now = Date.now();
  const rec = LOGIN_TRIES.get(ip);
  if (!rec || now - rec.t > 15 * 60 * 1000) { LOGIN_TRIES.set(ip, { n: 1, t: now }); return; }
  rec.n++; rec.t = now;
  if (LOGIN_TRIES.size > 5000) LOGIN_TRIES.clear();
}

/* ---------- ١) الاتصال بقاعدة البيانات ---------- */

// رابط الداتابيز بييجي من متغير بيئة اسمه DATABASE_URL
// (بتحطه في Render مرة واحدة، ومش موجود في الكود عشان ما يتسرّبش).
const connectionString = process.env.DATABASE_URL || '';

// Neon بيطلب اتصال مشفّر (SSL). لو الرابط بتاعه، بنشغّل التشفيّر.
const needsSsl = /neon\.tech|sslmode=require/.test(connectionString);

const pool = new Pool({
  connectionString,
  ssl: needsSsl ? { rejectUnauthorized: false } : false,
  max: 5                       // عدد الاتصالات في نفس الوقت (الخطة المجانية صغيرة)
});

/* ---------- ٢) شكل الصنف بين الداتابيز والشاشة ---------- */

// الداتابيز بتستخدم أسماء بأندر سكور (buy_carton)، والواجهة بتستخدم camelCase
// (buyCarton). الدالتين دول بيحوّلوا بين الشكلين.

// من صف في الداتابيز -> صنف للواجهة
function rowToItem(r){
  return {
    id: r.id,
    name: r.name,
    company: r.company || '',
    pack: r.pack,
    buyCarton: r.buy_carton,
    buyPiece: r.buy_piece,
    sellCarton: r.sell_carton,
    sellPiece: r.sell_piece,
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
    history: Array.isArray(r.history) ? r.history : []
  };
}

// من صنف جاي من الواجهة -> قيم جاهزة للحفظ
function itemValues(it){
  const numOrNull = v => (v === null || v === undefined || v === '' || isNaN(Number(v))) ? null : Number(v);
  return [
    String(it.id),
    String(it.name || '').trim(),
    String(it.company || '').trim(),
    numOrNull(it.pack),
    numOrNull(it.buyCarton),
    numOrNull(it.buyPiece),
    numOrNull(it.sellCarton),
    numOrNull(it.sellPiece),
    Number(it.createdAt) || Date.now(),
    Number(it.updatedAt) || Date.now(),
    JSON.stringify(Array.isArray(it.history) ? it.history : [])
  ];
}

// أمر الحفظ: لو الصنف موجود بنحدّثه، لو جديد بنضيفه
const UPSERT_SQL = `
  INSERT INTO items
    (id, name, company, pack, buy_carton, buy_piece, sell_carton, sell_piece, created_at, updated_at, history)
  VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
  ON CONFLICT (id) DO UPDATE SET
    name = EXCLUDED.name,
    company = EXCLUDED.company,
    pack = EXCLUDED.pack,
    buy_carton = EXCLUDED.buy_carton,
    buy_piece = EXCLUDED.buy_piece,
    sell_carton = EXCLUDED.sell_carton,
    sell_piece = EXCLUDED.sell_piece,
    updated_at = EXCLUDED.updated_at,
    history = EXCLUDED.history
  RETURNING *;
`;

/* ---------- ٣) تجهيز الجداول أول مرة ---------- */

// لو الجداول مش موجودة بنعملها. بيتشغّل كل مرة السيرفر يقوم، ومش بيضر حاجة.
async function initDb(){
  await pool.query(`
    CREATE TABLE IF NOT EXISTS items (
      id text PRIMARY KEY,
      name text NOT NULL,
      company text NOT NULL DEFAULT '',
      pack double precision,
      buy_carton double precision,
      buy_piece double precision,
      sell_carton double precision,
      sell_piece double precision,
      created_at bigint NOT NULL,
      updated_at bigint NOT NULL,
      history jsonb NOT NULL DEFAULT '[]'::jsonb
    );
  `);
  // جدول صغير للذاكرة: بنعلّم فيه إن الداتابيز كان فيها بيانات قبل كده
  // (عشان التطبيق ما يرجعش يحط الأصناف الأساسية لو الجدول فضى بسبب حذف).
  await pool.query(`
    CREATE TABLE IF NOT EXISTS app_meta (
      key text PRIMARY KEY,
      value text NOT NULL
    );
  `);
}

async function markHadData(){
  await pool.query(
    `INSERT INTO app_meta (key, value) VALUES ('had_data', '1')
     ON CONFLICT (key) DO UPDATE SET value = '1'`
  );
}

async function everHadData(){
  const r = await pool.query(`SELECT value FROM app_meta WHERE key = 'had_data'`);
  return r.rowCount > 0;
}

/* ---------- ٤) الـ API ---------- */

// هل الجهاز ده داخل بكلمة السر؟
app.get('/api/session', (req, res) => res.json({ ok: isAdmin(req) }));

// الدخول بكلمة السر — بيدّي كوكي موقّع لمدة ٧ أيام
app.post('/api/login', (req, res) => {
  const ip = String(req.ip || 'na');
  const wait = loginBlocked(ip);
  if (wait) return res.status(429).json({ error: 'محاولات كتير — جرّب بعد ' + Math.ceil(wait / 60) + ' دقيقة' });
  const pw = (req.body && req.body.password) || '';
  if (!passwordOk(pw)) { loginFailed(ip); return res.status(401).json({ error: 'كلمة السر غلط' }); }
  LOGIN_TRIES.delete(ip);
  res.setHeader('Set-Cookie', COOKIE_NAME + '=' + encodeURIComponent(newToken()) +
    '; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=' + Math.floor(TOKEN_TTL / 1000));
  res.json({ ok: true });
});

// فحص سريع إن السيرفر والداتابيز شغالين
app.get('/api/health', async (req, res) => {
  try{
    await pool.query('SELECT 1');
    res.json({ ok: true, db: 'connected' });
  }catch(e){
    res.status(500).json({ ok: false, db: 'error', error: e.message });
  }
});

// كل الأصناف
app.get('/api/items', async (req, res) => {
  try{
    const r = await pool.query(`SELECT * FROM items ORDER BY created_at DESC`);
    res.json({ items: r.rows.map(rowToItem), everHadData: await everHadData() });
  }catch(e){
    console.error(e);
    res.status(500).json({ error: 'مش قادر أقرا الأصناف من الداتابيز' });
  }
});

// إضافة صنف أو تعديله (نفس الأمر: لو الـ id موجود بيتحدّث)
app.put('/api/items/:id', needAdmin, async (req, res) => {
  try{
    const it = { ...req.body, id: req.params.id };
    if(!String(it.name || '').trim()) return res.status(400).json({ error: 'اسم الصنف مطلوب' });
    const r = await pool.query(UPSERT_SQL, itemValues(it));
    await markHadData();
    res.json({ item: rowToItem(r.rows[0]) });
  }catch(e){
    console.error(e);
    res.status(500).json({ error: 'مش قادر أحفظ الصنف' });
  }
});

// حذف صنف
app.delete('/api/items/:id', needAdmin, async (req, res) => {
  try{
    await pool.query(`DELETE FROM items WHERE id = $1`, [req.params.id]);
    res.json({ ok: true });
  }catch(e){
    console.error(e);
    res.status(500).json({ error: 'مش قادر أحذف الصنف' });
  }
});

// رفع مجموعة أصناف مرة واحدة (استيراد إكسيل أو استرجاع نسخة احتياطية)
// replace = true يعني نمسح القديم ونحط الجديد، false يعني نضيف جنب القديم.
app.post('/api/items/bulk', needAdmin, async (req, res) => {
  const items = Array.isArray(req.body && req.body.items) ? req.body.items : null;
  if(!items) return res.status(400).json({ error: 'مفيش أصناف في الطلب' });
  const replace = !!(req.body && req.body.replace);

  const client = await pool.connect();   // اتصال واحد للعملية كلها
  try{
    await client.query('BEGIN');         // كله ينجح أو كله يرجع زي ما كان
    if(replace) await client.query('DELETE FROM items');
    for(const it of items){
      if(!it || !String(it.name || '').trim()) continue;
      await client.query(UPSERT_SQL, itemValues(it));
    }
    await client.query('COMMIT');
    await markHadData();
    const r = await pool.query(`SELECT * FROM items ORDER BY created_at DESC`);
    res.json({ items: r.rows.map(rowToItem) });
  }catch(e){
    await client.query('ROLLBACK');
    console.error(e);
    res.status(500).json({ error: 'مش قادر أرفع الأصناف' });
  }finally{
    client.release();
  }
});

/* ---------- ٥) ملفات الواجهة ---------- */

app.use(express.static(path.join(__dirname, 'public'), { maxAge: '1h' }));

// أي لينك تاني -> الصفحة الرئيسية
app.get('*', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

/* ---------- ٦) تشغيل السيرفر ---------- */

const PORT = process.env.PORT || 3000;

async function start(){
  try{
    await initDb();
    console.log('الداتابيز جاهزة');
  }catch(e){
    // لو الداتابيز مش متاحة، السيرفر بيقوم برضه عشان الصفحة تفتح
    // وتقول للمستخدم إن فيه مشكلة بدل ما اللينك يبقى ميت.
    console.error('مشكلة في تجهيز الداتابيز:', e.message);
  }
  app.listen(PORT, () => console.log('السيرفر شغال على البورت ' + PORT));
}

start();
