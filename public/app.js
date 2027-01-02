/* ============================================================
   جدول أسعار جملة أونلاين — البرمجة (app.js)
   ============================================================
   إيه اللي بيحصل في الملف ده؟
   1) البيانات: بتتخزن في قاعدة بيانات (Postgres على Neon) عن طريق السيرفر.
      يعني مفيش حاجة على المتصفح — نفس الأصناف على أي موبايل أو كمبيوتر.
   2) الشاشة: عرض الأصناف + البحث + الشركات.
   3) الحسابات: ربح الكرتونة والقطعة ونسبة الربح.
   4) الإضافة والتعديل والحذف.
   5) إكسيل: تصدير واستيراد ملف .xlsx.
   6) المشاركة: سكرين شوت / القائمة / صنف واحد (Web Share API).
   7) سجل الأسعار: كل تغيير في الأسعار أو عدد الوحدات بيتسجل بالتاريخ،
      وتقدر ترجّع أي قيمة قديمة بضغطة.
   ============================================================ */

/* ---------- ١) البيانات والتخزين ---------- */

// مفاتيح النسخة القديمة اللي كانت بتحفظ على المتصفح (localStorage).
// بنستخدمها مرة واحدة بس، عشان ننقل بيانات محمود اللي على المتصفح للسيرفر
// بدل ما تضيع.
const LOCAL_KEY_V2 = 'gumla_prices_v2';
const LOCAL_KEY_V1 = 'gumla_prices_v1';

// الأصناف اللي بدأنا بيها من صورة القائمة اللي بعتها محمود.
// ملاحظة مهمة: أسعار الشراء في الصورة مش واضحة، فسايبينها فاضية (null)
// لحد ما تتأكد. البرنامج بيحسب الربح بس لما سعر الشراء موجود.
const SEED_ITEMS = [
  { name:'عبوة بسمة ملون فاخر ٥٠ جم', company:'', pack:null, buyCarton:null, buyPiece:null, sellCarton:230, sellPiece:52 },
  { name:'عبوة بسمة ملون بالتقليد ٥٠ جم', company:'', pack:null, buyCarton:null, buyPiece:null, sellCarton:260, sellPiece:50 },
  { name:'عبوة بسمة الأسمر ٥٠ جم', company:'', pack:null, buyCarton:null, buyPiece:null, sellCarton:940, sellPiece:94 },
  { name:'عبوة بسمة زيرو ٥٠ جم', company:'', pack:null, buyCarton:null, buyPiece:null, sellCarton:861, sellPiece:48 },
  { name:'عبوة بسمة غزارة ٥٠ جم', company:'', pack:null, buyCarton:null, buyPiece:null, sellCarton:670, sellPiece:35 }
];

// حالة التطبيق (كل حاجة بتتحكم في الشاشة)
const state = {
  items: [],          // الأصناف
  query: '',          // كلمة البحث
  company: 'all',     // الشركة المختارة
  sort: 'company',    // الترتيب
  sheetSel: [],       // الأصناف المختارة في «ورقة أصناف» (معرّفات)
  sheetQuery: '',     // البحث جوه شاشة الورقة
  paperCols: { company:true, pack:true, carton:true, piece:true }   // أعمدة الورقة
};

// مفتاح حفظ اختيار الورقة على الجهاز (عشان ما يتلخبطش كل مرة يفتح)
const SHEET_KEY = 'gumla_sheet_v1';

/* ====== الاتصال بالسيرفر ====== */
// التطبيق بقى ليه سيرفر (Node.js) وقاعدة بيانات (Postgres على Neon).
// المتصفح مبقاش بيحفظ حاجة: كل إضافة أو تعديل أو حذف بيروح للسيرفر،
// والسيرفر بيحفظه في الداتابيز. عشان كده نفس الأصناف بتظهر على أي جهاز.

// عنوان الـ API — نفس السيرفر اللي فاتح منه التطبيق، وجنبه /api
const API_BASE = '/api';

// دالة واحدة بنكلم بيها السيرفر. بترجّع الرد، ولو فيه مشكلة بترمي رسالة فيها السبب.
async function api(path, options){
  const opts = {
    headers: { 'Content-Type': 'application/json' },
    ...(options || {})
  };
  const res = await fetch(API_BASE + path, opts);
  if(!res.ok){
    let msg = 'السيرفر رفض الطلب (' + res.status + ')';
    try{ const j = await res.json(); if(j && j.error) msg = j.error; }catch(e){}
    throw new Error(msg);
  }
  return res.json();
}

// بنقرا بيانات النسخة القديمة من المتصفح (لو موجودة) عشان نرفعها للسيرفر
function readLocalBackup(){
  try{
    const raw = localStorage.getItem(LOCAL_KEY_V2) || localStorage.getItem(LOCAL_KEY_V1);
    if(!raw) return [];
    const data = JSON.parse(raw);
    const items = Array.isArray(data) ? data : (data.items || []);
    return items.map(it => {
      const { section, ...rest } = it;   // «القسم» اتشال من التطبيق نهائي
      return {
        ...rest,
        createdAt: rest.createdAt || Date.now(),
        updatedAt: rest.updatedAt || rest.createdAt || Date.now(),
        history: Array.isArray(rest.history) ? rest.history : []
      };
    });
  }catch(e){ return []; }
}

// رفع مجموعة أصناف مرة واحدة (استيراد إكسيل / استرجاع نسخة احتياطية / أول تشغيل)
async function apiBulk(items, replace){
  const data = await api('/items/bulk', { method:'POST', body: JSON.stringify({ items, replace: !!replace }) });
  return data.items;
}

// حفظ صنف واحد على السيرفر (إضافة أو تعديل)
async function apiSaveItem(it){
  const data = await api('/items/' + encodeURIComponent(it.id), { method:'PUT', body: JSON.stringify(it) });
  return data.item;
}

// حذف صنف من السيرفر
async function apiDeleteItem(id){
  await api('/items/' + encodeURIComponent(id), { method:'DELETE' });
}

// لو النت قطع أو السيرفر وقع: بنقول للمستخدم، وبنجيب البيانات من السيرفر
// تاني عشان الشاشة ترجع للحقيقة المحفوظة فعلًا (مش لحاجة اتخيلناها).
async function recoverFromError(e){
  console.error(e);
  toast('مش قادر أحفظ على السيرفر — اتأكد من النت وجرّب تاني');
  try{ await loadData(); renderAll(); }catch(err){ console.error(err); }
}

// هل البيانات اتحملت قبل كده؟ (عشان «أول تشغيل» يحصل مرة واحدة بس)
let loadedOnce = false;

// قراءة الأصناف من السيرفر
async function loadData(){
  const data = await api('/items');
  state.items = data.items || [];
  // أول تشغيل = الداتابيز فاضية وعمرها ما كان فيها حاجة
  if(!state.items.length && !data.everHadData && !loadedOnce){
    await firstRun();
  }
  loadedOnce = true;
}

// أول تشغيل على قاعدة بيانات فاضية
async function firstRun(){
  // ١) لو المتصفح عنده بيانات من النسخة القديمة، بنسأله يرفعها للسيرفر
  const local = readLocalBackup();
  if(local.length){
    const up = confirm('لقيت ' + local.length + ' صنف محفوظين على المتصفح من النسخة القديمة.\n\nموافق = أرفعهم للسيرفر دلوقتي\nإلغاء = أبدأ بالأصناف الأساسية');
    if(up){
      state.items = await apiBulk(local, true);
      toast('تم رفع ' + state.items.length + ' صنف للسيرفر');
      return;
    }
  }
  // ٢) مفيش حاجة: نبدأ بالأصناف الأساسية زي الأول
  const now = Date.now();
  const seeds = SEED_ITEMS.map(it => ({ id: uid(), createdAt: now, updatedAt: now, history: [], ...it }));
  state.items = await apiBulk(seeds, true);
}

/* ---------- أدوات صغيرة ---------- */

// رقم عشوائي بسيط لكل صنف (معرّف)
function uid(){
  return 'i' + Date.now().toString(36) + Math.random().toString(36).slice(2,7);
}

// تنسيق الأرقام: ١٢٣٤.٥ -> 1,234.5
function fmt(n){
  if(n === null || n === undefined || n === '' || isNaN(n)) return '—';
  const v = Number(n);
  const s = v.toLocaleString('en-US', { maximumFractionDigits: 2 });
  return s;
}

