// Mini Cost 增量（2026-12-24）：按货号精确匹配调价、30 天调价 / 31–90 天退货重买、
// 门店+日期+发票号去重、金额待核。测试小票只存在本机 localStorage，不写云端。
(function () {
  const TEST_KEY = 'mini_cost_test_mode';
  const DAY = 86400000;

  function round2(n) { return Math.round(Number(n) * 100) / 100; }
  function num(v) { if (v === '' || v === null || v === undefined) return null; const n = Number(v); return isNaN(n) ? null : n; }
  function codeOf(it) { return String((it && (it.item_code || it.code)) || '').trim(); }
  function nameOf(it) { return String((it && (it.item_name || it.name_printed || it.name)) || '').trim(); }

  // 实付 = 折后价。折扣挂在商品下，不把费用算进实付。
  function netPaid(it) {
    if (!it) return null;
    if (it.net_paid !== undefined && it.net_paid !== null && it.net_paid !== '') return round2(it.net_paid);
    const price = num(it.price !== undefined ? it.price : it.printed_price);
    if (price === null) return null;
    let disc = 0;
    if (Array.isArray(it.discounts) && it.discounts.length) {
      for (const d of it.discounts) disc += Math.abs(Number(d.amount) || 0);
    } else if (it.discount !== '' && it.discount !== undefined && it.discount !== null) {
      disc = Math.abs(Number(it.discount) || 0);
    } else if (it.instant_savings) {
      disc = Math.abs(Number(it.instant_savings) || 0);
    }
    return round2(price - disc);
  }

  function parseDay(s) {
    const d = String(s || '').replace(/\D/g, '');
    if (d.length < 8) return null;
    const y = +d.slice(0, 4), m = +d.slice(4, 6), dd = +d.slice(6, 8);
    if (!(m >= 1 && m <= 12 && dd >= 1 && dd <= 31)) return null;
    return Date.UTC(y, m - 1, dd);
  }
  function daysBetween(from, to) {
    const a = parseDay(from), b = parseDay(to);
    if (a === null || b === null) return null;
    return Math.round((b - a) / DAY);
  }
  function addDays(dateStr, n) {
    const a = parseDay(dateStr);
    if (a === null) return '';
    const d = new Date(a + n * DAY);
    const p = x => String(x).padStart(2, '0');
    return d.getUTCFullYear() + '-' + p(d.getUTCMonth() + 1) + '-' + p(d.getUTCDate());
  }


  function normDate(s) {
    const d = String(s || '').replace(/\D/g, '');
    if (d.length < 8) return '';
    return d.slice(0, 4) + '-' + d.slice(4, 6) + '-' + d.slice(6, 8);
  }
  function earlierDate(a, b) {
    if (!a) return b || '';
    if (!b) return a;
    return a < b ? a : b;
  }
  function priceEndingLabel(price) {
    if (price === null || price === undefined || price === '') return '';
    const s = Number(price).toFixed(2);
    if (s.endsWith('.97')) return '清仓特价';
    if (s.endsWith('.00')) return '门店清货';
    return '';
  }
  function sourceLabel(source) {
    if (source === 'official') return '官网优惠';
    if (source === 'in_store') return '店内实拍';
    if (source === 'community') return '网友分享';
    return '网友分享';
  }

  function invoiceOf(r) { return String((r && (r.invoice_number || r.invoice_no)) || '').trim(); }
  function storeOf(r) { return String((r && (r.store_code || r.store)) || '').trim(); }
  function dateOf(r) {
    const d = String((r && r.purchase_date) || '').replace(/\D/g, '');
    if (d.length < 8) return String((r && r.purchase_date) || '').trim();
    return d.slice(0, 4) + '-' + d.slice(4, 6) + '-' + d.slice(6, 8);
  }
  // 去重键：门店 + 日期 + 发票号。发票号单独相同不算重复。
  function receiptKey(r) { return storeOf(r) + '|' + dateOf(r) + '|' + invoiceOf(r); }
  function dedupeReceipts(list) {
    const seen = new Set();
    const out = [];
    for (const r of list || []) {
      const inv = invoiceOf(r);
      if (!inv) { out.push(r); continue; }
      const k = receiptKey(r);
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(r);
    }
    return out;
  }
  function isDuplicateReceipt(a, b) {
    const ia = invoiceOf(a), ib = invoiceOf(b);
    if (!ia || !ib) return false;
    return receiptKey(a) === receiptKey(b);
  }

  function productRows(rec) {
    return (rec.items || []).filter(it => !it.is_discount && !it.is_fee && it.kind !== 'fee' && it.kind !== 'discount');
  }

  function feeSum(rec) {
    let s = 0;
    const seen = [];
    for (const it of productRows(rec)) {
      for (const f of it.attached_fees || it.fees || []) s += Number(f.amount) || 0;
    }
    if (!s && Array.isArray(rec.fees)) for (const f of rec.fees) s += Number(f.amount) || 0;
    return round2(s);
  }
  function discountSum(rec) {
    let s = 0;
    for (const it of productRows(rec)) {
      if (Array.isArray(it.discounts) && it.discounts.length) {
        for (const d of it.discounts) s += Math.abs(Number(d.amount) || 0);
      } else if (it.discount !== '' && it.discount !== undefined && it.discount !== null) {
        s += Math.abs(Number(it.discount) || 0);
      }
    }
    return round2(s);
  }
  function printedSum(rec) {
    let s = 0;
    for (const it of productRows(rec)) s += Number(it.price !== undefined ? it.price : it.printed_price) || 0;
    return round2(s);
  }

  // 件数或金额对不上就标待核，不改原始数字。
  function reviewReceipt(rec) {
    const items = productRows(rec);
    const reasons = [];
    const count = rec.item_count;
    if (count !== null && count !== undefined && count !== '' && Number(count) !== items.length) {
      reasons.push('件数对不上：商品 ' + items.length + ' 行，票面 ' + count + ' 件');
    }
    const printed = printedSum(rec);
    const disc = discountSum(rec);
    const fees = feeSum(rec);
    const expectSub = round2(printed - disc + fees);
    const sub = num(rec.subtotal);
    const noted = rec.subtotal_recorded_in_notes;
    if (sub !== null && Math.abs(expectSub - sub) > 0.005) {
      reasons.push('小计对不上：商品合计 ' + printed.toFixed(2) + ' − 折扣 ' + disc.toFixed(2) + ' + 费用 ' + fees.toFixed(2) + ' = ' + expectSub.toFixed(2) + '，记录小计 ' + sub.toFixed(2) + '，差 $' + Math.abs(expectSub - sub).toFixed(2));
    }
    const tax = num(rec.tax);
    const total = num(rec.total);
    if (sub !== null && tax !== null && total !== null && Math.abs(round2(sub + tax) - total) > 0.005) {
      reasons.push('总计对不上：小计 ' + sub.toFixed(2) + ' + 税 ' + tax.toFixed(2) + ' ≠ 总计 ' + total.toFixed(2));
    }
    return { needs_review: reasons.length > 0 || !!rec.needs_review, reasons: reasons, printed_sum: printed, discount_sum: disc, fees_sum: fees, expected_subtotal: expectSub };
  }

  function saleCode(s) { return String((s && (s.item_code || s.code || s.sale_code)) || '').trim(); }
  function salePrice(s) { return num(s && (s.current_price !== undefined ? s.current_price : s.now)); }

  // 只按货号精确匹配。同名不同货号不配。
  function findSale(item, sales) {
    const code = codeOf(item);
    if (!code) return null;
    return (sales || []).find(s => saleCode(s) === code) || null;
  }

  function classifyItem(rec, item, sales, asOf) {
    const sale = findSale(item, sales);
    const paid = netPaid(item);
    const base = {
      receipt_id: rec.id,
      item_code: codeOf(item),
      item_name: nameOf(item),
      purchase_date: dateOf(rec),
      store_code: storeOf(rec),
      invoice_number: invoiceOf(rec),
      paid: paid,
      now: sale ? salePrice(sale) : null,
      matched: !!sale
    };
    if (!sale || paid === null || base.now === null) return { ...base, kind: 'none' };
    const saleFrom = normDate(sale.sale_from);
    const saleTo = normDate(sale.sale_to);
    const today = normDate(asOf);
    base.sale_from = saleFrom;
    base.sale_to = saleTo;
    base.source = sale.source || '';
    base.ending_label = priceEndingLabel(base.now);
    if (!(base.now < paid - 0.004)) return { ...base, kind: 'none', reason: 'current_not_below_net_paid' };
    if (saleFrom && today && today < saleFrom) {
      return { ...base, kind: 'none', reason: 'sale_not_started', reason_text: '优惠未开始，' + saleFrom + ' 起' };
    }
    if (saleTo && today && today > saleTo) {
      return { ...base, kind: 'none', reason: 'sale_ended', reason_text: '优惠已结束，截止 ' + saleTo };
    }
    const days = daysBetween(dateOf(rec), asOf);
    const diff = round2(paid - base.now);
    if (days === null || days < 0) return { ...base, kind: 'none' };
    if (days <= 30) {
      return { ...base, kind: 'adjustment', refund: diff, days: days, deadline: earlierDate(addDays(dateOf(rec), 30), saleTo) };
    }
    if (days <= 90) {
      return { ...base, kind: 'return_rebuy', refund: diff, difference: diff, days: days, deadline: earlierDate(addDays(dateOf(rec), 90), saleTo) };
    }
    return { ...base, kind: 'none', reason: 'past_90_days', days: days };
  }

  function classifyReceipts(receipts, sales, asOf) {
    const adjustments = [];
    const returnRebuy = [];
    const skipped = [];
    const list = dedupeReceipts(receipts || []);
    for (const rec of list) {
      productRows(rec).forEach((it, idx) => {
        const c = classifyItem(rec, it, sales, asOf);
        c.id = String(rec.id) + ':' + idx + ':' + c.item_code;
        c.row_index = idx;
        if (c.kind === 'adjustment') adjustments.push(c);
        else if (c.kind === 'return_rebuy') returnRebuy.push(c);
        else skipped.push(c);
      });
    }
    return { adjustments, returnRebuy, skipped };
  }

  function item(code, name, price, discount, fees, extra) {
    const o = { item_code: code, item_name: name, price: price, discount: discount ? -Math.abs(discount) : '', attached_fees: (fees || []).map(f => ({ fee_name: f.name, amount: f.amount })) };
    if (discount) o.discounts = [{ amount: Math.abs(discount) }];
    if (extra) Object.assign(o, extra);
    return o;
  }

  // 4 张真实小票 + 调价验收用的 12/04、10/08 披萨。数字来自 real_receipts_2w.json，不改原始金额。
  const SAMPLE_RECEIPTS = [
    {
      id: 'test-1211', test_sample: true, store_code: '255', store: 'Port Coquitlam #255',
      purchase_date: '2026-12-11', invoice_number: '203511', item_count: 7,
      subtotal: 97.80, tax: 4.15, total: 101.95,
      items: [
        item('84', 'COKE 32*355', 17.29, 0, [{ name: 'DEPOSIT CL', amount: 3.2 }]),
        item('310052', 'PEPSI 32 PK', 17.29, 0, [{ name: 'DEPOSIT CL', amount: 3.2 }]),
        item('339054', 'PF GOLDFISH', 13.99, 0),
        item('669', '5 DOZ EGGS', 19.99, 0),
        item('30859', 'CBTTA 9 GRN', 6.99, 0),
        item('2118759', 'BABY NAPPA', 5.99, 0),
        item('695035', 'ORGANIC HOMO', 9.69, 0, [{ name: 'ENVIRO FEE C', amount: 0.07 }, { name: 'DEPOSIT CL', amount: 0.1 }])
      ]
    },
    {
      id: 'test-1215', test_sample: true, store_code: '255', store: 'Port Coquitlam #255',
      purchase_date: '2026-12-15', invoice_number: '202179', item_count: 7,
      subtotal: 136.53, tax: 5.04, total: 141.57,
      items: [
        item('1774179', 'DWNY LT OCN', 24.99, 5),
        item('2446056', 'SCOTTIES', 27.99, 6),
        item('669', '5 DOZ EGGS', 19.99, 0),
        item('695035', 'ORGANIC HOMO', 9.69, 0, [{ name: 'ENVIRO FEE C', amount: 0.07 }, { name: 'DEPOSIT CL', amount: 0.1 }]),
        item('31097', 'PORK LOIN', 23.72, 6),
        item('326031', 'CHICKEN STRP', 16.99, 0),
        item('15071', 'KS COFFEE', 29.99, 0)
      ]
    },
    {
      id: 'test-1219', test_sample: true, store_code: '255', store: 'Port Coquitlam #255',
      purchase_date: '2026-12-19', invoice_number: '205115', item_count: 6,
      subtotal: 97.15, tax: 2.76, total: 99.91,
      items: [
        item('31098', 'PORK LOIN', 26.83, 6),
        item('313740', '**KS FACIAL*', 22.99, 0),
        item('695035', 'ORGANIC HOMO', 9.69, 0, [{ name: 'ENVIRO FEE C', amount: 0.07 }, { name: 'DEPOSIT CL', amount: 0.1 }]),
        item('1793017', 'KIMCHI 1.5KG', 10.99, 0),
        item('144480', 'ACTIVIA', 10.99, 0),
        item('1617507', 'KS UNS CASHE', 21.49, 0)
      ]
    },
    {
      id: 'test-1224', test_sample: true, store_code: '259', store: 'Langley #259',
      purchase_date: '2026-12-24', invoice_number: '207541', item_count: 4,
      subtotal: 89.96, tax: 7.44, total: 97.40,
      items: [
        item('366500', 'SOFTSOAP LS', 14.99, 0),
        item('1920495', 'KS DIAPER S6', 46.99, 0),
        item('2392786', 'PIZZA SINGLE', 17.99, 4),
        item('2392786', 'PIZZA SINGLE', 17.99, 4)
      ]
    },
    {
      id: 'test-1204', test_sample: true, companion: true, store_code: '548', store: 'Willingdon #548',
      purchase_date: '2026-12-04', invoice_number: '204006', item_count: 1,
      subtotal: 18.99, tax: 0, total: 18.99,
      note: '调价验收样例：12/04 披萨',
      items: [item('2392786', 'PIZZA SINGLE', 18.99, 0)]
    },
    {
      id: 'test-1008', test_sample: true, companion: true, store_code: '255', store: 'Port Coquitlam #255',
      purchase_date: '2026-10-08', invoice_number: '202549', item_count: 1,
      subtotal: 18.49, tax: 0, total: 18.49,
      note: '调价验收样例：10/08 披萨',
      items: [item('2392786', 'PIZZA SINGLE', 18.49, 0)]
    }
  ];

  // 内置测试现价。Pepsi 优惠货号是 310062，不是小票上的 310052。
  // 不给称重猪里脊 31097 虚设现价，默认 30 天可调价只剩 12/04 披萨。
  const SAMPLE_SALES = [
    { item_code: '2392786', item_name: 'PIZZA SINGLE', current_price: 13.99, sale_from: '2026-12-21', sale_to: '2027-01-17', source: 'official' },
    { item_code: '310062', item_name: 'PEPSI 32 PK', current_price: 13.99, sale_from: '2026-12-01', sale_to: '2026-12-22', source: 'official' }
  ];

  const SAMPLE_AS_OF = '2026-12-24';

  function urlTest() {
    try { return typeof location !== 'undefined' && new URLSearchParams(location.search).get('test') === '1'; } catch (e) { return false; }
  }
  function testMode() {
    if (urlTest()) { try { localStorage.setItem(TEST_KEY, '1'); } catch (e) {} return true; }
    try { return localStorage.getItem(TEST_KEY) === '1'; } catch (e) { return false; }
  }
  function setTestMode(on) {
    try { if (on) localStorage.setItem(TEST_KEY, '1'); else localStorage.removeItem(TEST_KEY); } catch (e) {}
    if (!on && urlTest()) {
      try {
        const u = new URL(location.href);
        u.searchParams.delete('test');
        history.replaceState(null, '', u.pathname + u.search + u.hash);
      } catch (e) {}
    }
  }

  const EXTRA_KEY = 'mini_cost_test_extra_receipts';
  const DEL_KEY = 'mini_cost_test_deleted_receipts';
  const WISH_KEY = 'mini_cost_test_wishlist';
  function readJSON(key, fallback) {
    try { const v = JSON.parse(localStorage.getItem(key) || 'null'); return v == null ? fallback : v; } catch (e) { return fallback; }
  }
  function writeJSON(key, val) { try { localStorage.setItem(key, JSON.stringify(val)); } catch (e) {} }
  function testReceipts() {
    const deleted = new Set((readJSON(DEL_KEY, []) || []).map(String));
    const extras = readJSON(EXTRA_KEY, []) || [];
    return SAMPLE_RECEIPTS.concat(extras).filter(r => !deleted.has(String(r.id))).map(r => JSON.parse(JSON.stringify(r)));
  }
  function addTestReceipt(rec) {
    const extras = readJSON(EXTRA_KEY, []) || [];
    const copy = JSON.parse(JSON.stringify(rec || {}));
    copy.id = copy.id || ('test-local-' + Date.now() + '-' + Math.random().toString(16).slice(2));
    copy.test_local = true;
    extras.push(copy);
    writeJSON(EXTRA_KEY, extras);
    return copy.id;
  }
  function deleteTestReceipt(id) {
    const deleted = readJSON(DEL_KEY, []) || [];
    if (!deleted.map(String).includes(String(id))) deleted.push(String(id));
    writeJSON(DEL_KEY, deleted);
    const extras = (readJSON(EXTRA_KEY, []) || []).filter(r => String(r.id) !== String(id));
    writeJSON(EXTRA_KEY, extras);
  }
  function clearTestReceipts() {
    const ids = SAMPLE_RECEIPTS.map(r => String(r.id)).concat((readJSON(EXTRA_KEY, []) || []).map(r => String(r.id)));
    writeJSON(DEL_KEY, ids);
    writeJSON(EXTRA_KEY, []);
  }
  function testWishAll() { return (readJSON(WISH_KEY, []) || []).map(r => ({ ...r })); }
  function testWishAdd(rec) {
    const all = testWishAll();
    if (rec.item_code && all.some(r => String(r.item_code) === String(rec.item_code))) return 'dup';
    const row = { ...rec, id: 'wish-' + Date.now() + '-' + Math.random().toString(16).slice(2), is_active: true };
    all.push(row);
    writeJSON(WISH_KEY, all);
    return 'ok';
  }
  function testWishDelete(id) {
    writeJSON(WISH_KEY, testWishAll().filter(r => String(r.id) !== String(id)));
  }
  function testSales() { return SAMPLE_SALES.map(s => ({ ...s })); }

  function currentClassification() {
    if (!testMode()) return { adjustments: [], returnRebuy: [], skipped: [] };
    return classifyReceipts(testReceipts(), testSales(), SAMPLE_AS_OF);
  }


  const AI_KEY = 'mini_cost_ai_config';
  function aiGetConfig() {
    const raw = readJSON(AI_KEY, null);
    const cfg = raw && typeof raw === 'object' ? raw : {};
    return {
      enabled: !!cfg.enabled,
      endpoint: String(cfg.endpoint || ''),
      apiKey: String(cfg.apiKey || '')
    };
  }
  function aiSaveConfig(cfg) {
    const next = {
      enabled: !!(cfg && cfg.enabled),
      endpoint: String((cfg && cfg.endpoint) || '').trim(),
      apiKey: String((cfg && cfg.apiKey) || '')
    };
    writeJSON(AI_KEY, next);
    return aiStatus();
  }
  function aiClearConfig() {
    try { localStorage.removeItem(AI_KEY); } catch (e) {}
    return aiStatus();
  }
  function aiConfigured() {
    const c = aiGetConfig();
    return !!(c.endpoint && c.apiKey);
  }
  function aiIsReady() {
    const c = aiGetConfig();
    return !!(c.enabled && c.endpoint && c.apiKey);
  }
  function aiStatus() {
    const c = aiGetConfig();
    if (!c.endpoint && !c.apiKey) return '未配置';
    if (c.enabled && c.endpoint && c.apiKey) return '已启用';
    return '已配置，等待启用';
  }
  async function aiParseReceiptImage(fileOrDataUrl, config) {
    const cfg = config || aiGetConfig();
    if (!(cfg && cfg.enabled && cfg.endpoint && cfg.apiKey)) {
      return { ok: false, reason: 'not_ready', message: 'AI 模块已预留，配置 API 后即可使用' };
    }
    // 预留：以后在这里调用真实 API，再把结果交给现有核对页。现在不发请求，也不记录 API Key。
    return { ok: false, reason: 'not_implemented', message: 'AI 模块已预留，配置 API 后即可使用' };
  }


  const CATALOG_KEY = 'mini_cost_master_catalog';
  const CATALOG_TEST_KEY = 'mini_cost_test_master_catalog';
  const CATALOG_SEED = [
    { item_code: '84', name: 'COKE 32*355' },
    { item_code: '310052', name: 'PEPSI 32 PK' },
    { item_code: '339054', name: 'PF GOLDFISH' },
    { item_code: '669', name: '5 DOZ EGGS' },
    { item_code: '30859', name: 'CBTTA 9 GRN' },
    { item_code: '2118759', name: 'BABY NAPPA' },
    { item_code: '695035', name: 'ORGANIC HOMO' },
    { item_code: '1774179', name: 'DWNY LT OCN' },
    { item_code: '2446056', name: 'SCOTTIES' },
    { item_code: '31097', name: 'PORK LOIN' },
    { item_code: '326031', name: 'CHICKEN STRP' },
    { item_code: '15071', name: 'KS COFFEE' },
    { item_code: '31098', name: 'PORK LOIN' },
    { item_code: '313740', name: 'KS FACIAL' },
    { item_code: '1793017', name: 'KIMCHI 1.5KG' },
    { item_code: '144480', name: 'ACTIVIA' },
    { item_code: '1617507', name: 'KS UNS CASHE' },
    { item_code: '366500', name: 'SOFTSOAP LS' },
    { item_code: '1920495', name: 'KS DIAPER S6' },
    { item_code: '2392786', name: 'PIZZA SINGLE' }
  ];
  function catalogKey() { return testMode() ? CATALOG_TEST_KEY : CATALOG_KEY; }
  let _catalogCache = null;
  let _catalogCacheKey = '';
  function catalogLoad() {
    const fileLen = Array.isArray(window.COSTCO_CATALOG) ? window.COSTCO_CATALOG.length : 0;
    const key = catalogKey() + ':' + fileLen;
    if (_catalogCache && _catalogCacheKey === key) return _catalogCache;
    const saved = readJSON(catalogKey(), null);
    const map = {};
    const fileRows = Array.isArray(window.COSTCO_CATALOG) ? window.COSTCO_CATALOG : [];
    for (const row of fileRows) {
      if (!row || !row.item_code) continue;
      const rec = { item_code: String(row.item_code), barcode: String(row.barcode || ''), name: String(row.name || '') };
      for (const k of ['regularPrice','salePrice','discountAmount','saleTo','priceSource','saleSource']) if (row[k] !== undefined && row[k] !== null && row[k] !== '') rec[k] = row[k];
      map['c:' + rec.item_code] = rec;
      if (rec.barcode) map['b:' + rec.barcode] = rec;
    }
    for (const row of CATALOG_SEED) {
      // 已核对的小票标准名优先于库里可能认错的简称
      const prev = map['c:' + row.item_code] || {};
      map['c:' + row.item_code] = { ...prev, item_code: row.item_code, barcode: row.barcode || prev.barcode || '', name: row.name };
    }
    if (saved && typeof saved === 'object') {
      for (const k of Object.keys(saved)) {
        const prev = map[k] || {};
        const rec = { ...prev, ...(saved[k] || {}) };
        for (const pk of ['regularPrice','salePrice','discountAmount','saleTo','priceSource','saleSource']) {
          if ((rec[pk] === undefined || rec[pk] === null || rec[pk] === '') && prev[pk] !== undefined) rec[pk] = prev[pk];
        }
        map[k] = rec;
        if (rec && rec.barcode) map['b:' + rec.barcode] = rec;
      }
    }
    _catalogCache = map;
    _catalogCacheKey = key;
    return map;
  }
  function catalogSave(map) { writeJSON(catalogKey(), map); _catalogCache = null; }
  function catalogLookup(q) {
    const map = catalogLoad();
    const code = String((q && (q.item_code || q.code)) || '').trim();
    const barcode = String((q && q.barcode) || '').trim();
    if (code && map['c:' + code]) return { ...map['c:' + code], matched_by: 'item_code', catalog_match: 'local' };
    if (barcode && map['b:' + barcode]) return { ...map['b:' + barcode], matched_by: 'barcode', catalog_match: 'local' };
    if (barcode && map['c:' + barcode]) return { ...map['c:' + barcode], matched_by: 'barcode', catalog_match: 'local' };
    return null;
  }
  function nameIncomplete(name) {
    const n = String(name || '').trim();
    if (!n || n.length < 3) return true;
    if (/[?？]/.test(n)) return true;
    if (/没看清|未识别/.test(n)) return true;
    const letters = (n.match(/[A-Za-z\u4e00-\u9fff]/g) || []).length;
    return letters < 2;
  }
  function catalogEnrichItems(items) {
    return (items || []).map(it => {
      if (!it || it.is_discount || it.is_fee) return it;
      const hit = catalogLookup({ item_code: it.item_code || it.code, barcode: it.barcode });
      if (!hit) return it;
      const out = { ...it, catalog_match: 'local' };
      if (nameIncomplete(it.item_name || it.name)) {
        out.ocr_name = it.item_name || it.name || '';
        out.item_name = hit.name;
      } else if (!out.ocr_name && String(it.item_name || '') !== hit.name) {
        out.ocr_name = it.item_name || '';
      }
      if (!out.item_code && hit.item_code) out.item_code = hit.item_code;
      return out;
    });
  }
  function catalogUpsertFromReceipt(receipt) {
    const map = catalogLoad();
    for (const it of productRows(receipt || {})) {
      const code = codeOf(it);
      const barcode = String(it.barcode || '').trim();
      const name = nameOf(it);
      if (!name || nameIncomplete(name)) continue;
      if (!code && !barcode) continue;
      const row = { item_code: code, barcode: barcode, name: name };
      const paid = Number(it.price);
      const sav = Number(it.instant_savings || it.discount || 0);
      if (Number.isFinite(paid) && paid > 0) {
        row.regularPrice = Math.round(paid * 100) / 100;
        row.priceSource = 'receipt';
        if (Number.isFinite(sav) && sav > 0) {
          row.salePrice = Math.round((paid - sav) * 100) / 100;
          row.discountAmount = Math.round(sav * 100) / 100;
          row.saleSource = 'receipt';
        }
      }
      if (code) map['c:' + code] = { ...(map['c:' + code] || {}), ...row };
      if (barcode) map['b:' + barcode] = { ...(map['b:' + barcode] || {}), ...row };
    }
    catalogSave(map);
    return map;
  }

  function catalogSuggest(query, limit) {
    const q = String(query || '').trim();
    if (!q) return [];
    const map = catalogLoad();
    const rows = [];
    const seen = {};
    for (const k of Object.keys(map)) {
      if (k.indexOf('c:') !== 0) continue;
      const rec = map[k];
      if (!rec || !rec.item_code || seen[rec.item_code]) continue;
      seen[rec.item_code] = 1;
      rows.push(rec);
    }
    const ql = q.toLowerCase();
    const prefix = [], contain = [], named = [];
    for (const rec of rows) {
      const code = String(rec.item_code);
      const name = String(rec.name || '');
      if (code.indexOf(q) === 0) prefix.push(rec);
      else if (code.indexOf(q) > 0) contain.push(rec);
      else if (name.toLowerCase().indexOf(ql) >= 0) named.push(rec);
    }
    const byCode = (a, b) => String(a.item_code).localeCompare(String(b.item_code), undefined, { numeric: true });
    prefix.sort(byCode); contain.sort(byCode); named.sort(byCode);
    return prefix.concat(contain, named).slice(0, Math.max(1, Math.min(8, limit || 8))).map(rec => ({ item_code: String(rec.item_code), name: String(rec.name || ''), barcode: String(rec.barcode || '') }));
  }

  function catalogList() {
    const map = catalogLoad();
    const saved = readJSON(catalogKey(), null) || {};
    const base = {};
    const fileRows = Array.isArray(window.COSTCO_CATALOG) ? window.COSTCO_CATALOG : [];
    for (const row of fileRows) if (row && row.item_code) base[String(row.item_code)] = 1;
    for (const row of CATALOG_SEED) base[String(row.item_code)] = 1;
    const out = [];
    const seen = {};
    for (const k of Object.keys(map)) {
      if (k.indexOf('c:') !== 0 && k.indexOf('b:') !== 0) continue;
      const rec = map[k];
      if (!rec) continue;
      const code = String(rec.item_code || '').trim();
      const barcode = String(rec.barcode || '').trim();
      const id = code ? 'c:' + code : (barcode ? 'b:' + barcode : '');
      if (!id || seen[id]) continue;
      seen[id] = 1;
      const learned = !!(code && saved['c:' + code]) || !!(barcode && saved['b:' + barcode]);
      const origin = (code && base[code]) ? 'catalog' : (learned ? 'receipt' : 'catalog');
      const fileHit = (window.COSTCO_CATALOG || []).find ? null : null;
      const priced = { ...(code && Array.isArray(window.COSTCO_CATALOG) ? (window.COSTCO_CATALOG.find(x => String(x.item_code) === code) || {}) : {}), ...rec };
      out.push({ item_code: code, name: String(rec.name || ''), barcode: barcode, origin: origin, regularPrice: priced.regularPrice ?? null, salePrice: priced.salePrice ?? null, discountAmount: priced.discountAmount ?? null, saleTo: priced.saleTo || '' });
    }
    out.sort((a, b) => String(a.item_code || a.barcode).localeCompare(String(b.item_code || b.barcode), undefined, { numeric: true }));
    return out;
  }
  function catalogSearch(query) {
    const all = catalogList();
    const q = String(query || '').trim();
    if (!q) return all;
    const ql = q.toLowerCase();
    const exact = [], prefix = [], contain = [], named = [], bars = [];
    for (const rec of all) {
      const code = String(rec.item_code || '');
      const name = String(rec.name || '').toLowerCase();
      const barcode = String(rec.barcode || '');
      if (code === q) exact.push(rec);
      else if (code.indexOf(q) === 0) prefix.push(rec);
      else if (code.indexOf(q) > 0) contain.push(rec);
      else if (barcode && barcode.indexOf(q) >= 0) bars.push(rec);
      else if (name.indexOf(ql) >= 0) named.push(rec);
    }
    return exact.concat(prefix, contain, bars, named);
  }
  async function catalogLookupCloud() { return null; }

  window.MiniCost = {
    netPaid, daysBetween, addDays, receiptKey, dedupeReceipts, isDuplicateReceipt,
    reviewReceipt, findSale, classifyItem, classifyReceipts, productRows,
    priceEndingLabel, sourceLabel, earlierDate,
    SAMPLE_RECEIPTS, SAMPLE_SALES, SAMPLE_AS_OF,
    testMode, setTestMode, testReceipts, testSales, currentClassification,
    addTestReceipt, deleteTestReceipt, clearTestReceipts,
    testWishAll, testWishAdd, testWishDelete,
    masterCatalog: { lookup: catalogLookup, suggest: catalogSuggest, list: catalogList, search: catalogSearch, enrichItems: catalogEnrichItems, upsertFromReceipt: catalogUpsertFromReceipt, lookupCloud: catalogLookupCloud, size: function(){ const m=catalogLoad(); return Object.keys(m).filter(k=>k.indexOf('c:')===0).length; } },
    aiReceiptParser: { getConfig: aiGetConfig, saveConfig: aiSaveConfig, clearConfig: aiClearConfig, isReady: aiIsReady, status: aiStatus, parseReceiptImage: aiParseReceiptImage }
  };
})();
