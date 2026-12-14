// ==UserScript==
// @name         B站精细倍速
// @namespace    local.bilibili.fine-speed
// @version      1.0.0
// @description  精确输入倍速、自定义步长、记忆设置，并在视频切换后恢复倍速。
// @match        https://www.bilibili.com/*
// @match        https://player.bilibili.com/*
// @run-at       document-idle
// @grant        GM_getValue
// @grant        GM_setValue
// @license      MIT
// ==/UserScript==

(() => {
  'use strict';
  const ID = 'bili-fine-speed-panel';
  if (document.getElementById(ID)) return;
  const KEY = 'bili-fine-speed-v1';
  const MIN = 0.1;
  const MAX = 16;
  const round = value => Math.round(value * 100) / 100;
  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
  const validNumber = value => typeof value === 'number' && Number.isFinite(value);
  let saved = {};
  try { saved = GM_getValue(KEY, {}) || {}; } catch { /* 默认设置仍可使用。 */ }
  const settings = {
    speed: validNumber(saved.speed) ? round(clamp(saved.speed, MIN, MAX)) : 1,
    step: validNumber(saved.step) ? round(clamp(saved.step, 0.01, 1)) : 0.05,
    lock: typeof saved.lock === 'boolean' ? saved.lock : true,
    collapsed: typeof saved.collapsed === 'boolean' ? saved.collapsed : false,
  };
  let video = null;
  let scanTimer = null;
  let applyTimer = null;
  let storageFailed = false;
  let applyFailed = false;
  const host = document.createElement('div');
  host.id = ID;
  // 内联 important 避免站点样式把浮窗隐藏或改变定位。
  host.style.cssText = 'position:fixed!important;right:20px!important;bottom:90px!important;z-index:2147483647!important;display:none!important;pointer-events:auto!important;';
  const shadow = host.attachShadow({ mode: 'open' });
  shadow.innerHTML = `
    <style>
      :host{color-scheme:dark;font:14px/1.5 system-ui,"Microsoft YaHei",sans-serif;color:#eff6ff}
      *{box-sizing:border-box}button,input{font:inherit}button{cursor:pointer}
      button,input{border:1px solid #46546d;border-radius:7px;color:#eff6ff;background:#202c40}
      button{padding:6px 10px}button:hover{background:#354760}button:focus-visible,input:focus-visible{outline:2px solid #7dd3fc;outline-offset:2px}
      .panel{width:268px;max-width:calc(100vw - 40px);padding:14px;border:1px solid #53617b;border-radius:14px;background:#111b2bf5;box-shadow:0 8px 30px #0006}
      header,.row{display:flex;align-items:center;gap:8px}header{justify-content:space-between;margin-bottom:12px}
      strong{font-size:15px}.row{margin-top:10px}input[type=number]{width:86px;min-width:0;padding:6px}
      .speed{flex:1}.speed input{width:100%}.presets{display:flex;gap:5px;margin-top:10px}.presets button{flex:1;padding:5px 0;font-size:12px}
      .muted{color:#b6c4d8;font-size:12px}label{cursor:pointer}.step-label{flex:1}input[type=checkbox]{accent-color:#38bdf8}
      #status{margin-top:10px;min-height:18px}.help{margin-top:6px;font-size:11px;color:#a8bad0}
      #badge{border-radius:24px;background:#14273e;box-shadow:0 3px 16px #0005;padding:9px 14px}
      [hidden]{display:none!important}
    </style>
    <button id="badge" title="打开精细倍速" hidden></button>
    <section class="panel" aria-label="B站精细倍速设置">
      <header><strong>精细倍速</strong><button id="collapse" title="收起设置" aria-label="收起设置">收起</button></header>
      <form id="speed-form" class="row">
        <button id="minus" type="button" aria-label="减小倍速">−</button>
        <label class="speed"><input id="speed" type="number" min="0.1" max="16" step="0.01" aria-label="播放倍速" required></label>
        <button id="plus" type="button" aria-label="增加倍速">＋</button>
        <button type="submit">应用</button>
      </form>
      <div class="presets" aria-label="常用倍速">
        <button data-speed="1">1×</button><button data-speed="1.25">1.25×</button><button data-speed="1.5">1.5×</button><button data-speed="2">2×</button><button data-speed="3">3×</button>
      </div>
      <div class="row"><label for="step" class="step-label">每次增减</label><input id="step" type="number" min="0.01" max="1" step="0.01" aria-label="倍速步长" required><span>×</span></div>
      <div class="row"><label title="自动恢复设定速度；关闭后允许 B 站自带菜单调整倍速"><input id="lock" type="checkbox"> 保持倍速</label></div>
      <div id="status" class="muted" role="status" aria-live="polite"></div>
      <div class="help">Alt + ] 加速 · Alt + [ 减速 · Alt + 0 原速<br>范围 0.1–16×；超高/低倍速可能无声</div>
    </section>`;
  const ui = Object.fromEntries(['badge', 'collapse', 'speed-form', 'speed', 'minus', 'plus', 'step', 'lock', 'status'].map(id => [id, shadow.getElementById(id)]));
  const panel = shadow.querySelector('.panel');

  function persist() {
    try { GM_setValue(KEY, { ...settings }); storageFailed = false; }
    catch { storageFailed = true; }
  }

  function render() {
    if (shadow.activeElement !== ui.speed) ui.speed.value = String(settings.speed);
    if (shadow.activeElement !== ui.step) ui.step.value = String(settings.step);
    ui.lock.checked = settings.lock;
    panel.hidden = settings.collapsed;
    ui.badge.hidden = !settings.collapsed;
    const actual = video ? round(video.playbackRate) : null;
    ui.badge.textContent = `${actual ?? settings.speed}× · 倍速`;
    ui.status.textContent = applyFailed ? '播放器拒绝了倍速设置，请尝试其他速度。'
      : video ? `当前 ${actual}×${settings.lock ? ' · 已保持' : ' · 可跟随原生菜单'}` : '等待视频加载…';
    if (storageFailed) ui.status.textContent += ' · 设置暂时无法保存';
  }

  function applySpeed() {
    if (!video || !video.isConnected) return;
    try {
      if (Math.abs(video.playbackRate - settings.speed) > 0.001) video.playbackRate = settings.speed;
      if ('preservesPitch' in video) video.preservesPitch = true;
      applyFailed = Math.abs(video.playbackRate - settings.speed) > 0.001;
    } catch { applyFailed = true; }
    render();
  }

  function setSpeed(value) {
    if (!Number.isFinite(value)) return;
    settings.speed = round(clamp(value, MIN, MAX));
    ui.speed.value = String(settings.speed);
    persist();
    applySpeed();
    render();
  }

  function scheduleApply() {
    if (applyTimer !== null) return;
    // 延后处理以避免与播放器同步 ratechange 回调形成递归。
    applyTimer = setTimeout(() => {
      applyTimer = null;
      if (settings.lock) applySpeed();
    }, 80);
  }

  function onRateChange() {
    if (!video) return;
    if (settings.lock) {
      if (Math.abs(video.playbackRate - settings.speed) > 0.001) scheduleApply();
    } else if (validNumber(video.playbackRate) && video.playbackRate >= MIN && video.playbackRate <= MAX) {
      settings.speed = round(video.playbackRate);
      persist();
    }
    render();
  }

  function onPlaybackStart() {
    // 新视频绑定时已恢复设置；播放中关闭锁定后尊重原生控件。
    if (settings.lock) applySpeed();
    else render();
  }

  function bindVideo(next) {
    if (next === video) return;
    if (applyTimer !== null) { clearTimeout(applyTimer); applyTimer = null; }
    if (video) {
      video.removeEventListener('ratechange', onRateChange);
      video.removeEventListener('loadedmetadata', onPlaybackStart);
      video.removeEventListener('playing', onPlaybackStart);
    }
    video = next;
    applyFailed = false;
    if (video) {
      video.addEventListener('ratechange', onRateChange);
      video.addEventListener('loadedmetadata', onPlaybackStart);
      video.addEventListener('playing', onPlaybackStart);
      applySpeed();
    }
    render();
  }

  function supportedPage() {
    return location.hostname === 'player.bilibili.com' || /^\/(video\/|bangumi\/play\/|list\/|medialist\/play\/)/.test(location.pathname);
  }

  function chooseVideo() {
    // 优先主播放器，避免误操作页面上的预览视频。
    const candidates = [...document.querySelectorAll('.bpx-player-video-wrap video, .bilibili-player-video video, #bilibili-player video')];
    const pool = candidates.length ? [...new Set(candidates)] : [...document.querySelectorAll('video')];
    return pool.map(element => {
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      const visible = rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
      return { element, area: visible ? rect.width * rect.height : 0 };
    }).filter(item => item.area > 0).sort((a, b) => b.area - a.area)[0]?.element || null;
  }

  function mount() {
    // 元素全屏时，浮窗必须处于全屏元素内部才能显示。
    const fullscreen = document.fullscreenElement;
    const parent = fullscreen && !/^(VIDEO|IFRAME)$/.test(fullscreen.tagName) ? fullscreen : document.body;
    if (parent && host.parentNode !== parent) parent.appendChild(host);
  }

  function scan() {
    scanTimer = null;
    const supported = supportedPage();
    bindVideo(supported ? chooseVideo() : null);
    mount();
    host.style.setProperty('display', supported ? 'block' : 'none', 'important');
    if (settings.lock) applySpeed();
  }

  function scheduleScan() {
    if (scanTimer === null) scanTimer = setTimeout(scan, 120);
  }

  ui['speed-form'].addEventListener('submit', event => {
    event.preventDefault();
    if (ui.speed.checkValidity()) setSpeed(ui.speed.valueAsNumber);
    else ui.speed.reportValidity();
  });
  ui.minus.addEventListener('click', () => setSpeed(settings.speed - settings.step));
  ui.plus.addEventListener('click', () => setSpeed(settings.speed + settings.step));
  shadow.querySelectorAll('[data-speed]').forEach(button => button.addEventListener('click', () => setSpeed(Number(button.dataset.speed))));
  ui.step.addEventListener('change', () => {
    if (!ui.step.checkValidity()) { ui.step.reportValidity(); return; }
    settings.step = round(ui.step.valueAsNumber);
    persist();
    render();
  });
  ui.lock.addEventListener('change', () => {
    settings.lock = ui.lock.checked;
    persist();
    if (settings.lock) applySpeed();
    render();
  });
  ui.collapse.addEventListener('click', () => { settings.collapsed = true; persist(); render(); });
  ui.badge.addEventListener('click', () => { settings.collapsed = false; persist(); render(); });
  document.addEventListener('keydown', event => {
    if (!supportedPage() || !video || !event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.isComposing) return;
    const typing = event.composedPath().some(node => node instanceof Element && (node.matches('input,textarea,select,[role="textbox"]') || node.isContentEditable));
    if (typing) return;
    if (event.code === 'BracketRight') setSpeed(settings.speed + settings.step);
    else if (event.code === 'BracketLeft') setSpeed(settings.speed - settings.step);
    else if (event.code === 'Digit0') setSpeed(1);
    else return;
    event.preventDefault();
    event.stopPropagation();
  }, true);
  document.addEventListener('fullscreenchange', scheduleScan);
  window.addEventListener('popstate', scheduleScan);
  window.addEventListener('pageshow', scheduleScan);
  const observer = new MutationObserver(scheduleScan);
  observer.observe(document.documentElement, { childList: true, subtree: true });
  // 覆盖复用同一 video、路由切换无节点变化及漏发 ratechange 的情况。
  setInterval(scan, 1500);
  render();
  scan();
})();