// تاريخ ووقت مقروء بالعربي: ٢٧/١٢/٢٠٢٦ - ٠٨:٣٤ م
// (بنكتبه بإيدينا بدل toLocaleString عشان الأرقام والترتيب يطلعوا نضيفين في RTL)
function fmtDate(ts){
  if(!ts) return '—';
  const d = new Date(ts);
  if(isNaN(d.getTime())) return '—';
  const ar = str => String(str).replace(/[0-9]/g, x => '٠١٢٣٤٥٦٧٨٩'[x]);
  const pad = n => String(n).padStart(2, '0');
  const date = ar(pad(d.getDate()) + '/' + pad(d.getMonth() + 1) + '/' + d.getFullYear());
  const h24 = d.getHours();
  const time = ar(pad(h24 % 12 || 12) + ':' + pad(d.getMinutes())) + (h24 < 12 ? ' ص' : ' م');
  return date + ' - ' + time;
}

// الحقول اللي بنسجّل تغييراتها في سجل الأسعار (الأسعار الأربعة + عدد الوحدات)
const PRICE_FIELDS = [
  { key:'pack',      label:'عدد الوحدات داخل الكرتونة' },
  { key:'buyCarton', label:'سعر الكرتونة (شراء)' },
  { key:'buyPiece',  label:'سعر القطعة (شراء)' },
  { key:'sellCarton',label:'سعر البيع الكلي (الكرتونة)' },
  { key:'sellPiece', label:'سعر البيع الجزئي (الكيس)' }
];
function fieldLabel(key){
  const f = PRICE_FIELDS.find(x => x.key === key);
  return f ? f.label : key;
}

// تحويل خانة فاضية لـ null ورقم لنumber
function num(v){
  if(v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return isNaN(n) ? null : n;
}

// تنظيف النص العربي للبحث (شيل التشكيل وتوحيد الحروف)
function norm(t){
  return String(t || '')
    .replace(/[\u064B-\u0652\u0670\u0640]/g, '')  // التشكيل والتطويل
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d))  // أرقام عربية -> إنجليزية
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

// حساب أرباح صنف واحد
function calc(it){
  const pack = num(it.pack);
  const buyC = num(it.buyCarton), buyP = num(it.buyPiece);
  const sellC = num(it.sellCarton), sellP = num(it.sellPiece);

  const cartonProfit = (buyC !== null && sellC !== null) ? (sellC - buyC) : null;
  const pieceProfit  = (buyP !== null && sellP !== null) ? (sellP - buyP) : null;
  const margin = (cartonProfit !== null && sellC) ? (cartonProfit / sellC * 100) : null;
  // ربح الكرتونة لو اتباعت قطع (محتاج عدد الوحدات + ربح القطعة)
  const cartonAsPieces = (pack && pieceProfit !== null) ? pack * pieceProfit : null;
  // لو مفيش سعر شراء للكرتونة بس فيه عدد الوحدات وسعر شراء القطعة، نقدر نحسبها
  const buyCartonFromPiece = (buyC === null && pack && buyP !== null) ? pack * buyP : null;
  const cartonProfitAlt = (buyCartonFromPiece !== null && sellC !== null) ? (sellC - buyCartonFromPiece) : null;

  return { pack, buyC, buyP, sellC, sellP, cartonProfit, pieceProfit, margin, cartonAsPieces, cartonProfitAlt };
}

// إجمالي الأرباح لكل الأصناف
function totals(){
  let carton = 0, piece = 0, sellSum = 0, profitSum = 0, missing = 0, counted = 0;
  state.items.forEach(it => {
    const c = calc(it);
    if(c.cartonProfit !== null){ carton += c.cartonProfit; profitSum += c.cartonProfit; sellSum += c.sellC; counted++; }
    if(c.pieceProfit !== null){ piece += c.pieceProfit; }
    if(c.cartonProfit === null && c.pieceProfit === null) missing++;
  });
  const margin = sellSum > 0 ? (profitSum / sellSum * 100) : null;
  return { carton, piece, margin, missing, counted };
}

/* ---------- ٢) الشاشة ---------- */

const $ = sel => document.querySelector(sel);
const $$ = sel => Array.from(document.querySelectorAll(sel));

// عرض الأرقام اللي فوق (عدد الأصناف + الأرباح)
function renderKpis(){
  const t = totals();
  $('#kpiItems').textContent = state.items.length;
  // خانة «آخر تعديل»: أحدث تعديل أو إضافة حصلت على أي صنف
  const lastTs = state.items.reduce((m, it) => Math.max(m, it.updatedAt || 0, it.createdAt || 0), 0);
  const lastEl = $('#lastEdit');
  if(lastEl) lastEl.textContent = 'آخر تعديل: ' + (lastTs ? fmtDate(lastTs) : '—');
  $('#kpiProfit').textContent = fmt(t.carton);
  $('#kpiPieceProfit').textContent = fmt(t.piece);
  $('#kpiMargin').textContent = t.margin === null ? '—' : fmt(Math.round(t.margin)) + '٪';
}

// أزرار الأقسام
function renderChips(){
  // صف الشركات
  const companies = [...new Set(state.items.map(i => (i.company || '').trim()).filter(Boolean))];
  $('#companyChips').innerHTML = ['all', ...companies].map(c => {
    const label = c === 'all' ? 'كل الشركات' : c;
    const active = state.company === c ? ' is-active' : '';
    return `<button class="chip chip-company${active}" data-company="${escapeAttr(c)}">${escapeHtml(label)}</button>`;
  }).join('');

  // زر «صنف في الشركة» بيظهر بس لما يكون فيه شركة مختارة
  const addBtn = $('#btnAddToCompany');
  if(addBtn){
    addBtn.hidden = state.company === 'all';
    if(state.company !== 'all') addBtn.textContent = '＋ صنف في ' + state.company;
  }

  // ملاحظة: فلتر الأقسام اتشال بناءً على طلب محمود — البحث والشركات بس.
}

// تصفية حسب البحث والشركة
function visibleItems(){
  const q = norm(state.query);
  let list = state.items.filter(it => {
    if(state.company !== 'all' && (it.company || '').trim() !== state.company) return false;
    if(!q) return true;
    return norm(it.name).includes(q) || norm(it.company).includes(q);
  });

  const profitOf = it => { const c = calc(it); return c.cartonProfit === null ? -Infinity : c.cartonProfit; };
  if(state.sort === 'name') list.sort((a,b) => String(a.name).localeCompare(String(b.name), 'ar'));
  else if(state.sort === 'profit') list.sort((a,b) => profitOf(b) - profitOf(a));
  else if(state.sort === 'new') list.sort((a,b) => (b.createdAt||0) - (a.createdAt||0));
  else list.sort((a,b) => String(a.company||'').localeCompare(String(b.company||''), 'ar'));
  return list;
}

// كارت صنف واحد في الجدول
function itemCard(it){
  const c = calc(it);
  const packTxt = c.pack ? `${c.pack} / كرتونة` : 'عدد الوحدات: —';
  const profitPill = c.cartonProfit === null
    ? `<span class="pill none">سجّل سعر الشراء عشان يظهر الربح</span>`
    : `<span class="pill ${c.cartonProfit >= 0 ? 'good' : 'bad'}">ربح الكرتونة ${fmt(c.cartonProfit)}</span>`;
  const piecePill = c.pieceProfit === null
    ? ''
    : `<span class="pill ${c.pieceProfit >= 0 ? 'good' : 'bad'}">ربح القطعة ${fmt(c.pieceProfit)}</span>`;
  const marginPill = c.margin === null ? '' : `<span class="pill">النسبة ${fmt(Math.round(c.margin))}٪</span>`;

  return `
  <article class="card" data-id="${it.id}">
    <div class="card-top">
      <div class="card-name">${escapeHtml(it.name)}</div>
      <div class="card-pack">${escapeHtml(packTxt)}</div>
    </div>
    <div class="card-company">🏢 ${escapeHtml(it.company || 'بدون شركة')}</div>
    <div class="card-meta">
      <span>📅 أضيف: ${fmtDate(it.createdAt)}${it.updatedAt && it.createdAt && it.updatedAt > it.createdAt ? ' · ✏️ آخر تعديل: ' + fmtDate(it.updatedAt) : ''}</span>
      <button class="meta-btn" data-history="${it.id}">السجل${(it.history||[]).length ? ' (' + (it.history||[]).length + ')' : ''}</button>
    </div>
    <div class="prices">
      <div class="price-box buy">
        <div class="pb-title">شراء</div>
        <div class="pb-row"><span>كرتونة</span><b>${fmt(c.buyC)}</b></div>
        <div class="pb-row"><span>قطعة</span><b>${fmt(c.buyP)}</b></div>
      </div>
      <div class="price-box sell">
        <div class="pb-title">بيع</div>
        <div class="pb-row"><span>كلي (كرتونة)</span><b>${fmt(c.sellC)}</b></div>
        <div class="pb-row"><span>جزئي (كيس)</span><b>${fmt(c.sellP)}</b></div>
      </div>
    </div>
    <div class="profit-line">${profitPill}${piecePill}${marginPill}</div>
    <div class="card-actions">
      <button class="primary" data-edit="${it.id}">تعديل</button>
      <button data-share-item="${it.id}">مشاركة</button>
      <button class="danger" data-del="${it.id}">حذف</button>
    </div>
  </article>`;
}

