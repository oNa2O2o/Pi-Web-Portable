// Pi Web Portable · official Codex allowance + last OpenAI response usage.
// Only same-origin Pi Web APIs. No credential handling or persistent storage.
(() => {
  'use strict';
  if (window.__piWebGptUsage) return;
  window.__piWebGptUsage = true;
  const $ = (s, root = document) => root.querySelector(s);
  const make = (tag, cls, text) => {
    const n = document.createElement(tag);
    n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  };
  const button = (cls, text) => Object.assign(make('button', cls, text), { type: 'button' });
  const css = make('style', '', `
  .gu-wrap{position:relative;height:28px;width:100%;min-width:0;display:flex;align-items:center;container-type:inline-size}
  .gu-badge,.gu-action{font:inherit;background:transparent;border:0;cursor:pointer;color:var(--text-muted);border-radius:7px}
  .gu-badge{display:inline-flex;align-items:center;gap:8px;height:26px;padding:0 5px;white-space:nowrap;font-size:11px;line-height:16px;font-variant-numeric:tabular-nums;max-width:100%;overflow:hidden}
  .gu-badge:hover,.gu-badge[aria-expanded=true],.gu-action:hover{background:color-mix(in srgb,currentColor 8%,transparent)}
  .gu-badge:focus-visible,.gu-action:focus-visible{outline:2px solid var(--accent,#679aff);outline-offset:-2px}
  .gu-dot{width:6px;height:6px;border-radius:50%;background:currentColor;flex:none}
  .gu-item{display:flex;align-items:center;gap:4px}.gu-label{color:var(--text-dim)}
  .gu-ok{color:light-dark(#087454,#65d9b0)}.gu-warn{color:light-dark(#a15c00,#f3b65b)}.gu-low{color:light-dark(#c1323e,#ff8388)}
  .gu-link{color:var(--accent,#82abfa)}
  @container (width < 174px){.gu-extra{display:none}.gu-badge{gap:5px;padding:0 2px}}
  @container (width < 133px){.gu-normal{display:none}.gu-badge{gap:4px}}
  @container (width < 47px){.gu-item{display:none}.gu-dot{width:9px;height:9px}}
  #gu-panel{box-sizing:border-box;position:fixed;z-index:2147482000;width:min(304px,calc(100vw - 16px));padding:14px 15px;border:1px solid var(--border,#8885);border-radius:14px;background:var(--bg-elevated,var(--bg,Canvas));color:var(--text,CanvasText);box-shadow:0 10px 34px #0003;font:12px/1.55 var(--font-ui,system-ui),sans-serif;font-variant-numeric:tabular-nums;overflow:auto;overscroll-behavior:contain}
  #gu-panel[hidden],#gu-panel [hidden]{display:none!important}
  #gu-panel .gu-row{display:flex;align-items:center;justify-content:space-between;gap:8px}
  #gu-panel strong{font-size:13px;font-weight:600}.gu-action{padding:4px 7px;color:var(--accent,#6496e2)}
  .gu-action:disabled{cursor:wait;opacity:.6}.gu-sub{color:var(--text-dim);font-size:11px;margin-top:3px}
  .gu-block{margin-top:10px}.gu-track{height:5px;margin:6px 0;background:color-mix(in srgb,currentColor 12%,transparent);border-radius:5px;overflow:hidden}
  .gu-track div{height:100%;border-radius:inherit;background:currentColor}.gu-bottom{border-top:1px solid var(--border,#8884);padding-top:9px;margin-top:12px}
  #gu-panel a{color:var(--accent,#6496e2);text-decoration:none}#gu-panel a:hover{text-decoration:underline}
  .gu-target{outline:2px solid var(--accent,#6496e2)!important;outline-offset:-2px;border-radius:6px}`);
  document.head.append(css);
  const wrap = make('div','gu-wrap'), badge = button('gu-badge');
  wrap.append(badge);
  const panel = make('section','');
  panel.id = 'gu-panel'; panel.hidden = true;
  panel.setAttribute('role','dialog'); panel.setAttribute('aria-label','GPT 用量');
  badge.setAttribute('aria-controls',panel.id); badge.setAttribute('aria-expanded','false');
  badge.setAttribute('aria-haspopup','dialog');
  const top = make('div','gu-row'), refresh = button('gu-action','刷新');
  top.append(make('strong','','Codex · 官方额度'),refresh);
  const body = make('div',''), connect = button('gu-action','去连接 ChatGPT Plus/Pro (legacy) →');
  const usage = make('div','gu-bottom'), foot = make('div','gu-row gu-bottom');
  const stamp = make('span','gu-sub'), link = make('a','','官方用量 ↗');
  link.href = 'https://chatgpt.com/settings/usage'; link.target = '_blank'; link.rel = 'noopener noreferrer';
  foot.append(stamp,link); panel.append(top,body,connect,usage,foot); document.body.append(panel);

  let anchor, session = '', last, report, status = 'loading', busy = false, streaming = false;
  let lastQuery = 0, lastTokenQuery = 0, tokenSeq = 0, failures = 0, lastSettings = false;
  let syncTimer, endTimer, tokenError = false;
  const fmt = new Intl.NumberFormat('zh-CN');
  const pct = n => `${Math.round(n*10)/10}%`;
  const compact = n => n >= 1e6 ? `${+(n/1e6).toFixed(2)}M` : n >= 1000 ? `${+(n/1000).toFixed(1)}k` : String(n);
  const time = ms => new Date(ms).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false});
  const tone = n => n <= 10 ? 'gu-low' : n <= 25 ? 'gu-warn' : 'gu-ok';
  function period(b) {
    const n = b.windowMinutes;
    if (n === 10080 || (!n && b.label === 'Weekly')) return '周';
    if (n > 0) return n%1440 === 0 ? `${n/1440}天` : n%60 === 0 ? `${n/60}h` : `${n}分`;
    return b.label || '额度';
  }
  function position() {
    if (panel.hidden) return;
    const r = badge.getBoundingClientRect();
    panel.style.left = `${Math.max(8,Math.min(r.left,innerWidth-panel.offsetWidth-8))}px`;
    panel.style.bottom = `${Math.max(8,innerHeight-r.top+6)}px`;
    panel.style.maxHeight = `${Math.max(60,r.top-14)}px`;
  }
  function close() { panel.hidden = true; badge.setAttribute('aria-expanded','false'); }
  function row(a,b,cls='') {
    const r = make('div','gu-row'); r.append(make('span','',a),make('span',cls,b)); return r;
  }
  function render() {
    const buckets = report?.buckets || [];
    const main = buckets.filter(b => b.id?.startsWith('codex:')).slice(0,2);
    const min = main.length ? Math.min(...main.map(b=>b.remaining)) : null;
    const ok = status === 'ready', stale = report && !ok;
    const dot = make('span','gu-dot '+(stale || status === 'error' ? 'gu-warn' : min != null ? tone(min) : 'gu-link'));
    badge.replaceChildren(dot); body.replaceChildren(); usage.replaceChildren();
    const desc = [];
    if (main.length && ok) {
      badge.append(make('span','gu-label gu-extra','Codex 剩余'));
      main.forEach((b,i)=>{
        const part = make('span','gu-item'+(i?' gu-normal':''));
        part.append(make('span','gu-label',period(b)),make('span',tone(b.remaining),pct(b.remaining)));
        badge.append(part); desc.push(`${period(b)} 剩余 ${pct(b.remaining)}`);
      });
    } else {
      const label = {loading:'查询中…',auth:'连接额度',error:'查询失败',ready:'查看额度'}[status];
      badge.append(make('span','gu-item '+(status==='error'?'gu-warn':'gu-link'),label));
      desc.push(label);
      if (last) badge.append(make('span','gu-label gu-normal',`上次 ${compact(last.totalTokens)} tok`));
    }
    connect.hidden = status !== 'auth';
    if (status === 'auth') {
      body.append(make('div','gu-block','请用同一个 ChatGPT 账号连接 Codex。'),make('div','gu-sub','当前登录不支持额度查询，连接后无需切换模型。'));
    } else if (!ok) {
      body.append(make('div','gu-block gu-warn',stale?'刷新失败，下面是上次结果':'loading'===status?'正在查询官方额度…':'暂时无法查询，请稍后重试。'));
    }
    for (const b of buckets) {
      const box = make('div','gu-block'), track = make('div','gu-track'), fill = make('div',tone(b.remaining));
      fill.style.width = `${b.remaining}%`; track.append(fill);
      const name = [b.groupLabel,period(b)==='周'?'每周':period(b)].filter(Boolean).join(' · ');
      box.append(row(name,`剩余 ${pct(b.remaining)}`,tone(b.remaining)),track);
      const reset = b.resetsAt > 0 ? new Date(b.resetsAt*1000).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false}) : '';
      box.append(make('div','gu-sub',`已用 ${pct(100-b.remaining)}${reset?'  ·  '+reset+' 重置':''}`)); body.append(box);
    }
    for (const m of report?.metrics || []) if (m.id === 'credits') body.append(row('积分余额',m.value === 'Unlimited'?'不限':String(m.value)));
    if (report) body.append(make('div','gu-sub','来源：已连接的 Codex 账号，不含单独设置的应用上限。'));
    if (last) {
      desc.push(`上次请求 ${fmt.format(last.totalTokens)} tokens`);
      usage.append(row('本会话 · 最近一次 GPT 请求',`${fmt.format(last.totalTokens)} tok`),make('div','gu-sub',`输入 ${fmt.format(last.input)} · 读缓存 ${fmt.format(last.cacheRead)} · 输出 ${fmt.format(last.output)}`));
    } else usage.append(make('div','gu-sub','近期暂无本会话的 GPT 请求记录'));
    if (tokenError) usage.append(make('div','gu-sub','本次请求统计未更新'));
    refresh.disabled = busy; refresh.textContent = busy?'刷新中…':'刷新';
    stamp.textContent = report ? `${time(report.capturedAt)} 更新 · 每分钟` : 'Token 数不等于套餐额度';
    badge.title = 'Codex · '+desc.join('  /  ')+'\n点击查看详情';
    badge.setAttribute('aria-label',badge.title); position();
  }
  async function json(url,opts={}) {
    const r = await fetch(url,{cache:'no-store',mode:'same-origin',redirect:'error',signal:AbortSignal.timeout(18000),...opts});
    if (!r.ok) throw Error('HTTP '+r.status);
    return r.json();
  }
  async function quota(force=false) {
    const now = Date.now();
    if (!anchor || document.hidden || busy || now-lastQuery < (force?1500:Math.min(300000,60000*2**failures))) return;
    busy = true; lastQuery = now; render();
    try {
      const j = await json('/api/provider-usage/query',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({providerId:'openai-codex'})});
      if (j.status === 'auth-unavailable') { report = null; status = 'auth'; }
      else {
        const r = j.report;
        if (j.status !== 'ready' || r?.providerId !== 'openai-codex' || !Array.isArray(r.buckets)) throw Error('no report');
        const buckets = r.buckets.filter(b=>b?.unit==='percent' && Number.isFinite(b.remaining) && b.remaining>=0 && b.remaining<=100);
        const metrics = (r.metrics||[]).filter(m=>m?.id==='credits');
        if (!buckets.length && !metrics.length) throw Error('no data');
        report = {buckets,metrics,capturedAt:r.capturedAt || Date.now()}; status = 'ready';
      }
      failures = 0;
    } catch { status = 'error'; failures = Math.min(failures+1,3); }
    finally { busy = false; render(); }
  }
  async function tokens() {
    if (!session || !anchor || document.hidden) return;
    const seq = ++tokenSeq; lastTokenQuery = Date.now();
    try {
      const j = await json(`/api/sessions/${encodeURIComponent(session)}/context?tail=3&deferThinking=1&deferMedia=1`);
      if (seq !== tokenSeq) return;
      const m = j.context.messages.findLast(m=>m.role==='assistant' && ['openai','openai-codex'].includes(m.provider) && Number.isFinite(m.usage?.totalTokens) && m.usage.totalTokens>0);
      last = m ? {totalTokens:m.usage.totalTokens,input:m.usage.input||0,output:m.usage.output||0,cacheRead:m.usage.cacheRead||0} : null;
      tokenError = false;
    } catch { if (seq !== tokenSeq) return; tokenError = true; }
    render();
  }
  function sync() {
    syncTimer = 0;
    const target = [...document.querySelectorAll('.chat-input-controls [data-piweb-provider-balance]')].find(n=>n.getClientRects().length && /^(OpenAI(?: Codex)?|ChatGPT Plus\/Pro \(legacy\))$/i.test(n.querySelector('span')?.textContent.trim() || n.textContent.trim()));
    const slot = target?.parentElement.nextElementSibling;
    if (!slot || slot.children.length && !slot.contains(wrap)) {
      if (anchor) { close(); wrap.remove(); anchor = null; tokenSeq++; last = null; session = ''; streaming = false; clearTimeout(endTimer); }
      return;
    }
    const mounted = wrap.parentNode !== slot;
    anchor = target;
    if (mounted) { slot.append(wrap); render(); quota(); }
    const id = document.querySelector('.session-tree-session.is-selected a[href*="session="]')?.href || location.href;
    const value = new URL(id).searchParams.get('session') || '';
    const sid = /^[\w-]+$/.test(value) ? value : '';
    if (sid !== session) { session = sid; last = null; tokenError = false; tokenSeq++; clearTimeout(endTimer); streaming = false; render(); tokens(); }
    const running = !!$('.chat-input-controls button[title="停止 Agent"],.chat-input-controls button[title="Stop Agent"],.session-tree-session.is-selected.is-running');
    if (streaming && !running) {
      clearTimeout(endTimer); endTimer = setTimeout(()=>{ tokens(); if (status !== 'auth' && Date.now()-lastQuery>8000) quota(true); },1600);
    }
    streaming = running;
    const settings = !!$('.settings-dialog-close');
    if (lastSettings && !settings) { lastQuery = 0; quota(true); }
    lastSettings = settings;
  }
  function schedule() { if (!syncTimer && !document.hidden) syncTimer = setTimeout(sync,180); }
  badge.onclick = () => {
    if (!panel.hidden) return close();
    panel.hidden = false; badge.setAttribute('aria-expanded','true'); position();
    if (!busy) refresh.focus({preventScroll:true});
    if (Date.now()-lastTokenQuery>5000) tokens(); quota();
  };
  refresh.onclick = () => { quota(true); tokens(); };
  // Let Pi Web handle OAuth. Only navigate to its picker; never click a login or consent button.
  connect.onclick = async () => {
    const models = $('button[aria-label="模型"],button[aria-label="Models"]');
    if (!models) { connect.textContent = '请打开设置 → 模型 → 添加 Provider'; return; }
    close(); models.click();
    async function waitFor(find) {
      for (let n=0; n<35; n++) { const el = find(); if (el) return el; await new Promise(r=>setTimeout(r,100)); }
    }
    const add = await waitFor(()=>[...document.querySelectorAll('.config-list-action-button')].find(n=>/^(添加 Provider|Add Provider)$/i.test(n.textContent.trim())));
    if (!add) return;
    add.click();
    const legacy = await waitFor(()=>[...document.querySelectorAll('button')].find(b=>b!==connect && b.textContent.startsWith('ChatGPT Plus/Pro (legacy)')));
    if (legacy) { legacy.classList.add('gu-target'); legacy.scrollIntoView({block:'nearest'}); legacy.focus({preventScroll:true}); }
  };
  document.addEventListener('pointerdown',e=>{ if (!panel.hidden && !panel.contains(e.target) && !wrap.contains(e.target)) close(); },true);
  document.addEventListener('keydown',e=>{ if (e.key==='Escape' && !panel.hidden) { close(); badge.focus(); } });
  document.addEventListener('visibilitychange',()=>{ if (!document.hidden) { sync(); quota(); if (Date.now()-lastTokenQuery>5000) tokens(); } });
  window.addEventListener('resize',()=>{ schedule(); position(); });
  window.addEventListener('focus',()=>{ schedule(); if (status==='auth' && Date.now()-lastQuery>8000) quota(true); });
  new ResizeObserver(position).observe(wrap);
  new MutationObserver(schedule).observe(document.body,{childList:true,subtree:true,characterData:true,attributes:true,attributeFilter:['class','title']});
  setInterval(()=>{
    if (document.hidden || !anchor) return;
    quota();
    if (streaming && Date.now()-lastTokenQuery>=12000) tokens();
  },4000);
  sync();
})();
