// pi-proxy-opt.js — Pi 官方 Google / GPT 双通道网络代理优选插件
//
// 配合本机常驻引擎 gh-turbo (127.0.0.1:18080) 与 Pi 专属分流端口 (127.0.0.1:18110)：
//   - 官方 Google (googleapis.com / oauth2.googleapis.com / ai.google.dev) 走独立通道 sel_pi_google
//   - 官方 GPT (api.openai.com / auth.openai.com / chatgpt.com) 走独立通道 sel_pi_openai
//   - 其他国内中转 (如 api.chiyi.cc) 与本地服务自动本地直连，零绕路
//   - 与浏览器「⚡ 网络优化器」一致的交互：单通道择优、全通道一键测速择优、手动下拉热切换、断流自动容灾
// 停用插件：localStorage.setItem('piweb.proxyOpt.disabled', '1') 或重命名为 .js.disabled
(() => {
  'use strict';
  if (window.__piwebProxyOpt) return;
  window.__piwebProxyOpt = true;
  if (localStorage.getItem('piweb.proxyOpt.disabled') === '1') return;

  const ENGINE = 'http://127.0.0.1:18080';
  const EXPECTED_PROXY = 'http://127.0.0.1:18110';
  const POS_KEY = 'piweb.proxyOpt.pillPos';

  let state = null;       // GET http://127.0.0.1:18080/pi/status
  let piProxyCfg = null;  // GET /api/http-proxy
  let open = false;
  let busy = false;
  let busyText = '';
  let flashMsg = '';
  let flashTimer = 0;

  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  function shortNodeName(name) {
    if (!name) return '';
    if (name === 'DIRECT') return '🚀 本地直连 (DIRECT)';
    return String(name).replace(/\s*\|\s*(电信|三网|合适|避免).*$/u, '').trim();
  }

  function fmtMs(ms) {
    if (ms == null || !isFinite(ms)) return '--';
    return ms >= 1000 ? (ms / 1000).toFixed(2) + 's' : Math.round(ms) + 'ms';
  }

  function fmtClock(tsSec) {
    if (!tsSec) return '未测速';
    try {
      return new Date(tsSec * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    } catch {
      return '--';
    }
  }

  function channelHealthLevel(ch) {
    if (!ch) return 'muted';
    const p = ch.probe || {};
    if (p.ok === false) return 'err';
    if (p.ok === true) {
      if (p.ms != null && p.ms >= 1000) return 'slow';
      return 'ok';
    }
    const cur = (ch.nodes || []).find((n) => n.tag === ch.selected);
    if (cur && cur.verified) return cur.ms != null && cur.ms >= 1000 ? 'slow' : 'ok';
    if (cur && cur.ok === false) return 'err';
    return 'muted';
  }

  function channelLatency(ch) {
    if (!ch) return null;
    if (ch.probe && ch.probe.ms != null) return ch.probe.ms;
    const cur = (ch.nodes || []).find((n) => n.tag === ch.selected);
    return cur && cur.ms != null ? cur.ms : null;
  }

  function channelRegion(ch) {
    if (!ch) return '';
    if (ch.probe && ch.probe.region) return ch.probe.region;
    const cur = (ch.nodes || []).find((n) => n.tag === ch.selected);
    return (cur && cur.region) || '';
  }

  async function engineFetch(path, opts = {}, timeoutMs = 45000) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const r = await fetch(ENGINE + path, { cache: 'no-store', ...opts, signal: ctrl.signal });
      const data = await r.json().catch(() => null);
      if (!r.ok || !data) throw new Error((data && data.error) || `HTTP ${r.status}`);
      return data;
    } finally {
      clearTimeout(timer);
    }
  }

  async function loadPiProxyCfg() {
    try {
      const r = await fetch('/api/http-proxy', { cache: 'no-store' });
      if (r.ok) piProxyCfg = await r.json();
    } catch {
      piProxyCfg = null;
    }
  }

  async function bindPiProxy() {
    busy = true;
    busyText = '正在绑定 Pi-Web 到专属分流端口 127.0.0.1:18110…';
    render();
    try {
      const r = await fetch('/api/http-proxy', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: true, httpProxy: EXPECTED_PROXY }),
      });
      if (!r.ok) {
        const err = await r.json().catch(() => ({}));
        throw new Error(err.error || `HTTP ${r.status}`);
      }
      piProxyCfg = await r.json();
      showFlash('✅ 已将 Pi-Web 绑定至双通道分流端口 :18110（已热生效）');
    } catch (e) {
      showFlash('❌ 绑定失败：' + (e && e.message ? e.message : String(e)));
    } finally {
      busy = false;
      busyText = '';
      render();
    }
  }

  function showFlash(msg) {
    flashMsg = msg;
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => {
      flashMsg = '';
      if (open) renderPanel();
    }, 5500);
  }

  async function refreshStatus(probe = false) {
    try {
      const [st] = await Promise.all([
        engineFetch(`/pi/status?probe=${probe ? '1' : '0'}`, {}, probe ? 20000 : 6000),
        loadPiProxyCfg(),
      ]);
      state = st;
    } catch {
      state = null;
      await loadPiProxyCfg();
    }
    render();
  }

  async function handleSelect(ch, tag) {
    if (busy) return;
    busy = true;
    busyText = `正在切换「${ch === 'google' ? '官方 Google' : '官方 GPT'}」节点并实测延迟…`;
    render();
    try {
      const res = await engineFetch('/pi/select', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ch, node: tag }),
      }, 20000);
      await refreshStatus(false);
      const p = res.probe || {};
      const okTxt = p.ok
        ? `✅ 已切换：${shortNodeName(res.selectedName)} (${fmtMs(p.ms)}${p.region ? ' · ' + p.region : ''})，立即生效`
        : `⚠️ 已切换至 ${shortNodeName(res.selectedName)}，但探测异常：${p.reason || '连接失败'}`;
      showFlash(okTxt);
    } catch (e) {
      showFlash('❌ 切换失败：' + (e && e.message ? e.message : String(e)));
    } finally {
      busy = false;
      busyText = '';
      render();
    }
  }

  async function handleBench(ch) {
    if (busy) return;
    busy = true;
    busyText = ch === 'all'
      ? '正在并发测速全节点池（Google + GPT 双通道 + 地区合规校验），约需 6~12 秒…'
      : `正在测速并优选「${ch === 'google' ? '官方 Google' : '官方 GPT'}」最快合规节点…`;
    render();
    try {
      const res = await engineFetch('/pi/bench', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ch, apply: true }),
      }, 65000);
      state = res;
      await loadPiProxyCfg();
      const s = res.benchSummary || {};
      const parts = [];
      if (s.google) parts.push(`Google → ${shortNodeName(s.google.bestName || '未找到')} (${fmtMs(s.google.bestMs)})`);
      if (s.openai) parts.push(`GPT → ${shortNodeName(s.openai.bestName || '未找到')} (${fmtMs(s.openai.bestMs)})`);
      showFlash('✅ 优选完成：' + (parts.join(' ｜ ') || '已更新') + '，立即生效');
    } catch (e) {
      showFlash('❌ 测速失败：' + (e && e.message ? e.message : String(e)));
    } finally {
      busy = false;
      busyText = '';
      render();
    }
  }

  async function handleProbeNow() {
    if (busy) return;
    busy = true;
    busyText = '正在探测当前 Google / GPT 通道实时延迟与出口地区…';
    render();
    try {
      await refreshStatus(true);
      showFlash('✅ 已完成当前通道实时探测');
    } catch (e) {
      showFlash('❌ 探测失败：' + (e && e.message ? e.message : String(e)));
    } finally {
      busy = false;
      busyText = '';
      render();
    }
  }

  async function handleToggleAuto(checked) {
    try {
      state = await engineFetch('/pi/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ autoFailover: !!checked }),
      }, 6000);
      showFlash(checked ? '✅ 已开启断流自动容灾切换' : '已暂停断流自动容灾切换');
    } catch (e) {
      showFlash('❌ 保存配置失败：' + (e && e.message ? e.message : String(e)));
    }
    render();
  }

  // ---------- Styles (matching browser extension "⚡ 网络优化器") ----------
  const style = document.createElement('style');
  style.textContent = `
  .piproxy-pill{
    position:fixed;right:14px;bottom:14px;z-index:2147481500;
    display:inline-flex;align-items:center;gap:7px;
    padding:5px 10px;border-radius:999px;
    background:rgba(15,23,42,.92);color:#e2e8f0;
    border:1px solid #334155;box-shadow:0 6px 20px rgba(0,0,0,.32);
    font:500 11.5px/1.3 -apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif;
    font-variant-numeric:tabular-nums;cursor:pointer;user-select:none;
    backdrop-filter:blur(8px);transition:border-color .15s,transform .12s,background .15s;
  }
  .piproxy-pill:hover{border-color:#38bdf8;background:rgba(15,23,42,.98)}
  .piproxy-pill.is-open{border-color:#38bdf8;box-shadow:0 0 0 2px rgba(56,189,248,.22),0 8px 24px rgba(0,0,0,.4)}
  .piproxy-pill .pp-bolt{font-size:12.5px}
  .piproxy-pill .pp-seg{display:inline-flex;align-items:center;gap:4px}
  .piproxy-pill .pp-sep{color:#475569}
  .piproxy-pill .pp-dot{width:7px;height:7px;border-radius:50%;flex:none;background:#64748b}
  .piproxy-pill .pp-dot.ok{background:#22c55e;box-shadow:0 0 6px rgba(34,197,94,.7)}
  .piproxy-pill .pp-dot.slow{background:#facc15}
  .piproxy-pill .pp-dot.err{background:#ef4444;box-shadow:0 0 6px rgba(239,68,68,.7)}
  .piproxy-pill .pp-ms{color:#94a3b8;font-size:11px}
  .piproxy-pill .pp-ms.ok{color:#4ade80}
  .piproxy-pill .pp-ms.slow{color:#facc15}
  .piproxy-pill .pp-ms.err{color:#f87171}

  .piproxy-panel{
    position:fixed;right:14px;bottom:52px;z-index:2147481600;
    width:416px;max-width:calc(100vw - 24px);max-height:calc(100dvh - 80px);
    overflow-y:auto;overscroll-behavior:contain;
    background:#0f172a;color:#e2e8f0;
    border:1px solid #334155;border-radius:11px;
    padding:12px 13px;box-shadow:0 16px 48px rgba(0,0,0,.55);
    font:12.5px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif;
    display:none;
  }
  .piproxy-panel.is-open{display:block;animation:ppFadeIn .14s ease-out}
  @keyframes ppFadeIn{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:none}}

  .pp-header{display:flex;align-items:center;justify-content:space-between;padding-bottom:9px;border-bottom:1px solid #1e293b;margin-bottom:10px;gap:8px}
  .pp-title{font-size:14.5px;font-weight:600;display:flex;align-items:center;gap:6px;color:#f8fafc}
  .pp-hright{display:flex;align-items:center;gap:6px}
  .pp-badge{font-size:11px;padding:2px 7px;border-radius:999px;font-weight:600;white-space:nowrap}
  .pp-badge.on{background:#16a34a33;color:#4ade80}
  .pp-badge.warn{background:#ca8a0433;color:#facc15}
  .pp-badge.err{background:#dc262633;color:#f87171}
  .pp-close{width:24px;height:24px;border-radius:6px;border:1px solid #334155;background:#1e293b;color:#94a3b8;cursor:pointer;font-size:15px;line-height:1;display:inline-flex;align-items:center;justify-content:center}
  .pp-close:hover{background:#334155;color:#fff}

  .pp-card{background:#1e293b;border:1px solid #22c55e55;border-radius:9px;padding:10px 11px;display:flex;flex-direction:column;gap:8px}
  .pp-card.is-off{border-color:#475569}
  .pp-top{display:flex;align-items:center;justify-content:space-between;gap:8px}
  .pp-top-info{display:flex;align-items:center;gap:6px;min-width:0}
  .pp-site-name{font-size:13px;font-weight:600;color:#f8fafc}
  .pp-site-sub{font-size:11px;color:#94a3b8}
  .pp-split-tag{font-size:10px;padding:2px 6px;border-radius:4px;background:#0f172a;color:#38bdf8;border:1px solid #0284c744;flex-shrink:0}

  .pp-banner{border-radius:6px;padding:7px 9px;font-size:11.5px;display:flex;align-items:center;justify-content:space-between;gap:8px;line-height:1.4}
  .pp-banner.ok{background:#14532d66;border:1px solid #22c55e88;color:#86efac}
  .pp-banner.warn{background:#713f1266;border:1px solid #eab30888;color:#fde047}
  .pp-banner.busy{background:#0c4a6e55;border:1px solid #0284c788;color:#7dd3fc}

  .pp-ch-list{display:flex;flex-direction:column;gap:7px}
  .pp-ch{background:#0f172a;border:1px solid #33415599;border-radius:7px;padding:8px 9px;display:flex;flex-direction:column;gap:6px}
  .pp-ch.direct-box{border-color:#0284c788;padding:7px 9px}
  .pp-ch-head{display:flex;align-items:center;justify-content:space-between;gap:6px}
  .pp-ch-tleft{display:flex;align-items:center;gap:5px;min-width:0}
  .pp-ch-title{font-size:12px;font-weight:600;color:#f1f5f9;white-space:nowrap}
  .pp-ch-host{font-size:10px;color:#64748b;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .pp-metric{font-size:11.5px;font-weight:700;font-variant-numeric:tabular-nums;white-space:nowrap;flex-shrink:0}
  .pp-metric.ok{color:#4ade80}
  .pp-metric.slow{color:#facc15}
  .pp-metric.err{color:#f87171}
  .pp-metric.direct{color:#38bdf8}
  .pp-metric.muted{color:#64748b;font-weight:500;font-size:11px}

  .pp-ctrl{display:flex;align-items:center;gap:5px}
  .pp-select{
    flex:1;min-width:0;background:#1e293b;color:#e2e8f0;
    border:1px solid #334155;border-radius:5px;padding:4px 6px;
    font-size:11.5px;outline:none;cursor:pointer;
  }
  .pp-select:focus{border-color:#38bdf8}
  .pp-select:disabled{opacity:.55;cursor:wait}
  .pp-note{font-size:10.5px;color:#94a3b8;display:flex;align-items:center;justify-content:space-between;gap:6px;line-height:1.35}
  .pp-note.err{color:#fca5a5}

  .pp-actions{display:flex;align-items:center;gap:6px;margin-top:2px}
  .pp-btn{
    background:#0f172a;color:#38bdf8;border:1px solid #334155;
    border-radius:6px;padding:5px 9px;font-size:11.5px;font-weight:500;
    cursor:pointer;white-space:nowrap;transition:background .15s,border-color .15s;
  }
  .pp-btn:hover:not(:disabled){background:#334155;border-color:#475569}
  .pp-btn:disabled{opacity:.5;cursor:wait}
  .pp-btn-sm{padding:4px 8px;font-size:11px;border-radius:5px;background:#1e293b}
  .pp-btn-grow{flex:1;text-align:center}
  .pp-btn-primary{background:#0284c726;border-color:#0284c7;color:#38bdf8;font-weight:600}
  .pp-btn-primary:hover:not(:disabled){background:#0284c7;color:#fff}
  .pp-btn-success{background:#16a34a26;border-color:#22c55e;color:#4ade80;font-weight:600}
  .pp-btn-success:hover:not(:disabled){background:#16a34a;color:#fff}

  .pp-footer{
    display:flex;align-items:center;justify-content:space-between;gap:8px;
    margin-top:9px;padding-top:8px;border-top:1px solid #1e293b;
    font-size:11px;color:#94a3b8;
  }
  .pp-sw-wrap{display:inline-flex;align-items:center;gap:6px;cursor:pointer;user-select:none;color:#cbd5e1}
  .pp-switch{position:relative;display:inline-block;width:32px;height:17px}
  .pp-switch input{opacity:0;width:0;height:0}
  .pp-slider{position:absolute;inset:0;background:#334155;border-radius:999px;transition:.2s}
  .pp-slider::before{position:absolute;content:"";width:11px;height:11px;left:3px;bottom:3px;background:#fff;border-radius:50%;transition:.2s}
  .pp-switch input:checked+.pp-slider{background:#16a34a}
  .pp-switch input:checked+.pp-slider::before{transform:translateX(15px)}
  .pp-meta{font-size:10.5px;color:#64748b;white-space:nowrap}

  .pp-settings-tip{
    margin-top:8px;padding:8px 10px;border-radius:6px;
    background:rgba(56,189,248,.08);border:1px solid rgba(56,189,248,.28);
    font-size:11.5px;line-height:1.5;color:var(--text-muted,#94a3b8);
    display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;
  }
  .pp-settings-tip button{
    border:1px solid rgba(56,189,248,.45);background:rgba(2,132,199,.15);color:#38bdf8;
    border-radius:5px;padding:3px 9px;font-size:11px;font-weight:600;cursor:pointer;
  }
  .pp-settings-tip button:hover{background:#0284c7;color:#fff}
  `;
  document.head.appendChild(style);

  // ---------- DOM mount ----------
  const pill = document.createElement('button');
  pill.type = 'button';
  pill.className = 'piproxy-pill';
  pill.title = 'Pi 官方 Google / GPT 代理优选（点击打开，可拖动位置）';
  document.body.appendChild(pill);

  const panel = document.createElement('div');
  panel.className = 'piproxy-panel';
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-label', 'Pi 网络代理优选');
  document.body.appendChild(panel);

  // Restore saved pill position if any
  function applySavedPos() {
    try {
      const saved = JSON.parse(localStorage.getItem(POS_KEY) || 'null');
      if (saved && typeof saved.right === 'number' && typeof saved.bottom === 'number') {
        const maxR = Math.max(10, window.innerWidth - 160);
        const maxB = Math.max(10, window.innerHeight - 44);
        const r = Math.min(Math.max(8, saved.right), maxR);
        const b = Math.min(Math.max(8, saved.bottom), maxB);
        pill.style.right = r + 'px';
        pill.style.bottom = b + 'px';
      }
    } catch { /* ignore */ }
  }
  applySavedPos();

  function positionPanel() {
    const rect = pill.getBoundingClientRect();
    const right = Math.max(10, Math.min(window.innerWidth - rect.right, window.innerWidth - 430));
    const spaceAbove = rect.top - 14;
    if (spaceAbove >= 320 || rect.top > window.innerHeight / 2) {
      panel.style.top = 'auto';
      panel.style.bottom = Math.max(12, window.innerHeight - rect.top + 8) + 'px';
    } else {
      panel.style.bottom = 'auto';
      panel.style.top = Math.min(window.innerHeight - 100, rect.bottom + 8) + 'px';
    }
    panel.style.right = right + 'px';
  }

  // Draggable pill with click detection
  let drag = null;
  pill.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    const rect = pill.getBoundingClientRect();
    drag = {
      id: e.pointerId,
      x0: e.clientX,
      y0: e.clientY,
      right0: window.innerWidth - rect.right,
      bottom0: window.innerHeight - rect.bottom,
      moved: false,
    };
    pill.setPointerCapture(e.pointerId);
  });
  pill.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const dx = e.clientX - drag.x0;
    const dy = e.clientY - drag.y0;
    if (!drag.moved && Math.hypot(dx, dy) > 6) drag.moved = true;
    if (!drag.moved) return;
    const r = Math.min(Math.max(8, drag.right0 - dx), Math.max(10, window.innerWidth - pill.offsetWidth - 8));
    const b = Math.min(Math.max(8, drag.bottom0 - dy), Math.max(10, window.innerHeight - pill.offsetHeight - 8));
    pill.style.right = r + 'px';
    pill.style.bottom = b + 'px';
    if (open) positionPanel();
  });
  pill.addEventListener('pointerup', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const wasDrag = drag.moved;
    drag = null;
    if (wasDrag) {
      try {
        localStorage.setItem(POS_KEY, JSON.stringify({
          right: parseFloat(pill.style.right) || 14,
          bottom: parseFloat(pill.style.bottom) || 14,
        }));
      } catch { /* ignore */ }
      return;
    }
    togglePanel();
  });

  function togglePanel(forceState) {
    open = typeof forceState === 'boolean' ? forceState : !open;
    pill.classList.toggle('is-open', open);
    panel.classList.toggle('is-open', open);
    if (open) {
      positionPanel();
      renderPanel();
      refreshStatus(false);
    }
  }

  document.addEventListener('mousedown', (e) => {
    if (!open) return;
    if (panel.contains(e.target) || pill.contains(e.target)) return;
    togglePanel(false);
  });
  document.addEventListener('keydown', (e) => {
    if (open && e.key === 'Escape') togglePanel(false);
  });
  window.addEventListener('resize', () => {
    applySavedPos();
    if (open) positionPanel();
  });

  function renderPill() {
    if (!state || !state.ok || !state.listening) {
      pill.innerHTML = `<span class="pp-bolt">⚡</span><span class="pp-dot err"></span><span class="pp-ms err">代理引擎离线</span>`;
      pill.title = '本地优选引擎 (127.0.0.1:18080) 未运行';
      return;
    }
    const g = state.channels && state.channels.google;
    const o = state.channels && state.channels.openai;
    const gLvl = channelHealthLevel(g);
    const oLvl = channelHealthLevel(o);
    const gMs = channelLatency(g);
    const oMs = channelLatency(o);
    const gReg = channelRegion(g);
    const oReg = channelRegion(o);
    const bound = piProxyCfg && piProxyCfg.enabled && piProxyCfg.displayAddress === EXPECTED_PROXY;
    pill.innerHTML =
      `<span class="pp-bolt">⚡</span>` +
      `<span class="pp-seg"><span class="pp-dot ${gLvl}"></span><span>G</span><span class="pp-ms ${gLvl}">${esc(fmtMs(gMs))}</span></span>` +
      `<span class="pp-sep">·</span>` +
      `<span class="pp-seg"><span class="pp-dot ${oLvl}"></span><span>GPT</span><span class="pp-ms ${oLvl}">${esc(fmtMs(oMs))}</span></span>` +
      (bound ? '' : `<span class="pp-dot slow" title="Pi-Web 代理未指向 :18110"></span>`);
    pill.title =
      `Pi 网络代理优选 (:18110)${bound ? '' : ' [未绑定]'}\n` +
      `官方 Google：${shortNodeName(g && g.selectedName)} (${fmtMs(gMs)}${gReg ? ' · ' + gReg : ''})\n` +
      `官方 GPT：${shortNodeName(o && o.selectedName)} (${fmtMs(oMs)}${oReg ? ' · ' + oReg : ''})\n` +
      `其他中转（api.chiyi.cc 等）：本地直连\n点击展开优选面板`;
  }

  function buildOptionLabel(n, idx) {
    const rankPrefix = idx === 0 && n.verified ? '★ ' : (n.verified ? '✓ ' : '');
    const parts = [];
    if (n.ms != null) parts.push(fmtMs(n.ms));
    if (n.region) parts.push(n.region);
    if (n.regionBlocked) parts.push('地区受限');
    else if (n.isHK) parts.push('港节点');
    else if (n.reason) parts.push(n.reason);
    else if (n.ok === false) parts.push('不可用');
    const suffix = parts.length ? ` (${parts.join(' · ')})` : '';
    return `${rankPrefix}${shortNodeName(n.name)}${suffix}`;
  }

  function buildChannelHtml(chKey, icon, ch) {
    const lvl = channelHealthLevel(ch);
    const ms = channelLatency(ch);
    const reg = channelRegion(ch);
    const p = (ch && ch.probe) || {};
    const metricText = p.ok === false
      ? (p.reason || '连接异常')
      : (ms != null ? `${fmtMs(ms)}${reg ? ' · ' + reg : ''}` : '待测速');

    const nodes = (ch && ch.nodes) || [];
    const optionsHtml = nodes.map((n, i) => {
      const sel = n.tag === ch.selected ? ' selected' : '';
      return `<option value="${esc(n.tag)}"${sel}>${esc(buildOptionLabel(n, i))}</option>`;
    }).join('');

    let noteHtml = '';
    if (p.checkedAt) {
      const apiLabel = chKey === 'google' ? 'Gemini API' : 'OpenAI API';
      const authLabel = chKey === 'google' ? 'OAuth' : 'Auth';
      const a1 = p.apiOk ? `${apiLabel} ${fmtMs(p.apiMs)}` : `${apiLabel} 失败`;
      const a2 = p.authOk ? `${authLabel} ${fmtMs(p.authMs)}` : `${authLabel} 失败`;
      const regTxt = p.region ? `地区 ${p.region}${p.regionOk ? ' ✓' : ' ✗'}` : (p.regionOk ? '' : '地区受限 ✗');
      noteHtml = `<div class="pp-note ${p.ok === false ? 'err' : ''}"><span>${esc([a1, a2, regTxt].filter(Boolean).join(' · '))}</span><span>${esc(fmtClock(p.checkedAt))}</span></div>`;
    } else if (ch && ch.lastBenchAt) {
      noteHtml = `<div class="pp-note"><span>当前：${esc(shortNodeName(ch.selectedName))}</span><span>测速 ${esc(fmtClock(ch.lastBenchAt))}</span></div>`;
    } else {
      noteHtml = `<div class="pp-note"><span>当前：${esc(shortNodeName(ch && ch.selectedName))} · 点击「择优」自动测速排障</span></div>`;
    }

    return `
      <div class="pp-ch" data-ch="${chKey}">
        <div class="pp-ch-head">
          <div class="pp-ch-tleft">
            <span class="pp-ch-title">${icon} ${esc(ch ? ch.name : chKey)}</span>
            <span class="pp-ch-host" title="${esc((ch && ch.hosts || []).join(', '))}">${esc(ch ? ch.subtitle : '')}</span>
          </div>
          <span class="pp-metric ${lvl}">${esc(metricText)}</span>
        </div>
        <div class="pp-ctrl">
          <select class="pp-select" data-select-ch="${chKey}" ${busy ? 'disabled' : ''}>${optionsHtml}</select>
          <button type="button" class="pp-btn pp-btn-sm" data-bench-ch="${chKey}" title="仅重新测速并切换该通道最优合规节点" ${busy ? 'disabled' : ''}>择优</button>
        </div>
        ${noteHtml}
      </div>
    `;
  }

  function renderPanel() {
    if (!open) return;
    const online = !!(state && state.ok && state.listening);
    const bound = !!(piProxyCfg && piProxyCfg.enabled && piProxyCfg.displayAddress === EXPECTED_PROXY);
    const badgeCls = !online ? 'err' : (bound ? 'on' : 'warn');
    const badgeTxt = !online ? '引擎离线' : (bound ? '双通道在线 :18110' : '未绑定 :18110');

    let bodyHtml = '';
    if (!online) {
      bodyHtml = `
        <div class="pp-card is-off">
          <div class="pp-banner warn">
            <span>本地优化引擎未运行（请检查 <code>127.0.0.1:18080</code> 与计划任务 GHTurboDownloadAccel）</span>
          </div>
          <div class="pp-actions">
            <button type="button" class="pp-btn pp-btn-grow" data-action="reload">重新检测引擎</button>
          </div>
        </div>`;
    } else {
      const g = state.channels.google;
      const o = state.channels.openai;
      const bindBanner = bound ? '' : `
        <div class="pp-banner warn">
          <span>Pi-Web 当前为 ${esc((piProxyCfg && piProxyCfg.displayAddress) || '直连')}，未接入分流端口 :18110</span>
          <button type="button" class="pp-btn pp-btn-sm pp-btn-success" data-action="bind" ${busy ? 'disabled' : ''}>一键绑定</button>
        </div>`;
      const busyBanner = busy && busyText ? `<div class="pp-banner busy"><span>⏳ ${esc(busyText)}</span></div>` : '';
      const okBanner = !busy && flashMsg ? `<div class="pp-banner ${flashMsg.startsWith('❌') ? 'warn' : 'ok'}"><span>${esc(flashMsg)}</span></div>` : '';

      bodyHtml = `
        <div class="pp-card">
          <div class="pp-top">
            <div class="pp-top-info">
              <span class="pp-site-name">Pi 官方模型专属分流</span>
              <span class="pp-site-sub">共 ${state.totalNodes || 0} 个候选节点</span>
            </div>
            <span class="pp-split-tag">Google / GPT 独立择优</span>
          </div>
          ${bindBanner}
          ${busyBanner}
          ${okBanner}
          <div class="pp-ch-list">
            ${buildChannelHtml('google', '🔵', g)}
            ${buildChannelHtml('openai', '🟢', o)}
            <div class="pp-ch direct-box">
              <div class="pp-ch-head">
                <div class="pp-ch-tleft">
                  <span class="pp-ch-title">🚀 国内中转 / 本地服务</span>
                  <span class="pp-ch-host">api.chiyi.cc · 127.0.0.1 等</span>
                </div>
                <span class="pp-metric direct">本地直连 (DIRECT)</span>
              </div>
            </div>
          </div>
          <div class="pp-actions">
            <button type="button" class="pp-btn pp-btn-primary pp-btn-grow" data-bench-ch="all" ${busy ? 'disabled' : ''}>⚡ 全通道一键测速择优</button>
            <button type="button" class="pp-btn" data-action="probe" ${busy ? 'disabled' : ''}>🔍 探测当前</button>
          </div>
        </div>
        <div class="pp-footer">
          <label class="pp-sw-wrap" title="后台每 60 秒巡检 Google 和 GPT 通道，连续断流 3 次自动测速切换至最快合规节点">
            <span class="pp-switch">
              <input type="checkbox" data-action="toggle-auto" ${state.autoFailover ? 'checked' : ''} ${busy ? 'disabled' : ''}/>
              <span class="pp-slider"></span>
            </span>
            <span>断流自动容灾切换</span>
          </label>
          <span class="pp-meta">与 Antigravity / v2rayN 隔离</span>
        </div>`;
    }

    panel.innerHTML = `
      <div class="pp-header">
        <div class="pp-title"><span>⚡</span><span>Pi 网络代理优选</span></div>
        <div class="pp-hright">
          <span class="pp-badge ${badgeCls}">${esc(badgeTxt)}</span>
          <button type="button" class="pp-close" data-action="close" title="关闭">×</button>
        </div>
      </div>
      ${bodyHtml}
    `;
  }

  panel.addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (!btn) return;
    const action = btn.dataset.action;
    const benchCh = btn.dataset.benchCh;
    if (action === 'close') togglePanel(false);
    else if (action === 'bind') bindPiProxy();
    else if (action === 'probe') handleProbeNow();
    else if (action === 'reload') refreshStatus(false);
    else if (benchCh) handleBench(benchCh);
  });

  panel.addEventListener('change', (e) => {
    const sel = e.target.closest('select[data-select-ch]');
    if (sel) {
      handleSelect(sel.dataset.selectCh, sel.value);
      return;
    }
    const sw = e.target.closest('input[data-action="toggle-auto"]');
    if (sw) {
      handleToggleAuto(sw.checked);
    }
  });

  // Also add a subtle shortcut tip inside Pi-Web's "网络代理" settings section when open
  function decorateProxySettings() {
    const inputs = document.querySelectorAll('input[placeholder*="127.0.0.1"], input[value*="127.0.0.1:18110"]');
    for (const inp of inputs) {
      const section = inp.closest('section, .settings-section, .config-field') || inp.parentElement;
      if (!section || section.querySelector('.pp-settings-tip')) continue;
      if (!/18110|代理|proxy/i.test(section.textContent + ' ' + (inp.value || ''))) continue;
      const tip = document.createElement('div');
      tip.className = 'pp-settings-tip';
      tip.innerHTML = `<span>⚡ <strong>Pi 双通道代理优选</strong>：官方 Google 与 GPT 独立择优，国内中转自动直连</span><button type="button">打开优选面板</button>`;
      tip.querySelector('button').addEventListener('click', () => togglePanel(true));
      section.appendChild(tip);
    }
  }

  function render() {
    renderPill();
    if (open) renderPanel();
  }

  let obsRaf = 0;
  new MutationObserver(() => {
    if (obsRaf) return;
    obsRaf = requestAnimationFrame(() => {
      obsRaf = 0;
      decorateProxySettings();
    });
  }).observe(document.body, { childList: true, subtree: true });

  setInterval(() => {
    if (!document.hidden && !busy) refreshStatus(false);
  }, 30000);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && !busy) refreshStatus(false);
  });

  refreshStatus(false);
})();