// عرض الجدول
function renderList(){
  const list = visibleItems();
  const wrap = $('#listWrap');
  $('#listCount').textContent = `${list.length} صنف`;
  $('#emptyState').hidden = state.items.length > 0;

  if(!list.length){
    wrap.innerHTML = state.items.length
      ? `<div class="empty"><div class="empty-icon">🔍</div><h2>مفيش نتيجة</h2><p>جرّب كلمة تانية في البحث.</p></div>`
      : '';
    return;
  }

  // لو الترتيب بالشركة: نعرض عنوان لكل شركة
  if(state.sort === 'company'){
    const groups = new Map();
    list.forEach(it => {
      const key = (it.company || 'بدون شركة').trim() || 'بدون شركة';
      if(!groups.has(key)) groups.set(key, []);
      groups.get(key).push(it);
    });
    wrap.innerHTML = Array.from(groups.entries()).map(([comp, items]) =>
      `<div class="section-head">🏢 ${escapeHtml(comp)} <span class="section-count">${items.length}</span></div>` + items.map(itemCard).join('')
    ).join('');
  }else{
    wrap.innerHTML = list.map(itemCard).join('');
  }
}

// شاشة الأرباح
function renderProfit(){
  const t = totals();
  $('#profitCarton').textContent = fmt(t.carton);
  $('#profitPiece').textContent = fmt(t.piece);
  $('#profitMargin').textContent = t.margin === null ? '—' : fmt(Math.round(t.margin)) + '٪';

  // ربح الكرتونة لو اتباعت قطع
  let asPieces = 0;
  state.items.forEach(it => { const c = calc(it); if(c.cartonAsPieces !== null) asPieces += c.cartonAsPieces; });
  $('#profitCartonAsPieces').textContent = fmt(asPieces);

  const warn = $('#profitWarning');
  if(t.missing > 0){
    warn.hidden = false;
    warn.innerHTML = `في <b>${t.missing}</b> صنف ناقص سعر الشراء، فمش داخلين في حساب الربح. اضغط على الصنف وكمّل سعر الشراء.`;
  }else{
    warn.hidden = true;
  }

  $('#profitList').innerHTML = state.items.map(it => {
    const c = calc(it);
    const carton = c.cartonProfit === null ? '—' : fmt(c.cartonProfit);
    const piece = c.pieceProfit === null ? '—' : fmt(c.pieceProfit);
    const m = c.margin === null ? '—' : fmt(Math.round(c.margin)) + '٪';
    return `
    <article class="card">
      <div class="card-top">
        <div class="card-name">${escapeHtml(it.name)}</div>
        <div class="card-pack">${c.pack ? c.pack + ' / كرتونة' : '—'}</div>
      </div>
      <div class="profit-line">
        <span class="pill ${c.cartonProfit !== null && c.cartonProfit < 0 ? 'bad' : c.cartonProfit === null ? 'none' : 'good'}">ربح الكرتونة ${carton}</span>
        <span class="pill">ربح القطعة ${piece}</span>
        <span class="pill">النسبة ${m}</span>
      </div>
    </article>`;
  }).join('');
}

// رسم كل حاجة
function renderAll(){
  renderChips();
  renderList();
  renderProfit();
  renderCompanies();
  renderKpis();
  fillLists();
  renderSheetPicker();
}

// قوائم الاختيار في النماذج (الشركات)
function fillLists(){
  // الشركات في قائمة الاختيار
  const comps = [...new Set(state.items.map(i => (i.company||'').trim()).filter(Boolean))];
  $('#companiesDatalist').innerHTML = comps.map(c => `<option value="${escapeAttr(c)}"></option>`).join('');

  // قائمة «تصدير شركة واحدة»
  const sel = $('#exportCompany');
  const current = sel.value;
  sel.innerHTML = '<option value="all">كل الشركات</option>' +
    comps.map(c => `<option value="${escapeAttr(c)}">${escapeHtml(c)}</option>`).join('');
  sel.value = comps.includes(current) || current === 'all' ? current : 'all';
}

// شاشة الشركات: عدد الأصناف وربح كل شركة
function renderCompanies(){
  const map = new Map();
  state.items.forEach(it => {
    const key = (it.company || 'بدون شركة').trim() || 'بدون شركة';
    const c = calc(it);
    if(!map.has(key)) map.set(key, { name:key, count:0, carton:0, piece:0, sell:0, missing:0 });
    const g = map.get(key);
    g.count++;
    if(c.cartonProfit !== null){ g.carton += c.cartonProfit; g.sell += c.sellC; }
    if(c.pieceProfit !== null){ g.piece += c.pieceProfit; }
    if(c.cartonProfit === null && c.pieceProfit === null) g.missing++;
  });

  const rows = Array.from(map.values()).sort((a,b) => b.count - a.count);
  $('#companiesEmpty').hidden = rows.length > 0;
  $('#companiesList').innerHTML = rows.map(g => {
    const margin = g.sell > 0 ? Math.round(g.carton / g.sell * 100) : null;
    return `
    <article class="card" data-company-card="${escapeAttr(g.name)}">
      <div class="card-top">
        <div class="card-name">🏢 ${escapeHtml(g.name)}</div>
        <div class="card-pack">${g.count} صنف</div>
      </div>
      <div class="profit-line">
        <span class="pill ${g.carton > 0 ? 'good' : ''}">ربح الكرتونة ${fmt(g.carton)}</span>
        <span class="pill">ربح القطعة ${fmt(g.piece)}</span>
        ${margin === null ? '' : `<span class="pill">النسبة ${margin}٪</span>`}
        ${g.missing ? `<span class="pill none">${g.missing} ناقص شراء</span>` : ''}
      </div>
    </article>`;
  }).join('');
}

