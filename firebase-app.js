// Costco 小票助手 —— 云端总库（Firebase）共用模块
import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js';
import { getAuth, onAuthStateChanged, GoogleAuthProvider, signInWithPopup, signInWithRedirect, getRedirectResult, signOut } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js';
import { getFirestore, collection, addDoc, getDocs, deleteDoc, doc, query, where, serverTimestamp } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js';

const app = initializeApp({
  apiKey: 'AIzaSyCOEJMsFCO0SPMMG3QC6F3d0pZm1D3PExE',
  authDomain: 'costco-price-app-amy.firebaseapp.com',
  projectId: 'costco-price-app-amy',
  storageBucket: 'costco-price-app-amy.firebasestorage.app',
  messagingSenderId: '594204398090',
  appId: '1:594204398090:web:8f10e36a5e4c5fdcbc45f3'
});
const auth = getAuth(app);
const db = getFirestore(app);

let firstState;
const ready = new Promise(r => { firstState = r; });
onAuthStateChanged(auth, u => { firstState(u); });

// 2026-12-15：按 Amy 要求改为「用 Google 账号登录」，不再用邮箱 + 密码，也不再注册。
const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

// 从 Google 跳转回来时，取出登录结果（用 signInWithRedirect 时才会有）
const redirectDone = getRedirectResult(auth).catch(e => { window.__googleRedirectError = e; return null; });

const tr = (k, v) => (window.I18N ? window.I18N.T(k, v) : k);
// 同一页面多处同时要登录时，只弹一个登录框
let _overlayP = null;
function overlay() {
  if (_overlayP) return _overlayP;
  return (_overlayP = new Promise(resolve => {
    const d = document.createElement('div');
    d.id = 'cloudLogin';
    d.style.cssText = 'position:relative;z-index:5;margin:8px 12px;background:#fff;border:1px solid #cbd5e1;border-radius:12px;padding:10px 12px;box-shadow:0 1px 4px rgba(15,23,42,.08)';
    d.innerHTML = '<div style="font-size:15px;line-height:1.45">'
      + '<div style="font-size:24px;font-weight:700;margin-bottom:6px">' + tr('登录 Mini Cost') + '</div>'
      + '<p style="font-size:15px;color:#555;margin:0 0 10px">' + tr('用 Google 账号登录后，小票和待购会存进云端，换手机也能查到。') + '</p>'
      + '<button id="clGoogle" style="width:100%;font-size:16px;padding:10px;margin-top:6px;min-height:44px;background:#fff;color:#1f1f1f;border:2px solid #747775;border-radius:12px;display:flex;align-items:center;justify-content:center;gap:10px">'
      + '<svg width="22" height="22" viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9.1 3.6l6.8-6.8C35.8 2.4 30.3 0 24 0 14.6 0 6.5 5.4 2.6 13.2l7.9 6.2C12.4 13.6 17.7 9.5 24 9.5z"/><path fill="#4285F4" d="M46.5 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.7c-.6 3-2.3 5.5-4.8 7.2l7.7 6c4.5-4.2 6.9-10.3 6.9-17.7z"/><path fill="#FBBC05" d="M10.5 28.6c-.5-1.4-.8-3-.8-4.6s.3-3.2.8-4.6l-7.9-6.2C.9 16.4 0 20.1 0 24s.9 7.6 2.6 10.8l7.9-6.2z"/><path fill="#34A853" d="M24 48c6.3 0 11.6-2.1 15.5-5.7l-7.7-6c-2.1 1.4-4.9 2.3-7.8 2.3-6.3 0-11.6-4.1-13.5-9.9l-7.9 6.2C6.5 42.6 14.6 48 24 48z"/></svg>'
      + tr('用 Google 账号登录') + '</button>'
      + '<p id="clMsg" style="color:#b00020;font-size:16px;min-height:1em"></p></div>';
    document.body.insertBefore(d, document.body.firstChild);
    const msg = t => { d.querySelector('#clMsg').textContent = t; };
    const errTxt = e => {
      const c = (e && e.code) || '';
      if (/popup-closed-by-user|cancelled-popup-request/.test(c)) return tr('登录窗口关掉了，请再点一次。');
      if (/unauthorized-domain/.test(c)) return tr('这个网址还没被允许登录，请联系管理员。');
      if (/operation-not-allowed/.test(c)) return tr('Google 登录还没在后台打开，请联系管理员。');
      if (/network-request-failed/.test(c)) return tr('网络不通，请检查网络后再试。');
      return tr('没成功：{e}', { e: (e && e.message || e) });
    };
    redirectDone.then(r => { if (r && r.user) { d.remove(); resolve(r.user); } else if (window.__googleRedirectError) { msg(errTxt(window.__googleRedirectError)); } });
    d.querySelector('#clGoogle').onclick = async () => {
      msg(tr('请在 Google 窗口里选账号…'));
      try {
        const c = await signInWithPopup(auth, googleProvider);
        d.remove(); resolve(c.user);
      } catch (e) {
        const c = (e && e.code) || '';
        if (/popup-blocked|operation-not-supported-in-this-environment|web-storage-unsupported/.test(c)) {
          msg(tr('正在跳转到 Google 登录…'));
          try { await signInWithRedirect(auth, googleProvider); } catch (e2) { msg(errTxt(e2)); }
          return;
        }
        msg(errTxt(e));
      }
    };
  }));
}

