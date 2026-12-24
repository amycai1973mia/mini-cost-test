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
    if (noted !== undefined && noted !== null && Math.abs(printed - Number(noted)) > 0.005) {
      // 12/11 备注小计是商品侧数字，和商品标价合计比，差额 0.30。不改原数。
      reasons.push('待核：备注小计 ' + Number(noted).toFixed(2) + ' 与商品标价合计 ' + printed.toFixed(2) + ' 差 $' + Math.abs(printed - Number(noted)).toFixed(2));
    } else if (sub !== null && Math.abs(expectSub - sub) > 0.005) {
      reasons.push('小计对不上：商品合计 ' + printed.toFixed(2) + ' − 折扣 ' + disc.toFixed(2) + ' + 费用 ' + fees.toFixed(2) + ' = ' + expectSub.toFixed(2) + '，记录小计 ' + sub.toFixed(2) + '，差 $' + Math.abs(expectSub - sub).toFixed(2));
    }
    const tax = num(rec.tax);
    const total = num(rec.total);
    const notesAreProductSide = noted !== undefined && noted !== null;
    if (!notesAreProductSide && sub !== null && tax !== null && total !== null && Math.abs(round2(sub + tax) - total) > 0.005) {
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
    if (!(base.now < paid - 0.004)) return { ...base, kind: 'none', reason: 'current_not_below_net_paid' };
    const days = daysBetween(dateOf(rec), asOf);
    const diff = round2(paid - base.now);
    if (days === null || days < 0) return { ...base, kind: 'none' };
    if (days <= 30) {
      return { ...base, kind: 'adjustment', refund: diff, days: days, deadline: addDays(dateOf(rec), 30), sale_from: sale.sale_from || '', sale_to: sale.sale_to || '' };
    }
    if (days <= 90) {
      return { ...base, kind: 'return_rebuy', refund: diff, difference: diff, days: days, deadline: addDays(dateOf(rec), 90), sale_from: sale.sale_from || '', sale_to: sale.sale_to || '' };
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
      subtotal: 90.93, subtotal_recorded_in_notes: 90.93, tax: 4.15, total: 101.95,
      needs_review: true,
      review_note: '待核：备注小计 90.93 与商品标价合计 91.23 差 $0.30，原数不改',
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
  // Pork Loin 只给 31097 一个更低现价，用来确认 31098 不会被同名误配。
  const SAMPLE_SALES = [
    { item_code: '2392786', item_name: 'PIZZA SINGLE', current_price: 13.99, sale_from: '2026-12-21', sale_to: '2027-01-17' },
    { item_code: '310062', item_name: 'PEPSI 32 PK', current_price: 12.99, sale_from: '2026-12-01', sale_to: '2026-12-22' },
    { item_code: '31097', item_name: 'PORK LOIN', current_price: 15.72 }
  ];

  const SAMPLE_AS_OF = '2026-12-24';

  function testMode() {
    try { return localStorage.getItem(TEST_KEY) === '1'; } catch (e) { return false; }
  }
  function setTestMode(on) {
    try { if (on) localStorage.setItem(TEST_KEY, '1'); else localStorage.removeItem(TEST_KEY); } catch (e) {}
  }
  function testReceipts() { return SAMPLE_RECEIPTS.map(r => JSON.parse(JSON.stringify(r))); }
  function testSales() { return SAMPLE_SALES.map(s => ({ ...s })); }

  function currentClassification() {
    if (!testMode()) return { adjustments: [], returnRebuy: [], skipped: [] };
    return classifyReceipts(testReceipts(), testSales(), SAMPLE_AS_OF);
  }

  window.MiniCost = {
    netPaid, daysBetween, addDays, receiptKey, dedupeReceipts, isDuplicateReceipt,
    reviewReceipt, findSale, classifyItem, classifyReceipts, productRows,
    SAMPLE_RECEIPTS, SAMPLE_SALES, SAMPLE_AS_OF,
    testMode, setTestMode, testReceipts, testSales, currentClassification
  };
})();
