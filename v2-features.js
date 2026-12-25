// Mini Cost v2 frontend upgrades:
// 1) Local IndexedDB receipt original photo storage (compressed <=1400px JPEG ~0.78) + lightbox viewer + >90d cleanup
// 2) Receipts page item history search (exact item_code + fuzzy name + 30d/90d/1y/all summary)
// 3) Silent lightweight ./discounts.json fetch + focused Home (Wishlist Deals + Frequent Rebuy Deals toggle)
(function () {
  const PHOTO_DB = 'mini_cost_receipt_photos';
  const PHOTO_STORE = 'photos';
  const DISC_CACHE_KEY = 'mc_discounts_cache_v1';
  const FREQ_TOGGLE_KEY = 'mc_freq_deals_on';
  const DAY_MS = 86400000;

  function isEn() { return window.I18N && window.I18N.lang() === 'en'; }
  function tr(zh, en) { return isEn() ? en : zh; }
  function todayISO() {
    const d = new Date(), p = n => String(n).padStart(2, '0');
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
  }
  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function fmtBytes(b) {
    if (!b || b < 1024) return (b || 0) + ' B';
    if (b < 1024 * 1024) return (b / 1024).toFixed(1) + ' KB';
    return (b / (1024 * 1024)).toFixed(2) + ' MB';
  }

  // ===== 1. IndexedDB Receipt Photos =====
  function openPhotoDB() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(PHOTO_DB, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(PHOTO_STORE)) {
          db.createObjectStore(PHOTO_STORE, { keyPath: 'receiptId' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  function compressImageFile(file, maxWidth = 1400, quality = 0.78) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        try {
          let w = img.naturalWidth || img.width || 800;
          let h = img.naturalHeight || img.height || 1000;
          if (w > maxWidth) {
            h = Math.round(h * (maxWidth / w));
            w = maxWidth;
          }
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d');
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, w, h);
          ctx.drawImage(img, 0, 0, w, h);
          const dataUrl = canvas.toDataURL('image/jpeg', quality);
          const bytes = Math.round((dataUrl.length - 'data:image/jpeg;base64,'.length) * 0.75);
          URL.revokeObjectURL(url);
          resolve({ dataUrl, width: w, height: h, bytes });
        } catch (err) {
          URL.revokeObjectURL(url);
          reject(err);
        }
      };
      img.onerror = e => { URL.revokeObjectURL(url); reject(e); };
      img.src = url;
    });
  }

  async function savePhotoRecord(record) {
    const db = await openPhotoDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(PHOTO_STORE, 'readwrite');
      tx.objectStore(PHOTO_STORE).put(record);
      tx.oncomplete = () => { db.close(); resolve(record); };
      tx.onerror = () => { db.close(); reject(tx.error); };
    });
  }

  async function savePhoto(receiptId, fileOrObj, savedAt) {
    const id = String(receiptId || '').trim();
    if (!id) return null;
    let payload;
    if (fileOrObj && typeof fileOrObj === 'object' && typeof fileOrObj.dataUrl === 'string') {
      payload = fileOrObj;
    } else {
      payload = await compressImageFile(fileOrObj, 1400, 0.78);
    }
    const rec = {
      receiptId: id,
      dataUrl: payload.dataUrl,
      mimeType: 'image/jpeg',
      width: payload.width || 0,
      height: payload.height || 0,
      bytes: payload.bytes || Math.round((payload.dataUrl.length || 0) * 0.75),
      savedAt: savedAt || Date.now()
    };
    return savePhotoRecord(rec);
  }

  async function getPhoto(receiptId) {
    const id = String(receiptId || '').trim();
    if (!id) return null;
    const db = await openPhotoDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(PHOTO_STORE, 'readonly');
      const rq = tx.objectStore(PHOTO_STORE).get(id);
      rq.onsuccess = () => { db.close(); resolve(rq.result || null); };
      rq.onerror = () => { db.close(); reject(rq.error); };
    });
  }

  async function listPhotos() {
    const db = await openPhotoDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(PHOTO_STORE, 'readonly');
      const rq = tx.objectStore(PHOTO_STORE).getAll();
      rq.onsuccess = () => { db.close(); resolve(rq.result || []); };
      rq.onerror = () => { db.close(); reject(rq.error); };
    });
  }

  async function photoStats() {
    try {
      const all = await listPhotos();
      const cutoff = Date.now() - 90 * DAY_MS;
      let totalBytes = 0, oldCount = 0;
      for (const p of all) {
        totalBytes += Number(p.bytes || 0);
        if (Number(p.savedAt || 0) < cutoff) oldCount++;
      }
      return { count: all.length, totalBytes, oldCount };
    } catch (e) {
      return { count: 0, totalBytes: 0, oldCount: 0 };
    }
  }

  async function cleanupOlderThan(days = 90) {
    const all = await listPhotos();
    const cutoff = Date.now() - days * DAY_MS;
    const toDel = all.filter(p => Number(p.savedAt || 0) < cutoff);
    if (!toDel.length) return 0;
    const db = await openPhotoDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(PHOTO_STORE, 'readwrite');
      const store = tx.objectStore(PHOTO_STORE);
      for (const p of toDel) store.delete(p.receiptId);
      tx.oncomplete = () => { db.close(); resolve(toDel.length); };
      tx.onerror = () => { db.close(); reject(tx.error); };
    });
  }

  function makeSampleReceiptDataUrl(rec) {
    const c = document.createElement('canvas');
    c.width = 640; c.height = 880;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fcfbf7';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.strokeStyle = '#d4d0c5';
    ctx.lineWidth = 2;
    ctx.strokeRect(18, 18, c.width - 36, c.height - 36);
    ctx.fillStyle = '#111827';
    ctx.font = 'bold 28px monospace';
    ctx.textAlign = 'center';
    ctx.fillText('COSTCO WHOLESALE #' + (rec.store_code || '156'), 320, 74);
    ctx.font = '18px monospace';
    ctx.fillStyle = '#4b5563';
    ctx.fillText('测试样例小票 · TEST SAMPLE · ' + (rec.purchase_date || ''), 320, 108);
    ctx.textAlign = 'left';
    ctx.fillStyle = '#111827';
    ctx.font = '19px monospace';
    let y = 160;
    const items = (rec.items || []).slice(0, 14);
    for (const it of items) {
      const code = String(it.item_code || '').padEnd(8, ' ');
      const nm = String(it.item_name || '').slice(0, 22).padEnd(23, ' ');
      const pr = it.price !== '' && it.price != null ? ('$' + Number(it.price).toFixed(2)).padStart(8, ' ') : '';
      ctx.fillText(code + ' ' + nm + ' ' + pr, 46, y);
      y += 34;
    }
    ctx.strokeStyle = '#9ca3af';
    ctx.beginPath(); ctx.moveTo(46, y + 8); ctx.lineTo(594, y + 8); ctx.stroke();
    y += 44;
    ctx.font = 'bold 22px monospace';
    ctx.fillText('SUBTOTAL   $' + Number(rec.subtotal || 0).toFixed(2), 46, y);
    y += 34;
    ctx.fillText('TAX        $' + Number(rec.tax || 0).toFixed(2), 46, y);
    y += 38;
    ctx.fillText('TOTAL      $' + Number(rec.total || 0).toFixed(2), 46, y);
    ctx.fillStyle = '#6b7280';
    ctx.font = '15px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('Stored locally in IndexedDB only — never uploaded to cloud', 320, 836);
    const dataUrl = c.toDataURL('image/jpeg', 0.78);
    return { dataUrl, width: 640, height: 880, bytes: Math.round((dataUrl.length - 'data:image/jpeg;base64,'.length) * 0.75) };
  }

  async function ensureTestSamplePhoto(receipts) {
    if (!window.MiniCost || !MiniCost.testMode() || !Array.isArray(receipts) || !receipts.length) return;
    try {
      for (const rec of receipts) {
        if (!rec || rec.id === undefined || rec.id === null) continue;
        const existing = await getPhoto(rec.id);
        if (existing && existing.dataUrl) continue;
        const sample = makeSampleReceiptDataUrl(rec);
        await savePhoto(rec.id, sample, Date.now());
      }
    } catch (e) {}
  }

  function ensureViewerModal() {
    let m = document.getElementById('photoViewerModal');
    if (m) return m;
    m = document.createElement('div');
    m.id = 'photoViewerModal';
    m.style.cssText = 'position:fixed;inset:0;z-index:9998;background:rgba(15,23,42,.86);display:none;flex-direction:column;align-items:center;justify-content:center;padding:14px';
    m.innerHTML = ''
      + '<div style="width:100%;max-width:520px;background:#fff;border-radius:16px;overflow:hidden;box-shadow:0 20px 50px rgba(0,0,0,.45)">'
      + '  <div style="display:flex;align-items:center;justify-content:space-between;padding:12px 16px;border-bottom:1px solid #e5e7eb">'
      + '    <b id="pvTitle" style="font-size:16px"></b>'
      + '    <button type="button" id="pvClose" style="border:1px solid #cbd5e1;background:#f8fafc;border-radius:8px;padding:6px 12px;font-weight:700;cursor:pointer">✕</button>'
      + '  </div>'
      + '  <div style="max-height:70vh;overflow:auto;background:#111827;text-align:center">'
      + '    <img id="pvImg" alt="" style="max-width:100%;height:auto;display:block;margin:0 auto">'
      + '  </div>'
      + '  <div style="padding:10px 16px;font-size:13px;color:#475569;display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap">'
      + '    <span id="pvMeta"></span>'
      + '    <span id="pvPrivacy" style="color:#065f46;font-weight:600"></span>'
      + '  </div>'
      + '</div>';
    document.body.appendChild(m);
    const close = () => { m.style.display = 'none'; };
    m.querySelector('#pvClose').addEventListener('click', close);
    m.addEventListener('click', e => { if (e.target === m) close(); });
    return m;
  }

  async function openViewer(receiptId, label) {
    try {
      const rec = await getPhoto(receiptId);
      if (!rec || !rec.dataUrl) {
        if (window.Shell && Shell.toast) Shell.toast(tr('此小票未保存原图', 'No original photo saved for this receipt'));
        return false;
      }
      const m = ensureViewerModal();
      m.querySelector('#pvTitle').textContent = label || tr('原票照片', 'Original Receipt Photo');
      m.querySelector('#pvImg').src = rec.dataUrl;
      const dt = rec.savedAt ? new Date(rec.savedAt).toISOString().slice(0, 10) : '';
      m.querySelector('#pvMeta').textContent = (dt ? dt + ' · ' : '') + fmtBytes(rec.bytes);
      m.querySelector('#pvPrivacy').textContent = tr('原图仅存本机，不上传云端', 'Stored locally only — never uploaded');
      m.style.display = 'flex';
      return true;
    } catch (e) {
      if (window.Shell && Shell.toast) Shell.toast(tr('此小票未保存原图', 'No original photo saved for this receipt'));
      return false;
    }
  }

  // ===== 2. Item History Search (Receipts Page) =====
  function parseReceiptDate(s) {
    if (window.Shell && Shell.parseDate) return Shell.parseDate(s);
    const d = String(s || '').replace(/\D/g, '');
    if (d.length < 8) return null;
    return new Date(+d.slice(0, 4), +d.slice(4, 6) - 1, +d.slice(6, 8));
  }


  const NAME_SYNONYMS = [
    ['披萨','pizza'],
    ['尿布','纸尿裤','diaper','diapers'],
    ['咖啡','coffee'],
    ['牛奶','milk','homo'],
    ['面巾纸','纸巾','卷纸','facial','tissue','towel','scotties'],
    ['腰果','坚果','杏仁','cashew','cashe','almond','nut','nuts'],
    ['鸡蛋','egg','eggs'],
    ['牛肉','beef'],
    ['鸡肉','chicken'],
    ['猪肉','pork'],
    ['三文鱼','salmon'],
    ['酸奶','yogurt','activia'],
    ['奶酪','芝士','cheese','cheddar','brie'],
    ['黄油','butter'],
    ['面包','可颂','bread','croissant'],
    ['大米','rice'],
    ['油','oil'],
    ['水','water'],
    ['巧克力','可可','热巧克力','chocolate','cocoa'],
    ['洗发','洗发水','shampoo'],
    ['洗衣','洗衣液','detergent','downy'],
    ['维生素','鱼油','vitamin'],
    ['苹果','apple'],['香蕉','banana'],['橙子','orange'],['葡萄','grape'],['草莓','strawberry'],['蓝莓','blueberry'],['樱桃','cherry'],['菠萝','pineapple'],
    ['虾','shrimp'],['香肠','sausage'],['培根','bacon'],
    ['可乐','coke','pepsi'],['果汁','juice'],['茶','tea']
  ];

  function catalogByCode(code) {
    const list = window.COSTCO_CATALOG;
    if (!Array.isArray(list) || !code) return null;
    return list.find(x => String(x.item_code || '') === String(code)) || null;
  }

  function synonymTerms(q) {
    const ql = String(q || '').trim().toLowerCase();
    const terms = new Set([ql]);
    for (const group of NAME_SYNONYMS) {
      const hit = group.some(t => {
        const tl = t.toLowerCase();
        return ql === tl || ql.includes(tl) || tl.includes(ql);
      });
      if (hit) group.forEach(t => terms.add(t.toLowerCase()));
    }
    return [...terms].filter(Boolean);
  }

  function itemMatchesHistoryQuery(code, name, q, isCodeQuery, ql) {
    if (isCodeQuery) return code === q || code.indexOf(q) === 0;
    if (code === q || code.indexOf(q) === 0) return true;
    const cat = catalogByCode(code);
    const hay = [name, cat && cat.name, cat && (cat.nameZh || cat.name_zh)].map(x => String(x || '').toLowerCase()).join(' ');
    if (hay.includes(ql)) return true;
    const terms = synonymTerms(q);
    return terms.some(t => t && hay.includes(t));
  }

  function searchReceipts(receipts, query, rangeDays) {
    const q = String(query || '').trim();
    if (!q) return null;
    const isCodeQuery = /^\d+$/.test(q);
    const ql = q.toLowerCase();
    const now = new Date();
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const limitDays = (rangeDays && rangeDays !== 'all') ? Number(rangeDays) : null;

    const matches = [];
    const receiptSet = new Set();
    let totalUnits = 0;

    for (const rec of (receipts || [])) {
      const dt = parseReceiptDate(rec.purchase_date);
      if (limitDays !== null && dt) {
        const diff = Math.round((todayStart - dt.getTime()) / DAY_MS);
        if (diff > limitDays) continue;
      }
      for (const it of (rec.items || [])) {
        if (it.is_discount || it.is_fee) continue;
        const code = String(it.item_code || '').trim();
        const name = String(it.item_name || '');
        const hit = itemMatchesHistoryQuery(code, name, q, isCodeQuery, ql);
        if (!hit) continue;
        const net = (window.MiniCost && typeof MiniCost.netPaid === 'function')
          ? MiniCost.netPaid(it)
          : (Number(it.price || 0) - Math.abs(Number(it.discount || 0)));
        receiptSet.add(String(rec.id));
        totalUnits += 1;
        matches.push({
          receiptId: rec.id,
          purchase_date: rec.purchase_date || '',
          store_code: rec.store_code || '',
          item_code: code,
          item_name: name,
          price: Number(it.price || 0),
          discount: it.discount,
          netPaid: Number.isFinite(net) ? Math.round(net * 100) / 100 : null
        });
      }
    }

    matches.sort((a, b) => String(b.purchase_date).localeCompare(String(a.purchase_date)));
    const prices = matches.map(m => m.netPaid).filter(v => v !== null && !isNaN(v));
    const minPrice = prices.length ? Math.min(...prices) : null;
    const maxPrice = prices.length ? Math.max(...prices) : null;
    const latestPrice = prices.length ? prices[0] : null;

    return {
      query: q,
      mode: isCodeQuery ? 'exact_code' : 'fuzzy_name',
      times: receiptSet.size,
      totalUnits,
      minPrice,
      maxPrice,
      latestPrice,
      prices,
      matches
    };
  }

  // ===== 3. Silent Lightweight discounts.json Fetch & Focused Home =====
  let _discMemory = null;

  function readCachedDiscounts() {
    try {
      const raw = localStorage.getItem(DISC_CACHE_KEY);
      if (!raw) return null;
      const obj = JSON.parse(raw);
      return obj && Array.isArray(obj.items) ? obj : null;
    } catch (e) { return null; }
  }

  async function loadDiscountsSnapshot() {
    if (_discMemory) return _discMemory;
    const cached = readCachedDiscounts();
    try {
      const res = await fetch('./discounts.json', { cache: 'no-cache' });
      if (res.ok) {
        const j = await res.json();
        if (j && Array.isArray(j.items)) {
          _discMemory = j;
          try {
            if (!cached || cached.version !== j.version) {
              localStorage.setItem(DISC_CACHE_KEY, JSON.stringify(j));
            }
          } catch (e) {}
          return _discMemory;
        }
      }
    } catch (e) {
      // Offline or fetch error: fall back silently to cache
    }
    _discMemory = cached || { version: 'offline-empty', updatedAt: '', count: 0, items: [] };
    return _discMemory;
  }

  function buildDiscountMap(snapshot) {
    const map = new Map();
    const items = (snapshot && Array.isArray(snapshot.items)) ? snapshot.items : [];
    for (const d of items) {
      if (!d || d.status === 'inactive') continue;
      const code = String(d.item_code || '').trim();
      if (!code) continue;
      map.set(code, d);
    }
    // In test mode, overlay MiniCost.testSales() so test items also have active dates
    if (window.MiniCost && MiniCost.testMode() && typeof MiniCost.testSales === 'function') {
      for (const s of (MiniCost.testSales() || [])) {
        const code = String(s.item_code || s.code || '').trim();
        if (!code) continue;
        map.set(code, {
          item_code: code,
          name: s.item_name || s.name || (map.get(code) && map.get(code).name) || '',
          regularPrice: s.regular_price != null ? Number(s.regular_price) : (map.get(code) ? map.get(code).regularPrice : null),
          salePrice: Number(s.sale_price ?? s.current_price ?? s.now ?? s.price ?? 0),
          saleFrom: s.sale_from || '',
          saleTo: s.sale_to || '',
          source: s.source || 'official',
          status: 'active'
        });
      }
    }
    return map;
  }

  function isCurrentlyValid(d) {
    return Boolean(d && d.saleTo && String(d.saleTo).trim() >= todayISO());
  }

  function matchWishlistDeals(wishlistItems, discountMap) {
    const out = [];
    for (const w of (wishlistItems || [])) {
      const code = String(w.item_code || '').trim();
      if (!code) continue; // Strict item_code matching only
      const d = discountMap.get(code);
      if (!d) continue;
      const salePrice = Number(d.salePrice);
      const refPrice = (w.price != null && w.price !== '') ? Number(w.price) : (d.regularPrice != null ? Number(d.regularPrice) : null);
      if (refPrice != null && salePrice >= refPrice) continue;
      out.push({
        item_code: code,
        item_name: w.item_name || d.name || code,
        refPrice,
        salePrice,
        saleTo: d.saleTo || '',
        validNow: isCurrentlyValid(d),
        source: d.source || 'official'
      });
    }
    return out;
  }

  function matchFrequentDeals(receipts, discountMap) {
    const now = new Date();
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const byCode = new Map();

    for (const rec of (receipts || [])) {
      const dt = parseReceiptDate(rec.purchase_date);
      if (dt) {
        const diff = Math.round((todayStart - dt.getTime()) / DAY_MS);
        if (diff > 365) continue;
      }
      const seenInReceipt = new Set();
      for (const it of (rec.items || [])) {
        if (it.is_discount || it.is_fee) continue;
        const code = String(it.item_code || '').trim();
        if (!code || seenInReceipt.has(code)) continue;
        seenInReceipt.add(code);
        const cur = byCode.get(code) || { count: 0, name: it.item_name || '', lastPaid: null };
        cur.count += 1;
        if (!cur.name && it.item_name) cur.name = it.item_name;
        const net = (window.MiniCost && typeof MiniCost.netPaid === 'function') ? MiniCost.netPaid(it) : Number(it.price || 0);
        if (Number.isFinite(net)) cur.lastPaid = net;
        byCode.set(code, cur);
      }
    }

    const out = [];
    for (const [code, info] of byCode.entries()) {
      if (info.count < 2) continue;
      const d = discountMap.get(code);
      if (!d) continue;
      out.push({
        item_code: code,
        item_name: info.name || d.name || code,
        buyCount: info.count,
        lastPaid: info.lastPaid,
        regularPrice: d.regularPrice,
        salePrice: Number(d.salePrice),
        saleTo: d.saleTo || '',
        validNow: isCurrentlyValid(d)
      });
    }
    return out;
  }

  function isFrequentEnabled() {
    const v = localStorage.getItem(FREQ_TOGGLE_KEY);
    return v === null ? true : v === '1';
  }
  function setFrequentEnabled(on) {
    try { localStorage.setItem(FREQ_TOGGLE_KEY, on ? '1' : '0'); } catch (e) {}
  }

  window.MiniCostV2 = {
    photos: {
      compressImageFile, savePhoto, getPhoto, listPhotos, photoStats,
      cleanupOlderThan, ensureTestSamplePhoto, openViewer, fmtBytes
    },
    history: { searchReceipts },
    discounts: {
      loadSnapshot: loadDiscountsSnapshot,
      buildDiscountMap,
      isCurrentlyValid,
      matchWishlistDeals,
      matchFrequentDeals,
      isFrequentEnabled,
      setFrequentEnabled
    },
    tr, esc
  };
})();
