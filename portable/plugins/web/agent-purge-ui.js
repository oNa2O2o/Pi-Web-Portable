// Pi Web Portable · agent-purge quick toggle & persona switcher UI.
// Talks only to same-origin /__piweb-plugins/api/agent-purge/*.
(() => {
  'use strict';
  if (window.__piWebAgentPurgeUi) return;
  window.__piWebAgentPurgeUi = true;

  const API = '/__piweb-plugins/api/agent-purge';
  const make = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  };
  const button = (cls, text) => Object.assign(make('button', cls, text), { type: 'button' });

  const css = make('style', '', `
  .ap-wrap{position:relative;flex:0 0 auto;display:inline-flex;align-items:center}
  .ap-badge{display:inline-flex;align-items:center;gap:5px;height:26px;padding:0 7px;border:0;border-radius:7px;background:transparent;color:var(--text-muted);font:inherit;font-size:11px;line-height:16px;white-space:nowrap;cursor:pointer;transition:background .12s,color .12s}
  .ap-badge:hover,.ap-badge[aria-expanded=true]{background:color-mix(in srgb,currentColor 8%,transparent);color:var(--text)}
  .ap-badge:focus-visible{outline:2px solid var(--accent,#679aff);outline-offset:-2px}
  .ap-dot{width:6px;height:6px;border-radius:50%;flex:none;background:var(--text-dim,#888)}
  .ap-badge.is-on .ap-dot{background:light-dark(#0a8a5f,#5ee0b2);box-shadow:0 0 6px light-dark(#0a8a5f66,#5ee0b280)}
  .ap-name{max-width:92px;overflow:hidden;text-overflow:ellipsis}
  #ap-panel{box-sizing:border-box;position:fixed;z-index:2147482005;width:min(320px,calc(100vw - 16px));padding:13px 14px;border:1px solid var(--border,#8885);border-radius:14px;background:var(--bg-elevated,var(--bg,Canvas));color:var(--text,CanvasText);box-shadow:0 10px 34px #0004;font:12px/1.5 var(--font-ui,system-ui),sans-serif;overflow:auto;overscroll-behavior:contain}
  #ap-panel[hidden]{display:none!important}
  .ap-row{display:flex;align-items:center;justify-content:space-between;gap:8px}
  .ap-title{font-size:13px;font-weight:600;display:flex;align-items:center;gap:6px}
  .ap-switch{position:relative;width:34px;height:19px;border-radius:99px;border:0;cursor:pointer;background:color-mix(in srgb,var(--text-dim,#888) 38%,transparent);transition:background .15s;padding:0;flex:none}
  .ap-switch::after{content:"";position:absolute;top:2px;left:2px;width:15px;height:15px;border-radius:50%;background:#fff;transition:transform .15s;box-shadow:0 1px 3px #0003}
  .ap-switch[aria-checked=true]{background:light-dark(#0a8a5f,#2fb888)}
  .ap-switch[aria-checked=true]::after{transform:translateX(15px)}
  .ap-sec{margin-top:11px;padding-top:10px;border-top:1px solid var(--border,#8883)}
  .ap-label{font-size:11px;color:var(--text-dim);margin-bottom:6px;display:block}
  .ap-modes{display:grid;grid-template-columns:repeat(3,1fr);gap:5px}
  .ap-mode-btn{height:26px;border-radius:7px;border:1px solid var(--border,#8884);background:transparent;color:var(--text-muted);font:inherit;font-size:11px;cursor:pointer}
  .ap-mode-btn:hover{border-color:var(--accent,#679aff);color:var(--text)}
  .ap-mode-btn.is-active{background:color-mix(in srgb,var(--accent,#679aff) 18%,transparent);border-color:var(--accent,#679aff);color:var(--text);font-weight:600}
  .ap-select{width:100%;height:30px;padding:0 8px;border-radius:8px;border:1px solid var(--border,#8885);background:var(--bg,Canvas);color:var(--text,CanvasText);font:inherit;font-size:12px;cursor:pointer}
  .ap-desc{margin-top:6px;font-size:11px;color:var(--text-dim);line-height:1.45}
  .ap-foot{margin-top:10px;padding-top:8px;border-top:1px solid var(--border,#8883);font-size:11px;color:var(--text-dim)}
  `);
  document.head.append(css);

  const wrap = make('div', 'ap-wrap');
  const badge = button('ap-badge');
  const dot = make('span', 'ap-dot');
  const label = make('span', 'ap-name', '破甲');
  badge.append(dot, label);
  wrap.append(badge);

  const panel = make('section', '');
  panel.id = 'ap-panel';
  panel.hidden = true;
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-label', '破甲插件设置');
  badge.setAttribute('aria-controls', panel.id);
  badge.setAttribute('aria-expanded', 'false');
  badge.setAttribute('aria-haspopup', 'dialog');

  const topRow = make('div', 'ap-row');
  const titleEl = make('span', 'ap-title', '破甲插件（agent-purge）');
  const mainSwitch = button('ap-switch');
  mainSwitch.setAttribute('role', 'switch');
  mainSwitch.setAttribute('aria-checked', 'true');
  topRow.append(titleEl, mainSwitch);

  const personaSec = make('div', 'ap-sec');
  personaSec.append(make('label', 'ap-label', '当前人设'));
  const selectEl = make('select', 'ap-select');
  const descEl = make('div', 'ap-desc');
  personaSec.append(selectEl, descEl);

  const modeSec = make('div', 'ap-sec');
  modeSec.append(make('span', 'ap-label', '注入模式'));
  const modesWrap = make('div', 'ap-modes');
  const modeDefs = [
    ['replace', '替换 replace'],
    ['strict', '严格 strict'],
    ['append', '追加 append'],
  ];
  const modeButtons = new Map();
  for (const [m, text] of modeDefs) {
    const b = button('ap-mode-btn', text);
    b.onclick = () => updateConfig({ mode: m });
    modeButtons.set(m, b);
    modesWrap.append(b);
  }
  modeSec.append(modesWrap);

  const userLayerSec = make('div', 'ap-sec');
  const ulRow = make('div', 'ap-row');
  ulRow.append(make('span', '', '用户层双保险（piUserLayer）'));
  const ulSwitch = button('ap-switch');
  ulSwitch.setAttribute('role', 'switch');
  ulSwitch.setAttribute('aria-checked', 'false');
  ulRow.append(ulSwitch);
  userLayerSec.append(ulRow);

  const foot = make('div', 'ap-foot', '修改后下一轮对话立即热生效，无需重启；也可直接输入 /purge 控制');

  panel.append(topRow, personaSec, modeSec, userLayerSec, foot);
  document.body.append(panel);

  let state = null;
  let busy = false;
  let syncTimer = 0;

  function position() {
    if (panel.hidden) return;
    const r = badge.getBoundingClientRect();
    panel.style.left = `${Math.max(8, Math.min(r.right - panel.offsetWidth, innerWidth - panel.offsetWidth - 8))}px`;
    panel.style.bottom = `${Math.max(8, innerHeight - r.top + 6)}px`;
    panel.style.maxHeight = `${Math.max(120, r.top - 16)}px`;
  }

  function close() {
    panel.hidden = true;
    badge.setAttribute('aria-expanded', 'false');
  }

  function render() {
    if (!state) return;
    badge.classList.toggle('is-on', !!state.enabled);
    const shortName = state.enabled ? (state.persona === 'xiaomajiang' ? '小码酱' : state.persona) : '关';
    label.textContent = `破甲·${shortName}`;
    badge.title = state.enabled
      ? `破甲插件已开启（人设：${state.personaName || state.persona}，模式：${state.mode}）`
      : '破甲插件已关闭（点击开启）';
    mainSwitch.setAttribute('aria-checked', state.enabled ? 'true' : 'false');
    ulSwitch.setAttribute('aria-checked', state.piUserLayer ? 'true' : 'false');

    for (const [m, b] of modeButtons) {
      b.classList.toggle('is-active', state.mode === m);
    }

    const list = Array.isArray(state.personas) ? state.personas : [];
    const sig = list.map((p) => p.id).join(',');
    if (selectEl.dataset.sig !== sig) {
      selectEl.dataset.sig = sig;
      selectEl.textContent = '';
      for (const p of list) {
        const opt = document.createElement('option');
        opt.value = p.id;
        opt.textContent = p.name && p.name !== p.id ? `${p.name} (${p.id})` : p.id;
        selectEl.append(opt);
      }
    }
    if (state.persona) selectEl.value = state.persona;
    const active = list.find((p) => p.id === state.persona);
    descEl.textContent = active?.description || '';
    descEl.hidden = !descEl.textContent;
    position();
  }

  async function refresh() {
    try {
      const res = await fetch(`${API}/status`, { cache: 'no-store' });
      if (!res.ok) return;
      state = await res.json();
      render();
    } catch { /* service starting */ }
  }

  async function updateConfig(patch) {
    if (busy) return;
    busy = true;
    try {
      const res = await fetch(`${API}/config`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      if (res.ok) {
        state = await res.json();
        render();
      }
    } finally {
      busy = false;
    }
  }

  mainSwitch.onclick = () => { if (state) updateConfig({ enabled: !state.enabled }); };
  ulSwitch.onclick = () => { if (state) updateConfig({ piUserLayer: !state.piUserLayer }); };
  selectEl.onchange = () => { if (selectEl.value) updateConfig({ persona: selectEl.value }); };

  badge.onclick = () => {
    if (panel.hidden) {
      panel.hidden = false;
      badge.setAttribute('aria-expanded', 'true');
      refresh();
      requestAnimationFrame(position);
    } else {
      close();
    }
  };

  document.addEventListener('pointerdown', (e) => {
    if (!panel.hidden && !panel.contains(e.target) && !wrap.contains(e.target)) close();
  }, true);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !panel.hidden) close();
  });
  window.addEventListener('resize', position);

  function syncMount() {
    syncTimer = 0;
    const controls = document.querySelector('.chat-input-controls');
    if (!controls) return;
    const rightGroup = controls.lastElementChild;
    if (!rightGroup || rightGroup === wrap) return;
    if (wrap.parentElement !== controls || wrap.nextElementSibling !== rightGroup) {
      controls.insertBefore(wrap, rightGroup);
      if (!state) refresh();
    }
  }

  const scheduleSync = () => {
    if (!syncTimer) syncTimer = requestAnimationFrame(syncMount);
  };
  new MutationObserver(scheduleSync).observe(document.documentElement, { childList: true, subtree: true });
  scheduleSync();
  setInterval(refresh, 30000);
})();
