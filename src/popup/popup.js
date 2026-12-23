import { actionSummary, readRules, sendMessage, updateRules } from '../ui/shared.js';

const toggle = document.getElementById('toggle');
const statusEl = document.getElementById('status');
const errorEl = document.getElementById('error');
const tabInfo = document.getElementById('tabInfo');
const ruleList = document.getElementById('ruleList');
const emptyRules = document.getElementById('emptyRules');
const openOptions = document.getElementById('openOptions');

let tabId = null;
let attached = false;
let stateKnown = false;
let busy = false;
let rulesRenderSeq = 0;

function showError(message) {
  if (!message) {
    errorEl.classList.add('hidden');
    errorEl.textContent = '';
    return;
  }
  errorEl.textContent = message;
  errorEl.classList.remove('hidden');
}

function renderStatus() {
  if (!stateKnown) {
    statusEl.textContent = '状态未知';
    statusEl.classList.remove('on');
    toggle.checked = false;
    return;
  }
  statusEl.textContent = attached ? '已开启：正在拦截当前标签页' : '未开启';
  statusEl.classList.toggle('on', attached);
  toggle.checked = attached;
}

async function refreshState() {
  if (typeof tabId !== 'number') {
    stateKnown = false;
    attached = false;
    renderStatus();
    return;
  }
  const res = await sendMessage({ type: 'getState', tabId });
  if (!res.ok) {
    showError(res.error || '获取状态失败');
    stateKnown = false;
    attached = false;
    renderStatus();
    return;
  }
  stateKnown = true;
  attached = !!res.attached;
  showError('');
  renderStatus();
}

function captureFocusKey() {
  const active = document.activeElement;
  return active && active.dataset ? active.dataset.focusKey || '' : '';
}

function restoreFocusKey(key) {
  if (!key) return;
  const nodes = document.querySelectorAll('[data-focus-key]');
  for (const node of nodes) {
    if (node.dataset.focusKey === key) {
      node.focus();
      break;
    }
  }
}

async function renderRules() {
  const seq = ++rulesRenderSeq;
  const focusKey = captureFocusKey();
  let list = [];
  try {
    list = await readRules();
  } catch (e) {
    if (seq !== rulesRenderSeq) return;
    showError('读取规则失败：' + ((e && e.message) || String(e)));
    return;
  }
  if (seq !== rulesRenderSeq) return;
  ruleList.textContent = '';
  emptyRules.classList.toggle('hidden', list.length > 0);
  for (const rule of list) {
    if (!rule || typeof rule !== 'object') continue;
    const item = document.createElement('label');
    item.className = 'rule-item';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = !!rule.enabled;
    cb.setAttribute('aria-label', `启用规则：${rule.name || '未命名规则'}`);
    cb.dataset.focusKey = `rule:${rule.id}:enabled`;
    cb.addEventListener('change', async () => {
      cb.disabled = true;
      let error = '';
      try {
        await updateRules((rules) =>
          rules.map((r) => (r && r.id === rule.id ? { ...r, enabled: cb.checked } : r))
        );
      } catch (e) {
        error = '保存规则状态失败：' + ((e && e.message) || String(e));
      }
      await renderRules();
      if (error) showError(error);
    });

    const text = document.createElement('div');
    text.className = 'rule-text';
    const name = document.createElement('div');
    name.className = 'rule-name';
    name.textContent = rule.name || '未命名规则';
    const sub = document.createElement('div');
    sub.className = 'rule-sub';
    sub.textContent = `${(rule.match && rule.match.urlPattern) || '*'} · ${actionSummary(rule.action)}`;
    text.append(name, sub);

    item.append(cb, text);
    ruleList.appendChild(item);
  }
  restoreFocusKey(focusKey);
}

toggle.addEventListener('change', async () => {
  if (busy || typeof tabId !== 'number') {
    toggle.checked = stateKnown ? attached : false;
    return;
  }
  const target = toggle.checked;
  busy = true;
  toggle.disabled = true;
  showError('');
  statusEl.textContent = target ? '正在开启…' : '正在关闭…';

  try {
    const res = await sendMessage({ type: target ? 'attach' : 'detach', tabId }, 45000);
    if (!res.ok) {
      await refreshState();
      showError(res.error || (target ? '开启失败' : '关闭失败'));
      return;
    }
    await refreshState();
    try {
      await chrome.storage.local.set({ selectedTabId: tabId });
    } catch (e) {
      showError('保存标签页选择失败：' + ((e && e.message) || String(e)));
    }
  } finally {
    busy = false;
    toggle.disabled = false;
  }
});

openOptions.addEventListener('click', async () => {
  try {
    if (typeof tabId === 'number') await chrome.storage.local.set({ selectedTabId: tabId });
    chrome.runtime.openOptionsPage();
  } catch (e) {
    showError('打开配置页失败：' + ((e && e.message) || String(e)));
  }
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.rules) renderRules();
});

(async function init() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab || typeof tab.id !== 'number') {
      showError('找不到当前标签页');
      statusEl.textContent = '状态未知';
      toggle.disabled = true;
      return;
    }
    tabId = tab.id;
    tabInfo.textContent = tab.title ? tab.title : tab.url || '当前标签页';
    tabInfo.title = tab.url || '';
    const supported = typeof tab.url === 'string' && /^(https?|file):/i.test(tab.url);
    if (!supported) {
      showError('当前页面类型不支持拦截，请切换到 http(s) 或 file 页面');
      statusEl.textContent = '不可用';
      toggle.disabled = true;
      await renderRules();
      return;
    }
    try {
      await chrome.storage.local.set({ selectedTabId: tabId });
    } catch (e) {
      showError('保存标签页选择失败：' + ((e && e.message) || String(e)));
    }
    await refreshState();
    await renderRules();
  } catch (e) {
    showError((e && e.message) || String(e));
  }
})();