/* ---------- أدوات حماية النص ---------- */
function escapeHtml(s){
  return String(s == null ? '' : s)
    .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
    .replace(/"/g,'&quot;').replace(/'/g,'&#39;');
}
function escapeAttr(s){ return escapeHtml(s); }

/* ---------- ٣) الأرباح في نموذج الإضافة (معاينة فورية) ---------- */
function updateLivePreview(){
  const it = {
    pack: $('#f-pack').value,
    buyCarton: $('#f-buyCarton').value,
    buyPiece: $('#f-buyPiece').value,
    sellCarton: $('#f-sellCarton').value,
    sellPiece: $('#f-sellPiece').value
  };
  const c = calc(it);
  const parts = [];
  if(c.cartonProfit !== null) parts.push(`ربح الكرتونة: <b>${fmt(c.cartonProfit)}</b>`);
  if(c.pieceProfit !== null) parts.push(`ربح القطعة: <b>${fmt(c.pieceProfit)}</b>`);
  if(c.margin !== null) parts.push(`نسبة الربح: <b>${fmt(Math.round(c.margin))}٪</b>`);
  if(c.cartonAsPieces !== null) parts.push(`لو الكرتونة اتباعت قطع: <b>${fmt(c.cartonAsPieces)}</b>`);
  $('#livePreview').innerHTML = parts.length ? parts.join(' · ') : 'اكتب أسعار الشراء والبيع عشان يظهر الربح هنا.';
}

/* ---------- ٣-ب) الربط الأوتوماتيك: سعر الكرتونة ↔ سعر القطعة ---------- */

// تقريب لخانتين عشريتين (عشان مفيش كسور غريبة زي 19.999999)
function round2(n){
  return String(Math.round(n * 100) / 100);
}

// الخانة اللي محمود بيكتب فيها هي اللي تتحكم، والتانية بتتحسب منها.
// changed = id الخانة اللي اتغيرت (#f-pack أو #f-buyCarton ... إلخ)
function autoLink(changed){
  const pack = num($('#f-pack').value);
  if(!pack || pack <= 0) return;   // من غير عدد وحدات مفيش حساب

  // مهم: الربط الأوتوماتيك بقى للشراء بس.
  // أسعار البيع (الكلي للكرتونة والجزئي للكيس) بقت بتتكتب بإيد المستخدم،
  // كل واحدة لوحدها، لأن سعر الكيس مش لازم يساوي الكرتونة ÷ عدد الوحدات.
  const cEl = $('#f-buyCarton'), pEl = $('#f-buyPiece');

  if(changed === '#f-buyCarton'){
    // كتب سعر شراء الكرتونة -> نحسب سعر شراء القطعة
    const c = num(cEl.value);
    pEl.value = (c === null) ? '' : round2(c / pack);
  }else if(changed === '#f-buyPiece'){
    // كتب سعر شراء القطعة -> نحسب سعر شراء الكرتونة
    const v = num(pEl.value);
    cEl.value = (v === null) ? '' : round2(v * pack);
  }else if(changed === '#f-pack'){
    // غيّر عدد الوحدات -> نعيد حساب سعر شراء القطعة من سعر الكرتونة لو موجود
    const c = num(cEl.value);
    if(c !== null) pEl.value = round2(c / pack);
  }
}

/* ---------- ٤) الإضافة والتعديل والحذف ---------- */

// فتح نافذة إضافة صنف جديد
function openAdd(){
  $('#sheetTitle').textContent = 'إضافة صنف';
  $('#itemForm').reset();
  $('#f-id').value = '';
  // لو هو واقف على شركة في الفلتر، الصنف الجديد يتحفظ تحتها على طول
  if(state.company && state.company !== 'all') $('#f-company').value = state.company;
  $('#btnDelete').hidden = true;
  $('#itemMeta').hidden = true;
  updateLivePreview();
  openSheet('#itemSheet');
  setTimeout(() => $('#f-name').focus(), 220);
}

// فتح نافذة تعديل صنف موجود
function openEdit(id){
  const it = state.items.find(i => i.id === id);
  if(!it) return;
  $('#sheetTitle').textContent = 'تعديل صنف';
  $('#f-id').value = it.id;
  $('#f-name').value = it.name || '';
  $('#f-company').value = it.company || '';
  $('#f-pack').value = it.pack ?? '';
  $('#f-buyCarton').value = it.buyCarton ?? '';
  $('#f-buyPiece').value = it.buyPiece ?? '';
  $('#f-sellCarton').value = it.sellCarton ?? '';
  $('#f-sellPiece').value = it.sellPiece ?? '';
  $('#btnDelete').hidden = false;
  // سطر التواريخ: تاريخ الإضافة وآخر تعديل
  const meta = $('#itemMeta');
  meta.hidden = false;
  meta.textContent = '📅 أضيف: ' + fmtDate(it.createdAt) +
    (it.updatedAt && it.updatedAt > (it.createdAt || 0) ? ' · ✏️ آخر تعديل: ' + fmtDate(it.updatedAt) : '') +
    ' · عدد التغييرات المسجلة: ' + (it.history || []).length;
  updateLivePreview();
  openSheet('#itemSheet');
}

// حفظ الصنف (جديد أو تعديل)
// حفظ الصنف (جديد أو تعديل). بنحفظ على السيرفر الأول، ولما ينجح بنحدّث الشاشة.
async function saveItem(e){
  e.preventDefault();
  const id = $('#f-id').value;
  const data = {
    name: $('#f-name').value.trim(),
    company: $('#f-company').value.trim(),
    pack: num($('#f-pack').value),
    buyCarton: num($('#f-buyCarton').value),
    buyPiece: num($('#f-buyPiece').value),
    sellCarton: num($('#f-sellCarton').value),
    sellPiece: num($('#f-sellPiece').value)
  };
  if(!data.name){ toast('اكتب اسم الصنف'); return; }
  if(!data.pack || data.pack <= 0){ toast('اكتب عدد الوحدات داخل الكرتونة'); $('#f-pack').focus(); return; }

  const now = Date.now();
  try{
    if(id){
      const i = state.items.findIndex(x => x.id === id);
      if(i === -1) return;
      const before = state.items[i];
      // بنقارن الأسعار القديمة بالجديدة — كل قيمة اتغيرت بتتسجل في السجل
      const changes = [];
      PRICE_FIELDS.forEach(f => {
        const oldV = num(before[f.key]);
        const newV = num(data[f.key]);
        if(oldV !== newV){
          changes.push({ ts: now, kind: 'change', field: f.key, from: oldV, to: newV });
        }
      });
      const updated = {
        ...before,
        ...data,
        createdAt: before.createdAt || now,
        updatedAt: now,
        history: [...(before.history || []), ...changes]
      };
      // السيرفر بيرجّع الصنف بعد الحفظ، فبنحط اللي رجع في الشاشة
      state.items[i] = await apiSaveItem(updated);
      toast('تم تعديل الصنف');
    }else{
      const created = { id: uid(), createdAt: now, updatedAt: now, history: [], ...data };
      state.items.unshift(await apiSaveItem(created));
      toast('تمت إضافة الصنف');
    }
    closeSheets();
    renderAll();
  }catch(err){ await recoverFromError(err); }
}

// حذف صنف
// حذف صنف — بنحذفه من السيرفر الأول، وبعدين من الشاشة
async function deleteItem(id){
  const it = state.items.find(i => i.id === id);
  if(!it) return;
  if(!confirm(`تحذف «${it.name}» من الجدول؟`)) return;
  try{
    await apiDeleteItem(id);
    state.items = state.items.filter(i => i.id !== id);
    closeSheets();
    renderAll();
    toast('تم الحذف');
  }catch(err){ await recoverFromError(err); }
}

/* ---------- سجل الأسعار ---------- */

// فتح سجل صنف معيّن
function openHistory(id){
  const it = state.items.find(i => i.id === id);
  if(!it) return;
  $('#historyTitle').textContent = 'سجل الأسعار — ' + it.name;
  renderHistory(it);
  openSheet('#historySheet');
}

// رسم قائمة التغييرات (الأحدث فوق)
function renderHistory(it){
  const box = $('#historyList');
  const hist = it.history || [];
  if(!hist.length){
    box.innerHTML = '<div class="empty"><div class="empty-icon">🗒️</div><h2>مفيش تغييرات لسه</h2><p>أول ما تعدّل أي سعر أو عدد الوحدات، التغيير هيتسجل هنا بالتاريخ.</p></div>';
    return;
  }
  // بنعرض الأحدث الأول، وبنحتفظ برقم كل تغيير الأصلي عشان زر «رجّع»
  box.innerHTML = hist.map((e, i) => ({ e, i })).reverse().map(({ e, i }) => {
    const current = num(it[e.field]);
    const same = current !== null && num(e.from) !== null && current === num(e.from);
    const kind = e.kind === 'restore' ? '<span class="hist-kind">استرجاع</span>' : '';
    return '<div class="hist-row">' +
      '<div class="hist-top"><b>' + escapeHtml(fieldLabel(e.field)) + '</b><span class="hist-date">' + fmtDate(e.ts) + '</span></div>' +
      '<div class="hist-vals"><span class="hist-old">' + fmt(e.from) + '</span><span class="hist-arrow">←</span><span class="hist-new">' + fmt(e.to) + '</span>' + kind + '</div>' +
      '<button class="hist-btn" data-restore="' + it.id + '|' + i + '" ' + (same ? 'disabled' : '') + '>' + (same ? 'القيمة الحالية هي دي' : 'رجّع القيمة القديمة (' + fmt(e.from) + ')') + '</button>' +
      '</div>';
  }).join('');
}

// استرجاع قيمة قديمة (وبيتسجل إنه رجّعها في تاريخها)
// استرجاع قيمة قديمة (وبيتسجل إنه رجّعها في تاريخها) — بيتحفظ على السيرفر
async function restoreValue(itemId, index){
  const it = state.items.find(i => i.id === itemId);
  if(!it) return;
  const e = (it.history || [])[index];
  if(!e) return;
  const now = Date.now();
  const current = num(it[e.field]);
  const updated = {
    ...it,
    [e.field]: e.from,
    updatedAt: now,
    history: [...(it.history || []), { ts: now, kind: 'restore', field: e.field, from: current, to: e.from }]
  };
  try{
    const saved = await apiSaveItem(updated);
    const i = state.items.findIndex(x => x.id === itemId);
    if(i > -1) state.items[i] = saved;
    renderAll();
    renderHistory(saved);
    if(!$('#itemSheet').hidden) openEdit(itemId);
    toast('رجّعت ' + fieldLabel(e.field) + ' لـ ' + fmt(e.from));
  }catch(err){ await recoverFromError(err); }
}

/* ---------- النوافذ (Sheets) ---------- */

// فتح نافذة من تحت
function openSheet(sel){
  closeSheets(true);
  $('#backdrop').hidden = false;
  const el = $(sel);
  el.hidden = false;
  el.scrollTop = 0;
}

// قفل كل النوافذ
function closeSheets(keepBackdrop){
  ['#itemSheet','#excelSheet','#shareSheet','#moreSheet','#historySheet'].forEach(s => { const el = $(s); if(el) el.hidden = true; });
  $('#itemPicker').hidden = true;
  if(!keepBackdrop) $('#backdrop').hidden = true;
}

// رسالة قصيرة تحت
let toastTimer = null;
function toast(msg){
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 2600);
}