function showLoginBanner() {
  if (isTestEntry()) return;
  if (auth.currentUser) return;
  if (document.getElementById('cloudLogin')) return;
  overlay();
}
onAuthStateChanged(auth, u => {
  const d = document.getElementById('cloudLogin');
  if (u && d) d.remove();
  if (!u) showLoginBanner();
});

async function requireUser() {
  const u = (await ready) || auth.currentUser;
  return u || overlay();
}

function nowISO() { const d = new Date(), p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`; }
function clean(o) { return JSON.parse(JSON.stringify(o, (k, v) => v === undefined ? null : v)); }

function isTestEntry() {
  try { return new URLSearchParams(location.search).get('test') === '1' || localStorage.getItem('mini_cost_test_mode') === '1'; } catch (e) { return false; }
}
async function listMine(col) {
  const u = (await ready) || auth.currentUser;
  if (!u) { showLoginBanner(); return []; }
  const s = await getDocs(query(collection(db, col), where('userId', '==', u.uid)));
  return s.docs.map(x => ({ ...x.data(), id: x.id }));
}

window.Cloud = {
  ready, requireUser,
  user: () => auth.currentUser,
  logout: () => signOut(auth),
  // 小票：商品明细（含每件的折扣、环保费、押金）嵌在 items 数组里
  async receiptsAll() { return (await listMine('receipts')).sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))); },
  async receiptAdd(rec) {
    const u = await requireUser();
    const r = clean({ ...rec }); delete r.id;
    r.userId = u.uid; r.created_at = r.created_at || nowISO(); r.server_time = serverTimestamp();
    const ref = await addDoc(collection(db, 'receipts'), r); return ref.id;
  },
  async receiptDelete(id) { await requireUser(); await deleteDoc(doc(db, 'receipts', String(id))); },
  // 待购：只有商品代码、名称、价格
  async wishAll() { return (await listMine('wishlist')).filter(r => r.is_active !== false).sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))); },
  async wishAdd(rec) {
    const u = await requireUser();
    const all = await this.wishAll();
    if (rec.item_code && all.some(r => r.item_code === rec.item_code)) return 'dup';
    const p = parseFloat(rec.price);
    await addDoc(collection(db, 'wishlist'), {
      userId: u.uid, item_code: String(rec.item_code || ''), item_name: String(rec.item_name || ''),
      price: isNaN(p) ? null : p, source: String(rec.source || 'manual'), created_at: rec.created_at || nowISO(), is_active: true
    });
    return 'ok';
  },
  async wishDelete(id) { await requireUser(); await deleteDoc(doc(db, 'wishlist', String(id))); }
};
window.dispatchEvent(new Event('cloud-ready'));
