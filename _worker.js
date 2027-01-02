/* ============================================================
   _worker.js — الجزء اللي بيشتغل على السيرفر (Cloudflare Pages)
   ============================================================
   إيه اللي بيعمله الملف ده؟
   1) بيقدّم ملفات الواجهة اللي في نفس الفولدر (index.html و app.js و style.css).
   2) بيفتح الـ API تحت /api — ده اللي الواجهة بتكلمه:
      تجيب الأصناف، تضيف، تعدّل، تحذف، ترفع مجموعة أصناف مرة واحدة.
   3) بيكلم قاعدة البيانات (Postgres على Neon) عن طريق عنوانها الـ HTTP.

   مكتوب بإيه؟ JavaScript بتشتغل على Cloudflare Workers.
   الداتابيز إيه؟ Postgres (مستضافة على Neon، خطة مجانية).
   ملاحظة: رابط الداتابيز بييجي من متغير بيئة اسمه DATABASE_URL
   (محفوظ في إعدادات المشروع على Cloudflare، مش في الكود).
   ============================================================ */

/* ---------- ١) الاتصال بقاعدة البيانات ---------- */

// بنجيب رابط الداتابيز من متغيرات البيئة. الأسماء المحتملة كلها،
// وأي قيمة بتبدأ بـ postgres:// تعتبر هي الرابط.
function connectionString(env){
  const names = ['DATABASE_URL','NEON_DATABASE_URL','POSTGRES_URL','DATABASE'];
  for(const n of names){ if(env && typeof env[n] === 'string' && /^postgres(ql)?:\/\//.test(env[n])) return env[n]; }
  if(env){
    for(const k of Object.keys(env)){
      const v = env[k];
      if(typeof v === 'string' && /^postgres(ql)?:\/\//.test(v)) return v;
    }
    // لو الرابط مربوط عن طريق Hyperdrive
    if(env.HYPERDRIVE && typeof env.HYPERDRIVE.connectionString === 'string') return env.HYPERDRIVE.connectionString;
  }
  return '';
}

// أمر واحد على الداتابيز. Neon بيقبل الأوامر على /sql عن طريق HTTP،
// فمش محتاجين مكتبة ولا اتصال TCP.
async function sql(env, query, params){
  const cs = connectionString(env);
  if(!cs) throw new Error('رابط الداتابيز مش موجود في إعدادات المشروع');
  const host = new URL(cs).host;
  const res = await fetch('https://' + host + '/sql', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Neon-Connection-String': cs
    },
    body: JSON.stringify({ query: query, params: params || [] })
  });
  const text = await res.text();
  let data = null;
  try{ data = JSON.parse(text); }catch(e){}
  if(!res.ok){
    const msg = (data && (data.message || data.error)) || ('الداتابيز رفضت الطلب (' + res.status + ')');
    throw new Error(msg);
  }
  return data || { rows: [] };
}

/* ---------- ٢) شكل الصنف بين الداتابيز والشاشة ---------- */

// الداتابيز بتستخدم أسماء بأندر سكور (sell_carton)، والواجهة بتستخدم camelCase
// (sellCarton). الدالة دي بتحوّل من صف في الداتابيز لصنف للواجهة.

// سجل الأسعار (history) محفوظ في عمود من نوع jsonb — ساعات بيرجع كلام وساعات كائن
function parseHistory(v){
  if(Array.isArray(v)) return v;
  if(typeof v === 'string'){ try{ const a = JSON.parse(v); return Array.isArray(a) ? a : []; }catch(e){ return []; } }
  return [];
}

function rowToItem(r){
  return {
    id: r.id,
    name: r.name,
    company: r.company || '',
    pack: r.pack === null || r.pack === undefined ? null : Number(r.pack),
    buyCarton: r.buy_carton === null || r.buy_carton === undefined ? null : Number(r.buy_carton),
    buyPiece: r.buy_piece === null || r.buy_piece === undefined ? null : Number(r.buy_piece),
    sellCarton: r.sell_carton === null || r.sell_carton === undefined ? null : Number(r.sell_carton),
    sellPiece: r.sell_piece === null || r.sell_piece === undefined ? null : Number(r.sell_piece),
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
    history: parseHistory(r.history)
  };
}

/* ---------- ٣) تجهيز الجداول أول مرة ---------- */

// لو الجداول مش موجودة بنعملها. بيتشغّل مرة واحدة في كل نسخة من السيرفر.
let schemaReady = null;
function ensureSchema(env){
  if(!schemaReady){
    schemaReady = (async () => {
      await sql(env, `CREATE TABLE IF NOT EXISTS items (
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
      )`);
      await sql(env, `CREATE TABLE IF NOT EXISTS app_meta (
        key text PRIMARY KEY,
        value text NOT NULL
      )`);
    })().catch(e => { schemaReady = null; throw e; });
  }
  return schemaReady;
}

// بنعلّم إن الداتابيز كان فيها بيانات قبل كده (عشان البرنامج ما يرجعش
// يحط الأصناف الأساسية لو الجدول فضى بسبب حذف).
async function markHadData(env){
  await sql(env, `INSERT INTO app_meta (key, value) VALUES ('had_data', '1')
                  ON CONFLICT (key) DO UPDATE SET value = '1'`);
}

async function everHadData(env){
  const r = await sql(env, `SELECT value FROM app_meta WHERE key = 'had_data'`);
  return (r.rows || []).length > 0;
}

// كل الأصناف — بنستخدمها بعد أي تعديل عشان نرجّع الشكل النهائي
async function allItems(env){
  const r = await sql(env, `SELECT * FROM items ORDER BY created_at DESC`);
  return (r.rows || []).map(rowToItem);
}

/* ---------- ٤) الـ API ---------- */

// رد JSON موحّد
function json(body, status){
  return new Response(JSON.stringify(body), {
    status: status || 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff'
    }
  });
}