/* ---------- ٥) إكسيل: تصدير واستيراد ---------- */

// أسماء الأعمدة بالظبط زي الورقة اللي عند محمود + أعمدة الربح
const XLSX_HEADERS = [
  'اسم الصنف',
  'الشركة',
  'عدد الوحدات داخل الكرتونة',
  'سعر الكرتونة (شراء)',
  'سعر القطعة (شراء)',
  'سعر الكرتونة (بيع)',
  'سعر القطعة (بيع)',
  'ربح الكرتونة',
  'ربح القطعة',
  'نسبة الربح %',
  'تاريخ الإضافة'
];

// تصدير الجدول كله لملف إكسيل
function exportExcel(){
  if(!window.XLSX){ toast('مكتبة إكسيل مش محمّلة — اتأكد من النت'); return; }
  if(!state.items.length){ toast('الجدول فاضي'); return; }

  // ممكن نصدّر شركة واحدة بس
  const only = $('#exportCompany') ? $('#exportCompany').value : 'all';
  const items = only === 'all' ? state.items : state.items.filter(it => (it.company || '').trim() === only);
  if(!items.length){ toast('مفيش أصناف في الشركة دي'); return; }

  const rows = items.map(it => {
    const c = calc(it);
    return [
      it.name,
      it.company || '',
      c.pack ?? '',
      c.buyC ?? '',
      c.buyP ?? '',
      c.sellC ?? '',
      c.sellP ?? '',
      c.cartonProfit === null ? '' : Number(c.cartonProfit.toFixed(2)),
      c.pieceProfit === null ? '' : Number(c.pieceProfit.toFixed(2)),
      c.margin === null ? '' : Number(c.margin.toFixed(1)),
      fmtDate(it.createdAt)
    ];
  });

  const ws = XLSX.utils.aoa_to_sheet([XLSX_HEADERS, ...rows]);
  ws['!cols'] = [{wch:32},{wch:18},{wch:14},{wch:16},{wch:16},{wch:16},{wch:16},{wch:14},{wch:14},{wch:12},{wch:22}];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'أسعار الجملة');

  // شيت تاني اختياري: كل تغييرات الأسعار بالتاريخ
  const withHistory = $('#expHistory') && $('#expHistory').checked;
  if(withHistory){
    const hHead = ['اسم الصنف','الشركة','نوع الحركة','الحقل','القيمة القديمة','القيمة الجديدة','التاريخ والوقت'];
    const hRows = [];
    items.forEach(it => {
      (it.history || []).forEach(e => {
        hRows.push([
          it.name,
          it.company || '',
          e.kind === 'restore' ? 'استرجاع' : 'تغيير',
          fieldLabel(e.field),
          e.from === null ? '' : e.from,
          e.to === null ? '' : e.to,
          fmtDate(e.ts)
        ]);
      });
    });
    if(hRows.length){
      hRows.reverse();
      const hws = XLSX.utils.aoa_to_sheet([hHead, ...hRows]);
      hws['!cols'] = [{wch:32},{wch:18},{wch:12},{wch:24},{wch:14},{wch:14},{wch:22}];
      XLSX.utils.book_append_sheet(wb, hws, 'سجل الأسعار');
    }else{
      toast('مفيش تغييرات مسجلة لسه — الشيت التاني فاضي');
    }
  }
  const d = new Date();
  const name = (only === 'all' ? 'جدول-اسعار-جملة-' : 'اسعار-' + only + '-') + d.getFullYear() + '-' + String(d.getMonth()+1).padStart(2,'0') + '-' + String(d.getDate()).padStart(2,'0') + '.xlsx';
  XLSX.writeFile(wb, name);
  closeSheets();
  toast('تم تنزيل ملف الإكسيل');
}

// معرفة العمود من عنوانه (بيقبل كذا صيغة)
function pickColumn(headers, test){
  for(let i=0;i<headers.length;i++){
    if(test(norm(headers[i]))) return i;
  }
  return -1;
}

// استيراد ملف إكسيل
function importExcel(file){
  if(!window.XLSX){ toast('مكتبة إكسيل مش محمّلة — اتأكد من النت'); return; }
  const reader = new FileReader();
  reader.onload = async ev => {
    try{
      const wb = XLSX.read(new Uint8Array(ev.target.result), { type:'array' });
      const ws = wb.Sheets[wb.SheetNames[0]];
      const aoa = XLSX.utils.sheet_to_json(ws, { header:1, blankrows:false });
      if(!aoa.length){ toast('الملف فاضي'); return; }

      const headers = aoa[0].map(h => String(h ?? ''));
      const col = {
        name: pickColumn(headers, h => h.includes('اسم') || h === 'الصنف'),
        // ملاحظة: بنكتب «شرك» مش «شركة» لأن norm بتحوّل التاء المربوطة لهاء
        company: pickColumn(headers, h => h.includes('شرك') || h.includes('مورد')),
        pack: pickColumn(headers, h => h.includes('عدد') || h.includes('وحدات')),
        buyCarton: pickColumn(headers, h => h.includes('كرتون') && h.includes('شر')),
        buyPiece: pickColumn(headers, h => h.includes('قطع') && h.includes('شر')),
        sellCarton: pickColumn(headers, h => h.includes('كرتون') && h.includes('بيع')),
        sellPiece: pickColumn(headers, h => h.includes('قطع') && h.includes('بيع')),
        // تاريخ الإضافة (اختياري) — لو موجود بنستخدمه، لو مش موجود بناخد وقت الاستيراد
        added: pickColumn(headers, h => h.includes('تاريخ') && h.includes('اضاف'))
      };

      if(col.name === -1){
        toast('مش لاقي عمود «اسم الصنف» في الملف');
        return;
      }

      const imported = [];
      for(let r=1;r<aoa.length;r++){
        const row = aoa[r];
        if(!row || !row[col.name]) continue;
        const get = i => (i > -1 ? row[i] : '');
        const addedRaw = String(get(col.added) || '').trim();
        const addedTs = addedRaw ? new Date(addedRaw).getTime() : NaN;
        imported.push({
          id: uid(),
          createdAt: isNaN(addedTs) ? Date.now() : addedTs,
          updatedAt: isNaN(addedTs) ? Date.now() : addedTs,
          history: [],
          name: String(get(col.name)).trim(),
          company: String(get(col.company) || '').trim(),
          pack: num(get(col.pack)),
          buyCarton: num(get(col.buyCarton)),
          buyPiece: num(get(col.buyPiece)),
          sellCarton: num(get(col.sellCarton)),
          sellPiece: num(get(col.sellPiece))
        });
      }

      if(!imported.length){ toast('مفيش صفوف فيها أسماء'); return; }

      const replace = state.items.length
        ? confirm('الملف فيه ' + imported.length + ' صنف.\n\nموافق = استبدال الجدول بالكامل\nإلغاء = إضافة الأصناف الجديدة جنب القديمة')
        : true;

      // بنرفع الأصناف للسيرفر (استبدال أو إضافة جنب القديم)
      try{
        state.items = await apiBulk(imported, replace);
      }catch(err){ await recoverFromError(err); return; }
      renderAll();
      closeSheets();
      toast('تم استيراد ' + imported.length + ' صنف');
    }catch(err){
      console.error(err);
      toast('الملف مش مقروء — اتأكد إنه ملف إكسيل سليم');
    }
  };
  reader.readAsArrayBuffer(file);
}

