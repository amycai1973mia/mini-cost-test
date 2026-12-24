// 方案 A（2026-12-16）共用：底部三个标签、底部弹出面板、提示条、日期金额格式、调价期计算。
(function(){
const T=(k,v)=>window.I18N?I18N.T(k,v):k;
const DAY=86400000;
function parseDate(s){ const d=String(s||'').replace(/\D/g,''); if(d.length<8) return null; const y=+d.slice(0,4),m=+d.slice(4,6),dd=+d.slice(6,8); if(!(m>=1&&m<=12&&dd>=1&&dd<=31)) return null; return new Date(y,m-1,dd); }
function today(){ const n=new Date(); return new Date(n.getFullYear(),n.getMonth(),n.getDate()); }
// Costco 调价期：购买后 30 天内。购买当天算第 0 天，所以 12/15 买、12/16 看时「剩 29 天」。
function daysLeft(dateStr){ const d=parseDate(dateStr); if(!d) return null; return 30-Math.round((today()-d)/DAY); }
function deadline(dateStr){ const d=parseDate(dateStr); if(!d) return null; return new Date(d.getTime()+30*DAY); }
function isEn(){ return window.I18N&&I18N.lang()==='en'; }
const MON=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
const p2=n=>String(n).padStart(2,'0');
function fmtShort(d){ if(!d) return '—'; return isEn()? MON[d.getMonth()]+' '+d.getDate() : p2(d.getMonth()+1)+'/'+p2(d.getDate()); }
function fmtFull(d){ if(!d) return '—'; return isEn()? MON[d.getMonth()]+' '+d.getDate()+', '+d.getFullYear() : d.getFullYear()+'/'+p2(d.getMonth()+1)+'/'+p2(d.getDate()); }
function fmtMonth(d){ if(!d) return T('日期没填'); return isEn()? MON[d.getMonth()]+' '+d.getFullYear() : d.getFullYear()+' 年 '+(d.getMonth()+1)+' 月'; }
function money(n){ if(n===null||n===undefined||n===''||isNaN(Number(n))) return '—'; return '$'+Number(n).toFixed(2); }
function leftChip(dateStr){ const n=daysLeft(dateStr); if(n===null) return ''; if(n<0) return '<span class="chip grey">'+esc(T('已过 30 天'))+'</span>'; return '<span class="chip blue">'+esc(T('剩 {n} 天',{n}))+'</span>'; }
function esc(s){ const d=document.createElement('div'); d.textContent=String(s??''); return d.innerHTML; }
// 调价数据：打折数据接入后由数据源填 window.CPA_ADJUSTMENTS（每项：id、receipt_id、item_code、item_name、purchase_date、store_code、paid、now、refund、sale_from、sale_to、source、note）。
// 现在还没有打折数据源，所以默认是空的；用户点「标记已调价」后存在本机，不再出现在待处理里。
function adjustedSet(){ try{ return new Set(JSON.parse(localStorage.getItem('cpa_adjusted')||'[]')); }catch(e){ return new Set(); } }
function loadAdjustments(){ const done=adjustedSet(); return (Array.isArray(window.CPA_ADJUSTMENTS)?window.CPA_ADJUSTMENTS:[]).filter(a=>a&&!done.has(String(a.id))); }
function markAdjusted(id){ const s=adjustedSet(); s.add(String(id)); localStorage.setItem('cpa_adjusted',JSON.stringify([...s])); }
// 底部三个标签：调价 · 小票 · 待购
const TABS=[{k:'adjust',i:'🏷️',zh:'调价',href:'./index.html'},{k:'receipts',i:'🧾',zh:'小票',href:'./index.html?view=receipts'},{k:'wishlist',i:'🛒',zh:'待购',href:'./wishlist.html'}];
function tabbar(active){
  let bar=document.getElementById('tabbar');
  if(!bar){ bar=document.createElement('nav'); bar.id='tabbar'; bar.className='tabbar'; bar.setAttribute('aria-label','tabs'); document.body.appendChild(bar); }
  bar.innerHTML='<div class="tabs">'+TABS.map(t=>'<a class="tab'+(t.k===active?' on':'')+'" data-tab="'+t.k+'" href="'+t.href+'"><span class="i">'+t.i+'</span><span>'+esc(T(t.zh))+'</span></a>').join('')+'</div>';
  if(window.MiniCost&&MiniCost.testMode()){ bar.querySelectorAll('a.tab').forEach(a=>{ const u=new URL(a.getAttribute('href'), location.href); u.searchParams.set('test','1'); a.setAttribute('href', u.pathname.split('/').pop()+u.search); }); }
  bar.querySelectorAll('a.tab').forEach(a=>a.addEventListener('click',e=>{
    const k=a.dataset.tab;
    if(typeof Shell.onTab==='function'){ const handled=Shell.onTab(k,e); if(handled){ e.preventDefault(); return; } }
    if(typeof Shell.beforeLeave==='function' && !Shell.beforeLeave()){ e.preventDefault(); }
  }));
}
function setActiveTab(k){ document.querySelectorAll('#tabbar a.tab').forEach(a=>a.classList.toggle('on',a.dataset.tab===k)); }
function openSheet(id){ const s=document.getElementById(id); if(s) s.classList.add('open'); }
function closeSheet(id){ const s=document.getElementById(id); if(s) s.classList.remove('open'); }
document.addEventListener('click',e=>{ const w=e.target.classList&&e.target.classList.contains('sheetwrap')?e.target:null; if(w) w.classList.remove('open'); const c=e.target.closest&&e.target.closest('[data-close-sheet]'); if(c){ const sw=c.closest('.sheetwrap'); if(sw) sw.classList.remove('open'); } });
let _tt=null;
function toast(msg){ let t=document.getElementById('toast'); if(!t){ t=document.createElement('div'); t.id='toast'; t.className='toast'; t.setAttribute('role','status'); document.body.appendChild(t); } t.textContent=msg; t.classList.add('show'); clearTimeout(_tt); _tt=setTimeout(()=>t.classList.remove('show'),3500); }
window.Shell={parseDate,daysLeft,deadline,fmtShort,fmtFull,fmtMonth,money,leftChip,esc,loadAdjustments,markAdjusted,tabbar,setActiveTab,openSheet,closeSheet,toast,onTab:null,beforeLeave:null};
})();