// حفظ صنف أو تعديله (نفس الأمر: لو الـ id موجود بيتحدّث)
const UPSERT_ITEM = `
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

function numOrNull(v){
  return (v === null || v === undefined || v === '' || isNaN(Number(v))) ? null : Number(v);
}

function itemParams(it){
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

async function handleApi(request, env, url){
  const path = url.pathname;
  const method = request.method.toUpperCase();

  try{
    await ensureSchema(env);

    // فحص سريع إن السيرفر والداتابيز شغالين
    if(path === '/api/health' && method === 'GET'){
      await sql(env, 'SELECT 1');
      return json({ ok:true, db:'connected' });
    }

    // كل الأصناف
    if(path === '/api/items' && method === 'GET'){
      return json({ items: await allItems(env), everHadData: await everHadData(env) });
    }

    // رفع مجموعة أصناف مرة واحدة (استيراد إكسيل أو استرجاع نسخة احتياطية)
    // replace = true يعني نمسح القديم ونحط الجديد، false يعني نضيف جنب القديم.
    if(path === '/api/items/bulk' && method === 'POST'){
      const body = await request.json().catch(() => null);
      const items = Array.isArray(body && body.items) ? body.items : null;
      if(!items) return json({ error:'مفيش أصناف في الطلب' }, 400);
      const replace = !!(body && body.replace);

      const clean = items.filter(it => it && String(it.name || '').trim());
      if(replace) await sql(env, 'DELETE FROM items');

      if(clean.length){
        // بنحوّل الأصناف لكائن JSON واحد وبندخّله بأمر واحد (أسرع وأضمن)
        const payload = clean.map(it => ({
          id: String(it.id),
          name: String(it.name || '').trim(),
          company: String(it.company || '').trim(),
          pack: numOrNull(it.pack),
          buy_carton: numOrNull(it.buyCarton),
          buy_piece: numOrNull(it.buyPiece),
          sell_carton: numOrNull(it.sellCarton),
          sell_piece: numOrNull(it.sellPiece),
          created_at: Number(it.createdAt) || Date.now(),
          updated_at: Number(it.updatedAt) || Date.now(),
          history: Array.isArray(it.history) ? it.history : []
        }));
        await sql(env, `
          INSERT INTO items
            (id, name, company, pack, buy_carton, buy_piece, sell_carton, sell_piece, created_at, updated_at, history)
          SELECT x.id, x.name, x.company, x.pack, x.buy_carton, x.buy_piece, x.sell_carton, x.sell_piece,
                 x.created_at, x.updated_at, COALESCE(x.history, '[]'::jsonb)
          FROM jsonb_to_recordset($1::jsonb) AS x(
            id text, name text, company text, pack double precision,
            buy_carton double precision, buy_piece double precision,
            sell_carton double precision, sell_piece double precision,
            created_at bigint, updated_at bigint, history jsonb
          )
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
        `, [JSON.stringify(payload)]);
      }

      await markHadData(env);
      return json({ items: await allItems(env) });
    }

    // /api/items/<id> — إضافة أو تعديل أو حذف صنف واحد
    const m = path.match(/^\/api\/items\/(.+)$/);
    if(m){
      const id = decodeURIComponent(m[1]);

      if(method === 'PUT' || method === 'POST'){
        const body = await request.json().catch(() => ({}));
        const it = Object.assign({}, body, { id: id });
        if(!String(it.name || '').trim()) return json({ error:'اسم الصنف مطلوب' }, 400);
        const r = await sql(env, UPSERT_ITEM, itemParams(it));
        await markHadData(env);
        return json({ item: rowToItem(r.rows[0]) });
      }

      if(method === 'DELETE'){
        await sql(env, 'DELETE FROM items WHERE id = $1', [id]);
        return json({ ok:true });
      }
    }

    return json({ error:'مش موجود' }, 404);
  }catch(e){
    console.error(e);
    if(path === '/api/health') return json({ ok:false, db:'error', error: e.message }, 500);
    if(path === '/api/items' && method === 'GET') return json({ error:'مش قادر أقرا الأصناف من الداتابيز' }, 500);
    if(method === 'DELETE') return json({ error:'مش قادر أحذف الصنف' }, 500);
    if(path === '/api/items/bulk') return json({ error:'مش قادر أرفع الأصناف' }, 500);
    return json({ error:'مش قادر أحفظ الصنف' }, 500);
  }
}

/* ---------- ٥) الملفات والطلبات ---------- */

export default {
  async fetch(request, env){
    const url = new URL(request.url);

    // ملف السيرفر نفسه مش بيتقدّم للزوار
    if(url.pathname === '/_worker.js') return new Response('Not found', { status: 404 });

    // كل حاجة تحت /api بتروح للـ API
    if(url.pathname === '/api' || url.pathname.startsWith('/api/')){
      return handleApi(request, env, url);
    }

    // غير كده: ملف من ملفات الواجهة
    const res = await env.ASSETS.fetch(request);
    if(res.status !== 404) return res;

    // أي لينك مش موجود -> الصفحة الرئيسية
    return env.ASSETS.fetch(new URL('/index.html', url).toString(), { method:'GET' });
  }
};