// نسخة احتياطية JSON
function backupJson(){
  const blob = new Blob([JSON.stringify(state.items, null, 2)], { type:'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'نسخة-احتياطية-جدول-الجملة.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  toast('تم تنزيل النسخة الاحتياطية');
}

// استرجاع نسخة JSON
function restoreJson(file){
  const reader = new FileReader();
  reader.onload = async ev => {
    try{
      const data = JSON.parse(ev.target.result);
      if(!Array.isArray(data)) throw new Error('bad');
      if(!confirm('الملف فيه ' + data.length + ' صنف. نستبدل الجدول الحالي؟')) return;
      const items = data.map(it => ({
        id: it.id || uid(),
        createdAt: it.createdAt || Date.now(),
        updatedAt: it.updatedAt || it.createdAt || Date.now(),
        history: Array.isArray(it.history) ? it.history : [],
        ...it
      }));
      try{
        state.items = await apiBulk(items, true);
      }catch(err){ await recoverFromError(err); return; }
      renderAll();
      closeSheets();
      toast('تم استرجاع البيانات');
    }catch(e){ toast('الملف مش نسخة احتياطية صحيحة'); }
  };
  reader.readAsText(file);
}

/* ---------- ٦) المشاركة والصور ---------- */

// تحويل عنصر HTML لصورة وإرسالها (أو تنزيلها لو المشاركة مش متاحة)
async function shareElement(el, filename, title){
  if(!window.html2canvas){ toast('مكتبة التصوير مش محمّلة — اتأكد من النت'); return; }
  try{
    const canvas = await html2canvas(el, { scale:2, backgroundColor:'#ffffff', logging:false, useCORS:true });
    const blob = await new Promise(res => canvas.toBlob(res, 'image/png'));
    if(!blob){ toast('مش قادر أعمل الصورة'); return; }
    const file = new File([blob], filename, { type:'image/png' });

    if(navigator.canShare && navigator.canShare({ files:[file] })){
      try{
        await navigator.share({ files:[file], title: title || 'جدول أسعار جملة أونلاين' });
        return;
      }catch(err){
        if(err && err.name === 'AbortError') return;   // المستخدم قفل المشاركة
      }
    }
    // لو المشاركة مش متاحة: ننزّل الصورة
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = filename; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    toast('المشاركة مش متاحة هنا — الصورة اتنزلت في التنزيلات');
  }catch(e){
    console.error(e);
    toast('حصلت مشكلة في تصوير الشاشة');
  }
}

// صورة القائمة كلها
function buildListShot(){
  const items = visibleItems();
  const t = totals();
  const rows = items.slice(0, 60).map(it => {
    const c = calc(it);
    const price = c.sellC === null ? '—' : fmt(c.sellC);
    const piece = c.sellP === null ? '' : ' · كيس ' + fmt(c.sellP);
    const pr = c.cartonProfit === null ? '' : ' (ربح ' + fmt(c.cartonProfit) + ')';
    const comp = it.company ? '<span class="shot-company">' + escapeHtml(it.company) + '</span> ' : '';
    return '<div class="shot-row"><span class="n">' + comp + escapeHtml(it.name) + '</span><span>' + price + piece + pr + '</span></div>';
  }).join('');

  const more = items.length > 60 ? '<div class="shot-row"><span class="n">… وفي ' + (items.length - 60) + ' صنف كمان</span><span></span></div>' : '';

  return '<div class="shot">' +
    '<div class="shot-head"><div><div class="shot-title">جدول أسعار جملة أونلاين</div>' +
    '<div class="shot-sub">' + new Date().toLocaleDateString('ar-EG') + ' · ' + items.length + ' صنف</div></div>' +
    '<div class="shot-sub">سعر الكرتونة (بيع)</div></div>' +
    rows + more +
    '<div class="shot-total">إجمالي ربح الكرتونة: ' + fmt(t.carton) + '<br>إجمالي ربح القطعة: ' + fmt(t.piece) +
    (t.margin === null ? '' : '<br>متوسط نسبة الربح: ' + fmt(Math.round(t.margin)) + '٪') + '</div>' +
    '<div class="shot-foot">اتعمل من تطبيق جدول أسعار جملة أونلاين</div></div>';
}

// صورة صنف واحد
function buildItemShot(it){
  const c = calc(it);
  return '<div class="shot">' +
    '<div class="shot-head"><div><div class="shot-title">جدول أسعار جملة أونلاين</div>' +
    '<div class="shot-sub">' + new Date().toLocaleDateString('ar-EG') + '</div></div></div>' +
    '<div class="shot-item-name">' + escapeHtml(it.name) + '</div>' +
    '<div class="shot-item-pack">' + 'عدد الوحدات داخل الكرتونة: ' + (c.pack ? c.pack : '—') + '</div>' +
    '<div class="shot-grid">' +
      '<div class="shot-cell buy">شراء كرتونة<b>' + fmt(c.buyC) + '</b></div>' +
      '<div class="shot-cell sell">بيع كلي (كرتونة)<b>' + fmt(c.sellC) + '</b></div>' +
      '<div class="shot-cell buy">شراء قطعة<b>' + fmt(c.buyP) + '</b></div>' +
      '<div class="shot-cell sell">بيع جزئي (كيس)<b>' + fmt(c.sellP) + '</b></div>' +
    '</div>' +
    '<div class="shot-total">ربح الكرتونة: ' + (c.cartonProfit === null ? '—' : fmt(c.cartonProfit)) + '<br>ربح القطعة: ' + (c.pieceProfit === null ? '—' : fmt(c.pieceProfit)) +
    (c.margin === null ? '' : '<br>نسبة الربح: ' + fmt(Math.round(c.margin)) + '٪') + '</div>' +
    '<div class="shot-foot">اتعمل من تطبيق جدول أسعار جملة أونلاين</div></div>';
}

// تصوير أي كارت جاهز
async function shootHtml(html, filename, title){
  const stage = $('#shareStage');
  stage.innerHTML = html;
  const el = stage.firstElementChild;
  await new Promise(r => setTimeout(r, 60));   // لحظة عشان الخطوط تتحمل
  await shareElement(el, filename, title);
  stage.innerHTML = '';
}

// سكرين شوت للشاشة الحالية
function shootScreen(){
  closeSheets();
  setTimeout(() => shareElement($('#app'), 'جدول-الجملة-' + Date.now() + '.png', 'جدول أسعار جملة أونلاين'), 260);
}

/* ---------- ٦-ج) ورقة أصناف: تختار أصناف من أي شركة وتطلع ورقة واحدة ---------- */

// قراءة الاختيار المحفوظ على الجهاز
function loadSheetSel(){
  try{
    const raw = localStorage.getItem(SHEET_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    state.sheetSel = Array.isArray(arr) ? arr.map(String) : [];
  }catch(e){ state.sheetSel = []; }
}

// حفظ الاختيار على الجهاز
function saveSheetSel(){
  try{ localStorage.setItem(SHEET_KEY, JSON.stringify(state.sheetSel)); }catch(e){}
}

// الأصناف المختارة اللي لسه موجودة في الجدول
function selectedItems(){
  const set = new Set(state.sheetSel);
  return state.items.filter(it => set.has(it.id));
}

// ترتيب ورقة الأسعار: بالشركة وبعدها بالاسم
function paperItems(){
  return selectedItems().slice().sort((a,b) =>
    String(a.company || '').localeCompare(String(b.company || ''), 'ar') ||
    String(a.name).localeCompare(String(b.name), 'ar'));
}

// الأصناف اللي شاشة الورقة بتعرضها دلوقتي:
// بتحترم فلتر الشركة اللي فوق (الشركات) + خانة البحث بتاعة الشاشة.
function sheetVisibleItems(){
  const q = norm(state.sheetQuery);
  return state.items.filter(it => {
    if(state.company !== 'all' && (it.company || '').trim() !== state.company) return false;
    if(!q) return true;
    return norm(it.name).includes(q) || norm(it.company).includes(q);
  });
}

// شاشة الاختيار: كل الأصناف بعلامة صح جنب اللي مختاره
function renderSheetPicker(){
  const box = $('#sheetPicker');
  if(!box) return;

  // بنشيل من الاختيار أي صنف اتحذف من الجدول
  const ids = new Set(state.items.map(it => it.id));
  const before = state.sheetSel.length;
  state.sheetSel = state.sheetSel.filter(id => ids.has(id));
  if(state.sheetSel.length !== before) saveSheetSel();

  const list = sheetVisibleItems();
  const set = new Set(state.sheetSel);

  $('#sheetCount').textContent = 'مختار: ' + selectedItems().length;
  $('#sheetPickerEmpty').hidden = state.items.length > 0;

  // مفيش أصناف في الفلتر الحالي (شركة أو بحث)
  if(!list.length && state.items.length){
    box.innerHTML = '<div class="pick-empty">مفيش أصناف في الفلتر ده.</div>';
    return;
  }

  const sorted = list.slice().sort((a,b) =>
    String(a.company || '').localeCompare(String(b.company || ''), 'ar') ||
    String(a.name).localeCompare(String(b.name), 'ar'));

  box.innerHTML = sorted.map(it => {
    const c = calc(it);
    const on = set.has(it.id);
    return `<label class="pick-row${on ? ' is-on' : ''}">
      <input type="checkbox" data-pick-item="${it.id}" ${on ? 'checked' : ''}>
      <span class="pick-body">
        <span class="pick-name">${escapeHtml(it.name)}</span>
        <span class="pick-comp">🏢 ${escapeHtml(it.company || 'بدون شركة')}</span>
      </span>
      <span class="pick-prices">
        <span class="pp"><small>كلي</small><b>${fmt(c.sellC)}</b></span>
        <span class="pp"><small>جزئي</small><b>${fmt(c.sellP)}</b></span>
      </span>
    </label>`;
  }).join('');
}

// الورقة نفسها: نفس الشكل في المعاينة والتصوير والطباعة
// والأعمدة اللي بتظهر هي اللي هو مختارها من «الأعمدة اللي تظهر في الورقة».
function paperHtml(){
  const items = paperItems();
  const cols = state.paperCols || { company:true, pack:true, carton:true, piece:true };

  const head = ['<th>الصنف</th>'];
  if(cols.company) head.push('<th>الشركة</th>');
  if(cols.pack)    head.push('<th>عدد/كرتونة</th>');
  if(cols.carton)  head.push('<th>الكلي (كرتونة)</th>');
  if(cols.piece)   head.push('<th>الجزئي (كيس)</th>');

  const rows = items.map(it => {
    const c = calc(it);
    const cells = ['<td class="pn">' + escapeHtml(it.name) + '</td>'];
    if(cols.company) cells.push('<td class="pc">' + escapeHtml(it.company || '—') + '</td>');
    if(cols.pack)    cells.push('<td class="pk">' + (c.pack ? c.pack : '—') + '</td>');
    if(cols.carton)  cells.push('<td class="pv">' + fmt(c.sellC) + '</td>');
    if(cols.piece)   cells.push('<td class="pv">' + fmt(c.sellP) + '</td>');
    return '<tr>' + cells.join('') + '</tr>';
  }).join('');

  return '<div class="shot paper">' +
    '<div class="shot-head"><div><div class="shot-title">ورقة أسعار</div>' +
    '<div class="shot-sub">' + new Date().toLocaleDateString('ar-EG') + ' · ' + items.length + ' صنف</div></div>' +
    '<div class="shot-sub">جملة أونلاين</div></div>' +
    '<table class="paper-table"><thead><tr>' + head.join('') + '</tr></thead><tbody>' + rows + '</tbody></table>' +
    '<div class="shot-foot">تم التطوير بواسطة Top Target Tech · 0100 420 0795</div></div>';
}

// نفس الورقة كلام جاهز للنسخ في واتساب (بنفس الأعمدة المختارة)
function paperText(){
  const items = paperItems();
  const cols = state.paperCols || { company:true, pack:true, carton:true, piece:true };
  const lines = ['ورقة أسعار — ' + new Date().toLocaleDateString('ar-EG'), ''];
  items.forEach(it => {
    const c = calc(it);
    const parts = [];
    if(cols.pack)   parts.push('عدد ' + (c.pack ? c.pack : '—'));
    if(cols.carton) parts.push('كرتونة ' + fmt(c.sellC));
    if(cols.piece)  parts.push('كيس ' + fmt(c.sellP));
    const comp = (cols.company && it.company) ? ' (' + it.company + ')' : '';
    lines.push('• ' + it.name + comp + (parts.length ? ': ' + parts.join(' · ') : ''));
  });
  lines.push('', 'جملة أونلاين');
  return lines.join('\n');
}

// فتح معاينة الورقة
function openPaper(){
  if(!selectedItems().length){ toast('علّم على صنف واحد على الأقل الأول'); return; }
  syncColsInputs();
  $('#paperPreview').innerHTML = paperHtml();
  openSheet('#paperSheet');
}

// نسخ كلام الورقة (مع بديل لو النسخ مش مسموح)
async function copyPaper(){
  const text = paperText();
  try{
    await navigator.clipboard.writeText(text);
    toast('اتنسخ — الصقه في واتساب');
  }catch(e){
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    try{ document.execCommand('copy'); toast('اتنسخ — الصقه في واتساب'); }
    catch(err){ toast('مش قادر أنسخ — جرّب المشاركة كصورة'); }
    ta.remove();
  }
}

// طباعة الورقة أو حفظها PDF
function printPaper(){
  const area = $('#printArea');
  area.innerHTML = paperHtml();
  setTimeout(() => {
    window.print();
    setTimeout(() => { area.innerHTML = ''; }, 1000);
  }, 80);
}

/* ---------- ٦-ب) تبديل الشاشات ---------- */

// بتفتح شاشة وتقفل الباقي وتظبط التاب النشط
function switchScreen(name){
  $$('.tab').forEach(t => t.classList.toggle('is-active', t.dataset.screen === name));
  $$('.screen').forEach(s => s.classList.toggle('is-active', s.id === 'screen-' + name));
  if(name === 'sheet') renderSheetPicker();
  window.scrollTo({ top:0, behavior:'smooth' });
}

/* ---------- ٦-د) أعمدة الورقة: هو يختار اللي يظهر قبل الطباعة أو المشاركة ---------- */

// الأعمدة المتاحة في الورقة (الصنف دايماً ظاهر)
const PAPER_COLS = ['company', 'pack', 'carton', 'piece'];
const COLS_KEY = 'gumla_paper_cols_v1';

// نقرا اختيار الأعمدة المحفوظ على الجهاز (كلها ظاهرة افتراضيًا)
function loadPaperCols(){
  const cols = { company:true, pack:true, carton:true, piece:true };
  try{
    const raw = localStorage.getItem(COLS_KEY);
    if(raw){
      const saved = JSON.parse(raw);
      PAPER_COLS.forEach(k => { if(typeof saved[k] === 'boolean') cols[k] = saved[k]; });
    }
  }catch(e){}
  state.paperCols = cols;
}

function savePaperCols(){
  try{ localStorage.setItem(COLS_KEY, JSON.stringify(state.paperCols)); }catch(e){}
}

// نطابق الكاسرات مع الاختيار المحفوظ
function syncColsInputs(){
  $$('#colsPicker [data-col]').forEach(cb => {
    cb.checked = state.paperCols[cb.dataset.col] !== false;
  });
}

// فيه عمود سعر واحد على الأقل لازم يظهر
function atLeastOnePrice(){
  return state.paperCols.carton || state.paperCols.piece;
}

/* ---------- ٦-هـ) إضافة شركة وأصنافها: شركة مرة واحدة، وبعدها أصنافها ورا بعض ---------- */

let companySession = { company:'', count:0, names:[] };

function openCompanyAdd(){
  companySession = { company: state.company !== 'all' ? state.company : '', count:0, names:[] };
  $('#c-company').value = companySession.company;
  ['#c-name','#c-pack','#c-buyCarton','#c-sellCarton','#c-sellPiece'].forEach(s => { $(s).value = ''; });
  renderCompanyAdded();
  openSheet('#companySheet');
  setTimeout(() => $(companySession.company ? '#c-name' : '#c-company').focus(), 220);
}

function renderCompanyAdded(){
  const box = $('#companyAdded');
  if(!box) return;
  if(!companySession.count){ box.hidden = true; box.innerHTML = ''; return; }
  box.hidden = false;
  box.innerHTML = '<b>اتضاف ' + companySession.count + ' صنف لـ ' + escapeHtml(companySession.company || 'بدون شركة') + '</b>' +
    '<div class="ca-list">' + companySession.names.slice(-10).map(n => '<span class="ca-item">' + escapeHtml(n) + '</span>').join('') + '</div>';
}

// إضافة صنف من شاشة الشركة (بيفضل واقف في نفس الشاشة عشان يدخّل اللي بعده)
async function addCompanyItem(){
  const company = $('#c-company').value.trim();
  const name = $('#c-name').value.trim();
  if(!company){ toast('اكتب اسم الشركة الأول'); $('#c-company').focus(); return; }
  if(!name){ toast('اكتب اسم الصنف'); $('#c-name').focus(); return; }

  const pack = num($('#c-pack').value);
  const buyCarton = num($('#c-buyCarton').value);
  const sellCarton = num($('#c-sellCarton').value);
  const sellPiece = num($('#c-sellPiece').value);
  const now = Date.now();

  const it = {
    id: uid(), name, company, pack,
    buyCarton,
    // سعر شراء الكيس بيتحسب من الكرتونة لو عدد الوحدات موجود
    buyPiece: (buyCarton !== null && pack) ? Number(round2(buyCarton / pack)) : null,
    sellCarton, sellPiece,
    createdAt: now, updatedAt: now, history: []
  };

  try{
    const saved = await apiSaveItem(it);
    state.items.unshift(saved);
  }catch(e){ await recoverFromError(e); return; }

  companySession.company = company;
  companySession.count++;
  companySession.names.push(name);
  ['#c-name','#c-pack','#c-buyCarton','#c-sellCarton','#c-sellPiece'].forEach(s => { $(s).value = ''; });
  renderCompanyAdded();
  renderAll();
  toast('اتضاف: ' + name);
  $('#c-name').focus();
}

/* ---------- ٧) ربط الأزرار (Events) ---------- */

function bindEvents(){
  // البحث
  $('#searchInput').addEventListener('input', e => {
    state.query = e.target.value;
    $('#searchClear').hidden = !state.query;
    renderList();
  });
  $('#searchClear').addEventListener('click', () => {
    state.query = ''; $('#searchInput').value = ''; $('#searchClear').hidden = true; renderList();
  });

  // الشركات
  $('#companyChips').addEventListener('click', e => {
    const b = e.target.closest('.chip');
    if(!b) return;
    state.company = b.dataset.company;
    renderChips(); renderList(); renderSheetPicker();
  });

  // الترتيب
  $('#sortSelect').addEventListener('change', e => { state.sort = e.target.value; renderList(); });

  // أزرار الكروت والنوافذ
  document.addEventListener('click', e => {
    const edit = e.target.closest('[data-edit]');
    const del = e.target.closest('[data-del]');
    const shareItem = e.target.closest('[data-share-item]');
    const addBtn = e.target.closest('[data-open-add]');
    const imp = e.target.closest('[data-import]');
    const closeBtn = e.target.closest('[data-close-sheet]');
    const sheetBtn = e.target.closest('[data-sheet]');
    const screenBtn = e.target.closest('[data-screen]');
    const histBtn = e.target.closest('[data-history]');
    const restoreBtn = e.target.closest('[data-restore]');

    if(histBtn) openHistory(histBtn.dataset.history);
    if(restoreBtn){
      const parts = restoreBtn.dataset.restore.split('|');
      restoreValue(parts[0], Number(parts[1]));
      return;
    }
    if(edit) openEdit(edit.dataset.edit);
    if(del) deleteItem(del.dataset.del);
    if(shareItem){
      const it = state.items.find(i => i.id === shareItem.dataset.shareItem);
      if(it) shootHtml(buildItemShot(it), 'صنف-' + it.name + '.png', it.name);
    }
    if(addBtn){ closeSheets(); openAdd(); }
    if(imp){ closeSheets(); $('#fileInput').click(); }
    if(closeBtn) closeSheets();
    if(sheetBtn) openSheet(sheetBtn.dataset.sheet === 'excel' ? '#excelSheet' : '#shareSheet');
    if(screenBtn) switchScreen(screenBtn.dataset.screen);

    // ضغط على شركة في شاشة الشركات -> يفلتر الجدول عليها
    const compCard = e.target.closest('[data-company-card]');
    if(compCard){
      state.company = compCard.dataset.companyCard;
      state.sort = 'company';
      $('#sortSelect').value = 'company';
      renderChips(); renderList();
      switchScreen('list');
      toast('بنعرض أصناف: ' + compCard.dataset.companyCard);
    }
  });

  // نموذج الصنف
  $('#itemForm').addEventListener('submit', saveItem);
  ['#f-pack','#f-buyCarton','#f-buyPiece','#f-sellCarton','#f-sellPiece'].forEach(s => {
    $(s).addEventListener('input', () => { autoLink(s); updateLivePreview(); });
  });
  $('#btnDelete').addEventListener('click', () => deleteItem($('#f-id').value));

  // المزيد
  $('#btnMenu').addEventListener('click', () => openSheet('#moreSheet'));
  $('#btnAddFromMore').addEventListener('click', () => { closeSheets(); openAdd(); });
  $('#btnBackup').addEventListener('click', backupJson);
  $('#btnRestore').addEventListener('click', () => $('#jsonInput').click());
  $('#jsonInput').addEventListener('change', e => { if(e.target.files[0]) restoreJson(e.target.files[0]); e.target.value=''; });

  // إكسيل
  $('#btnExport').addEventListener('click', exportExcel);
  $('#btnImport').addEventListener('click', () => $('#fileInput').click());
  $('#fileInput').addEventListener('change', e => { if(e.target.files[0]) importExcel(e.target.files[0]); e.target.value=''; });

  // المشاركة
  $('#btnShotScreen').addEventListener('click', shootScreen);
  $('#btnShotList').addEventListener('click', () => { closeSheets(); setTimeout(() => shootHtml(buildListShot(), 'قائمة-الجملة-' + Date.now() + '.png', 'قائمة أسعار الجملة'), 260); });
  $('#btnShotItem').addEventListener('click', () => {
    const picker = $('#itemPicker');
    if(picker.hidden){
      picker.hidden = false;
      picker.innerHTML = state.items.map(it => '<button data-pick="' + it.id + '">' + escapeHtml(it.name) + '</button>').join('') || '<button disabled>مفيش أصناف</button>';
    }else{ picker.hidden = true; }
  });
  $('#itemPicker').addEventListener('click', e => {
    const b = e.target.closest('[data-pick]');
    if(!b) return;
    const it = state.items.find(i => i.id === b.dataset.pick);
    closeSheets();
    setTimeout(() => shootHtml(buildItemShot(it), 'صنف-' + it.name + '.png', it.name), 260);
  });

  // ورقة الأصناف: البحث والاختيار
  $('#sheetSearch').addEventListener('input', e => {
    state.sheetQuery = e.target.value;
    renderSheetPicker();
  });
  $('#sheetPicker').addEventListener('change', e => {
    const cb = e.target.closest('[data-pick-item]');
    if(!cb) return;
    const id = cb.dataset.pickItem;
    const set = new Set(state.sheetSel);
    if(cb.checked) set.add(id); else set.delete(id);
    state.sheetSel = Array.from(set);
    saveSheetSel();
    renderSheetPicker();
  });
  $('#btnSheetAll').addEventListener('click', () => {
    // بيختار الأصناف اللي ظاهرة دلوقتي بس (الشركة المختارة + البحث)
    const set = new Set(state.sheetSel);
    sheetVisibleItems().forEach(it => set.add(it.id));
    state.sheetSel = Array.from(set);
    saveSheetSel();
    renderSheetPicker();
  });
  $('#btnSheetClear').addEventListener('click', () => {
    state.sheetSel = [];
    saveSheetSel();
    renderSheetPicker();
  });
  $('#btnSheetShow').addEventListener('click', openPaper);

  // أزرار الورقة
  $('#btnPaperShare').addEventListener('click', () => {
    const html = paperHtml();
    closeSheets();
    setTimeout(() => shootHtml(html, 'ورقة-أسعار-' + Date.now() + '.png', 'ورقة أسعار'), 260);
  });
  $('#btnPaperCopy').addEventListener('click', copyPaper);

  // اختيار أعمدة الورقة
  $('#colsPicker').addEventListener('change', e => {
    const cb = e.target.closest('[data-col]');
    if(!cb) return;
    const next = Object.assign({}, state.paperCols, { [cb.dataset.col]: cb.checked });
    // لازم يفضل عمود سعر واحد على الأقل
    if(!next.carton && !next.piece){
      cb.checked = true;
      toast('سيب عمود سعر واحد على الأقل');
      return;
    }
    state.paperCols = next;
    savePaperCols();
    $('#paperPreview').innerHTML = paperHtml();
  });

  // إضافة شركة وأصنافها
  $('#btnCompanyAdd').addEventListener('click', () => { closeSheets(); openCompanyAdd(); });
  $('#btnCompanyAddItem').addEventListener('click', addCompanyItem);
  $('#btnCompanyDone').addEventListener('click', () => {
    closeSheets();
    if(companySession.count) toast('خلصت — اتضاف ' + companySession.count + ' صنف لـ ' + companySession.company);
  });

  // إضافة صنف جوه الشركة المختارة من الجدول
  $('#btnAddToCompany').addEventListener('click', openAdd);
  $('#btnPaperPrint').addEventListener('click', printPaper);

  // خلفية النافذة تقفلها
  $('#backdrop').addEventListener('click', () => closeSheets());

  // زر الإضافة العائم
  $('#fab').addEventListener('click', openAdd);
}

/* ---------- ٨) بدء التطبيق ---------- */

// بدء التطبيق: بنجيب البيانات من السيرفر الأول، وبعدها نشغّل الشاشة
async function startApp(){
  loadSheetSel();
  loadPaperCols();
  bindEvents();
  try{
    await loadData();
  }catch(e){
    console.error(e);
    toast('مش قادر أوصل للسيرفر — جرّب تحديث الصفحة');
  }
  renderAll();
}
startApp();

// لو التطبيق كان مفتوح ورجعت له بعد شوية (أو حد عدّل من موبايل تاني)،
// بنجيب آخر نسخة من السيرفر — بس لو مفيش نافذة مفتوحة عشان ما نضيّعش اللي بيكتبه.
document.addEventListener('visibilitychange', async () => {
  if(document.visibilityState !== 'visible') return;
  if(!$('#itemSheet').hidden || !$('#excelSheet').hidden || !$('#historySheet').hidden) return;
  try{ await loadData(); renderAll(); }catch(e){ }
});

