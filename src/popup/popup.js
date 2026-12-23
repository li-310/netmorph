import { sendMessage } from '../ui/shared.js';

const toggle = document.getElementById('toggle');
const statusEl = document.getElementById('status');
const errorEl = document.getElementById('error');
const tabInfo = document.getElementById('tabInfo');
const ruleList = document.getElementById('ruleList');
const emptyRules = document.getElementById('emptyRules');
const openOptions = document.getElementById('openOptions');

let tabId = null;
let attached = false;
let busy = false;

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
  statusEl.textContent = attached ? '已开启：正在拦截当前标签页' : '未开启';
  statusEl.classList.toggle('on', attached);
  toggle.checked = attached;
}

async function refreshState() {
  const res = await sendMessage({ type: 'getState', tabId });
  if (!res.ok) {
    showError(res.error || '获取状态失败');
    attached = false;
    renderStatus();
    return;
  }
  attached = !!res.attached;
  showError('');
  renderStatus();
}

function actionLabel(action) {
  switch (action && action.type) {
    case 'rewriteBody':
      return action.pattern ? `重写响应体 ${action.pattern} → ${action.replacement || '（空）'}` : '重写响应体（整体替换）';
    case 'mockResponse':
      return `Mock ${action.status || 200}`;
    case 'redirect':
      return `重定向 → ${action.targetUrl || '（未设置）'}`;
    case 'modifyHeaders': {
      const parts = [];
      if (Array.isArray(action.requestHeaders) && action.requestHeaders.length) parts.push('请求头');
      if (Array.isArray(action.responseHeaders) && action.responseHeaders.length) parts.push('响应头');
      return `修改头：${parts.join('/') || '未配置'}`;
    }
    default:
      return '未配置动作';
  }
}

async function renderRules() {
  const { rules } = await chrome.storage.local.get({ rules: [] });
  const list = Array.isArray(rules) ? rules : [];
  ruleList.textContent = '';
  emptyRules.classList.toggle('hidden', list.length > 0);
  for (const rule of list) {
    const item = document.createElement('label');
    item.className = 'rule-item';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = !!rule.enabled;
    cb.addEventListener('change', async () => {
      const data = await chrome.storage.local.get({ rules: [] });
      const next = (Array.isArray(data.rules) ? data.rules : []).map((r) =>
        r.id === rule.id ? { ...r, enabled: cb.checked } : r
      );
      await chrome.storage.local.set({ rules: next });
      renderRules();
    });

    const text = document.createElement('div');
    text.className = 'rule-text';
    const name = document.createElement('div');
    name.className = 'rule-name';
    name.textContent = rule.name || '未命名规则';
    const sub = document.createElement('div');
    sub.className = 'rule-sub';
    sub.textContent = `${(rule.match && rule.match.urlPattern) || '*'} · ${actionLabel(rule.action)}`;
    text.append(name, sub);

    item.append(cb, text);
    ruleList.appendChild(item);
  }
}

toggle.addEventListener('change', async () => {
  if (busy || typeof tabId !== 'number') {
    toggle.checked = attached;
    return;
  }
  const target = toggle.checked;
  busy = true;
  toggle.disabled = true;
  showError('');
  statusEl.textContent = target ? '正在开启…' : '正在关闭…';

  const res = await sendMessage({ type: target ? 'attach' : 'detach', tabId });
  busy = false;
  toggle.disabled = false;

  if (!res.ok) {
    await refreshState();
    showError(res.error || (target ? '开启失败' : '关闭失败'));
    return;
  }
  await refreshState();
  chrome.storage.local.set({ selectedTabId: tabId });
});

openOptions.addEventListener('click', () => {
  chrome.storage.local.set({ selectedTabId: tabId });
  chrome.runtime.openOptionsPage();
});

(async function init() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab) {
      showError('找不到当前标签页');
      return;
    }
    tabId = tab.id;
    chrome.storage.local.set({ selectedTabId: tabId });
    tabInfo.textContent = tab.title ? tab.title : tab.url || '当前标签页';
    await refreshState();
    await renderRules();
  } catch (e) {
    showError((e && e.message) || String(e));
  }
})();
