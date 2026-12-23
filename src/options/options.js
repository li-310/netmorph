import {
  ACTION_DEFAULTS,
  ACTION_NAMES,
  ACTION_SHORT,
  KNOWN_TYPES,
  fileNameOf,
  normalizeType,
  sendMessage,
} from '../ui/shared.js';

const $ = (id) => document.getElementById(id);

const els = {
  tabSelect: $('tabSelect'),
  attachBtn: $('attachBtn'),
  resCount: $('resCount'),
  resSearch: $('resSearch'),
  resTypeFilter: $('resTypeFilter'),
  refreshRes: $('refreshRes'),
  resStatus: $('resStatus'),
  resTbody: $('resTbody'),
  resHint: $('resHint'),

  addBtn: $('addBtn'),
  exportBtn: $('exportBtn'),
  importBtn: $('importBtn'),
  importFile: $('importFile'),
  count: $('count'),
  editor: $('editor'),
  editorTitle: $('editorTitle'),
  editorNotice: $('editorNotice'),
  list: $('list'),
  saveBtn: $('saveBtn'),
  cancelBtn: $('cancelBtn'),

  name: $('f-name'),
  enabled: $('f-enabled'),
  urlPattern: $('f-urlPattern'),
  method: $('f-method'),
  resourceTypes: $('f-resourceTypes'),
  actionType: $('f-actionType'),
  panels: {
    rewriteBody: $('action-rewriteBody'),
    mockResponse: $('action-mockResponse'),
    redirect: $('action-redirect'),
    modifyHeaders: $('action-modifyHeaders'),
  },
  rwPattern: $('rw-pattern'),
  rwReplacement: $('rw-replacement'),
  rwUseRegex: $('rw-useRegex'),
  rwFlags: $('rw-flags'),
  mkStatus: $('mk-status'),
  mkContentType: $('mk-contentType'),
  mkBody: $('mk-body'),
  mkHeaders: $('mk-headers'),
  mkCors: $('mk-cors'),
  rdTarget: $('rd-target'),
  hdRequest: $('hd-request'),
  hdResponse: $('hd-response'),
};

let editingId = null;

/* ---------------- 标签页与资源 ---------------- */

let tabs = [];
let selectedTabId = null;
let attached = false;
let resources = [];
let resLoading = false;
let resError = '';
let resTimer = null;

function hostOf(url) {
  try {
    return new URL(url).host;
  } catch (e) {
    return '';
  }
}

function renderTabSelect() {
  els.tabSelect.textContent = '';
  if (!tabs.length) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = '没有可操作标签页';
    els.tabSelect.appendChild(opt);
    els.tabSelect.disabled = true;
    return;
  }
  els.tabSelect.disabled = false;
  for (const t of tabs) {
    const opt = document.createElement('option');
    opt.value = String(t.id);
    const title = (t.title || '未命名页面').slice(0, 40);
    const host = hostOf(t.url);
    opt.textContent = host ? `${title} — ${host}` : title;
    opt.title = t.url;
    opt.selected = t.id === selectedTabId;
    els.tabSelect.appendChild(opt);
  }
}

async function loadTabs() {
  let all = [];
  try {
    all = await chrome.tabs.query({});
  } catch (e) {
    all = [];
  }
  tabs = all.filter((t) => t && t.id >= 0 && t.url && /^(https?|file):/i.test(t.url));
  const { selectedTabId: stored } = await chrome.storage.local.get({ selectedTabId: null });

  let pick = null;
  if (selectedTabId && tabs.some((t) => t.id === selectedTabId)) {
    pick = selectedTabId;
  } else if (stored && tabs.some((t) => t.id === stored)) {
    pick = stored;
  } else {
    const res = await sendMessage({ type: 'getAttachedTabs' });
    if (res.ok && Array.isArray(res.tabIds)) {
      const att = tabs.find((t) => res.tabIds.includes(t.id));
      if (att) pick = att.id;
    }
    if (pick == null && tabs.length) pick = tabs[0].id;
  }
  selectedTabId = pick;
  renderTabSelect();
}

function renderAttachBtn() {
  els.attachBtn.textContent = attached ? '关闭拦截' : '开启拦截';
  els.attachBtn.classList.toggle('danger', attached);
  els.attachBtn.classList.toggle('primary', !attached);
  els.resStatus.textContent = attached ? '拦截已开启' : '未开启拦截';
  els.resStatus.classList.toggle('on', attached);
}

function stopResTimer() {
  if (resTimer) {
    clearInterval(resTimer);
    resTimer = null;
  }
}

function startResTimer() {
  stopResTimer();
  resTimer = setInterval(() => {
    if (attached && !resLoading) loadResources();
  }, 1500);
}

async function refreshTabState() {
  if (typeof selectedTabId !== 'number') {
    attached = false;
    resources = [];
    renderAttachBtn();
    renderResources();
    stopResTimer();
    return;
  }
  const res = await sendMessage({ type: 'getState', tabId: selectedTabId });
  attached = !!(res.ok && res.attached);
  renderAttachBtn();
  if (attached) {
    startResTimer();
    await loadResources();
  } else {
    stopResTimer();
    resources = [];
    resError = '';
    renderResources();
  }
}

async function loadResources() {
  if (!attached || typeof selectedTabId !== 'number' || resLoading) return;
  resLoading = true;
  try {
    const res = await sendMessage({ type: 'getResources', tabId: selectedTabId });
    if (res.ok && Array.isArray(res.resources)) {
      resources = res.resources;
      resError = '';
      renderResources();
    } else {
      resError = res.error || '读取资源失败';
      renderResources();
    }
  } finally {
    resLoading = false;
  }
}

function renderResources() {
  if (!attached) {
    els.resCount.textContent = '';
    els.resTbody.textContent = '';
    els.resHint.textContent = '选择目标标签页并点击「开启拦截」后，这里会列出页面加载的资源（含开启前已加载的资源）。';
    els.resHint.classList.remove('hidden');
    return;
  }

  const keyword = els.resSearch.value.trim().toLowerCase();
  const typeFilter = els.resTypeFilter.value;
  const filtered = resources.filter((r) => {
    if (keyword && !r.url.toLowerCase().includes(keyword) && !fileNameOf(r.url).toLowerCase().includes(keyword)) return false;
    if (typeFilter && normalizeType(r.type) !== typeFilter) return false;
    return true;
  });

  els.resCount.textContent = resources.length ? `共 ${resources.length} 条` : '';
  els.resTbody.textContent = '';

  if (!filtered.length) {
    els.resHint.textContent = resError
      ? '读取资源失败：' + resError
      : resources.length
        ? '没有匹配的资源，试试调整搜索条件。'
        : '还没有采集到资源：在目标页面刷新或触发一些请求后会自动刷新，也可以点「刷新」。';
    els.resHint.classList.remove('hidden');
    return;
  }
  els.resHint.classList.add('hidden');

  for (const r of filtered) {
    const tr = document.createElement('tr');

    const tdMethod = document.createElement('td');
    const methodBadge = document.createElement('span');
    methodBadge.className = 'res-method-badge';
    methodBadge.textContent = r.method || 'GET';
    tdMethod.appendChild(methodBadge);

    const tdStatus = document.createElement('td');
    const statusEl = document.createElement('span');
    statusEl.className = 'res-status-text';
    if (r.failed) {
      statusEl.textContent = 'ERR';
      statusEl.classList.add('err');
      statusEl.title = r.failed;
    } else if (r.status) {
      statusEl.textContent = String(r.status);
      statusEl.classList.add(r.status >= 400 ? 'err' : r.status >= 200 && r.status < 400 ? 'ok' : '');
    } else {
      statusEl.textContent = '—';
    }
    tdStatus.appendChild(statusEl);

    const tdType = document.createElement('td');
    const typeBadge = document.createElement('span');
    typeBadge.className = 'res-type-badge';
    typeBadge.textContent = normalizeType(r.type);
    tdType.appendChild(typeBadge);

    const tdMain = document.createElement('td');
    tdMain.className = 'res-cell';
    const name = document.createElement('div');
    name.className = 'res-name';
    name.textContent = fileNameOf(r.url);
    name.title = r.url;
    const url = document.createElement('div');
    url.className = 'res-url';
    url.textContent = r.url;
    tdMain.append(name, url);

    const tdActions = document.createElement('td');
    tdActions.className = 'res-actions-cell';
    for (const actionType of ['rewriteBody', 'mockResponse', 'redirect', 'modifyHeaders']) {
      const btn = document.createElement('button');
      btn.textContent = ACTION_SHORT[actionType];
      btn.title = ACTION_NAMES[actionType];
      btn.addEventListener('click', () => createDraftFromRes(r, actionType));
      tdActions.appendChild(btn);
    }

    tr.append(tdMethod, tdStatus, tdType, tdMain, tdActions);
    els.resTbody.appendChild(tr);
  }
}

function setEditorNotice(message) {
  if (!message) {
    els.editorNotice.classList.add('hidden');
    els.editorNotice.textContent = '';
    return;
  }
  els.editorNotice.textContent = message;
  els.editorNotice.classList.remove('hidden');
}

async function createDraftFromRes(res, actionType) {
  const action = ACTION_DEFAULTS[actionType]();
  let notice = '';

  if (actionType === 'mockResponse') {
    const r = await sendMessage({
      type: 'getResourceDetail',
      tabId: selectedTabId,
      url: res.url,
      method: res.method,
    });
    const d = r && r.ok ? r.detail : null;
    if (!d) {
      notice = '读取原始响应失败：' + ((r && r.error) || '未知原因');
    } else {
      action.status = d.status >= 100 ? d.status : 200;
      action.contentType = d.contentType || 'application/json; charset=utf-8';
      action.headers = Array.isArray(d.headers) ? d.headers : [];
      action.body = typeof d.body === 'string' ? d.body : '';
      if (d.binary) {
        notice = '该资源为二进制内容，未填入响应体（状态码与响应头已填入，可手动填写响应体）。';
      } else if (d.error && !action.body) {
        notice = '未能读取原始响应体：' + d.error + '（已填入状态码与响应头，可手动填写响应体）';
      }
    }
  }

  const draft = {
    name: `${ACTION_NAMES[actionType]}：${fileNameOf(res.url)}`,
    enabled: true,
    match: {
      urlPattern: res.url,
      method: res.method || '',
      resourceTypes: KNOWN_TYPES.includes(res.type) ? [res.type] : [],
    },
    action,
  };
  openEditor(draft, true);
  setEditorNotice(notice);
}

els.tabSelect.addEventListener('change', async () => {
  const v = Number(els.tabSelect.value);
  selectedTabId = Number.isFinite(v) && v >= 0 ? v : null;
  if (selectedTabId != null) chrome.storage.local.set({ selectedTabId });
  await refreshTabState();
});

els.attachBtn.addEventListener('click', async () => {
  if (typeof selectedTabId !== 'number') return;
  els.attachBtn.disabled = true;
  const res = await sendMessage({ type: attached ? 'detach' : 'attach', tabId: selectedTabId });
  els.attachBtn.disabled = false;
  if (!res.ok) {
    alert((attached ? '关闭失败：' : '开启失败：') + (res.error || '未知错误'));
  }
  await refreshTabState();
});

els.refreshRes.addEventListener('click', () => loadResources());
els.resSearch.addEventListener('input', renderResources);
els.resTypeFilter.addEventListener('change', renderResources);

window.addEventListener('focus', async () => {
  await loadTabs();
  await refreshTabState();
});

document.addEventListener('visibilitychange', () => {
  if (!document.hidden && attached) loadResources();
});

/* ---------------- 规则 ---------------- */

async function getRules() {
  const { rules } = await chrome.storage.local.get({ rules: [] });
  return Array.isArray(rules) ? rules : [];
}

async function setRules(rules) {
  await chrome.storage.local.set({ rules });
}

function genId() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
  return 'r-' + Date.now() + '-' + Math.random().toString(36).slice(2);
}

function parseHeaderLines(text) {
  const out = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const t = line.trim();
    if (!t) continue;
    const idx = t.indexOf(':');
    if (idx > 0) out.push({ name: t.slice(0, idx).trim(), value: t.slice(idx + 1).trim() });
  }
  return out;
}

function formatHeaderLines(headers) {
  return (Array.isArray(headers) ? headers : []).map((h) => `${h.name}: ${h.value}`).join('\n');
}

function parseHeaderMods(text) {
  const mods = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const t = line.trim();
    if (!t) continue;
    if (t.startsWith('-')) {
      const name = t.slice(1).trim();
      if (name) mods.push({ op: 'remove', name, value: '' });
    } else {
      const idx = t.indexOf(':');
      if (idx > 0) mods.push({ op: 'set', name: t.slice(0, idx).trim(), value: t.slice(idx + 1).trim() });
    }
  }
  return mods;
}

function formatHeaderMods(mods) {
  return (Array.isArray(mods) ? mods : [])
    .map((m) => (m.op === 'remove' ? `-${m.name}` : `${m.name}: ${m.value}`))
    .join('\n');
}

function actionSummary(action) {
  switch (action && action.type) {
    case 'rewriteBody':
      return action.pattern
        ? `重写响应体：${action.pattern} → ${action.replacement || '（删除）'}`
        : '重写响应体：整体替换';
    case 'mockResponse':
      return `Mock 响应：${action.status || 200} ${action.contentType || ''}`;
    case 'redirect':
      return `重定向 → ${action.targetUrl || '（未设置）'}`;
    case 'modifyHeaders': {
      const parts = [];
      if (Array.isArray(action.requestHeaders) && action.requestHeaders.length) {
        parts.push(`请求头 ×${action.requestHeaders.length}`);
      }
      if (Array.isArray(action.responseHeaders) && action.responseHeaders.length) {
        parts.push(`响应头 ×${action.responseHeaders.length}`);
      }
      return `修改头：${parts.join('，') || '未配置'}`;
    }
    default:
      return '未配置动作';
  }
}

function actionTypeLabel(type) {
  switch (type) {
    case 'rewriteBody':
      return '重写响应体';
    case 'mockResponse':
      return 'Mock 响应';
    case 'redirect':
      return '重定向';
    case 'modifyHeaders':
      return '修改头';
    default:
      return '未知动作';
  }
}

function updatePanels() {
  const type = els.actionType.value;
  for (const [key, el] of Object.entries(els.panels)) {
    el.classList.toggle('hidden', key !== type);
  }
}

function openEditor(rule, isDraft) {
  setEditorNotice('');
  editingId = rule && !isDraft ? rule.id : null;
  els.editorTitle.textContent = isDraft ? '基于页面资源新建规则' : rule ? '编辑规则' : '新建规则';
  const m = (rule && rule.match) || {};
  const a = (rule && rule.action) || {};

  els.name.value = rule ? rule.name || '' : '';
  els.enabled.checked = rule ? rule.enabled !== false : true;
  els.urlPattern.value = m.urlPattern || '*://*/*';
  els.method.value = m.method || '';
  const rts = Array.isArray(m.resourceTypes) ? m.resourceTypes : [];
  for (const opt of els.resourceTypes.options) opt.selected = rts.includes(opt.value);
  els.actionType.value = a.type || 'rewriteBody';

  els.rwPattern.value = typeof a.pattern === 'string' ? a.pattern : '';
  els.rwReplacement.value = typeof a.replacement === 'string' ? a.replacement : '';
  els.rwUseRegex.checked = a.useRegex !== false;
  els.rwFlags.value = typeof a.flags === 'string' && a.flags ? a.flags : 'g';

  els.mkStatus.value = a.status != null ? a.status : 200;
  els.mkContentType.value = a.contentType || 'application/json; charset=utf-8';
  els.mkBody.value = typeof a.body === 'string' ? a.body : '';
  els.mkHeaders.value = formatHeaderLines(a.headers);
  els.mkCors.checked = a.addCors !== false;

  els.rdTarget.value = a.targetUrl || '';

  els.hdRequest.value = formatHeaderMods(a.requestHeaders);
  els.hdResponse.value = formatHeaderMods(a.responseHeaders);

  updatePanels();
  els.editor.classList.remove('hidden');
  els.editor.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function closeEditor() {
  editingId = null;
  els.editor.classList.add('hidden');
}

function collectRule() {
  const actionType = els.actionType.value;
  const action = { type: actionType };
  if (actionType === 'rewriteBody') {
    action.pattern = els.rwPattern.value;
    action.replacement = els.rwReplacement.value;
    action.useRegex = els.rwUseRegex.checked;
    action.flags = els.rwFlags.value.trim() || 'g';
  } else if (actionType === 'mockResponse') {
    action.status = Number(els.mkStatus.value) || 200;
    action.contentType = els.mkContentType.value.trim() || 'text/plain; charset=utf-8';
    action.body = els.mkBody.value;
    action.headers = parseHeaderLines(els.mkHeaders.value);
    action.addCors = els.mkCors.checked;
  } else if (actionType === 'redirect') {
    action.targetUrl = els.rdTarget.value.trim();
  } else if (actionType === 'modifyHeaders') {
    action.requestHeaders = parseHeaderMods(els.hdRequest.value);
    action.responseHeaders = parseHeaderMods(els.hdResponse.value);
  }
  return {
    id: editingId || genId(),
    name: els.name.value.trim() || '未命名规则',
    enabled: els.enabled.checked,
    match: {
      urlPattern: els.urlPattern.value.trim() || '*',
      method: els.method.value,
      resourceTypes: Array.from(els.resourceTypes.selectedOptions).map((o) => o.value),
    },
    action,
  };
}

function validateRule(rule) {
  const a = rule.action;
  if (a.type === 'redirect' && !/^https?:\/\//i.test(a.targetUrl || '')) {
    return '重定向目标需为 http(s) 完整地址';
  }
  if (a.type === 'rewriteBody' && a.useRegex && a.pattern) {
    try {
      new RegExp(a.pattern, a.flags);
    } catch (e) {
      return '正则表达式无效：' + e.message;
    }
  }
  if (a.type === 'modifyHeaders' && !a.requestHeaders.length && !a.responseHeaders.length) {
    return '请至少配置一条请求头或响应头修改';
  }
  if (rule.match.urlPattern.startsWith('regex:')) {
    try {
      new RegExp(rule.match.urlPattern.slice(6));
    } catch (e) {
      return 'URL 正则无效：' + e.message;
    }
  }
  return '';
}

async function render() {
  const rules = await getRules();
  els.count.textContent = `共 ${rules.length} 条规则，已启用 ${rules.filter((r) => r.enabled).length} 条`;
  els.list.textContent = '';
  if (!rules.length) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.textContent = '还没有规则，点击「新建规则」，或在上方页面资源中直接选择资源创建。';
    els.list.appendChild(empty);
    return;
  }
  for (const rule of rules) {
    const card = document.createElement('div');
    card.className = 'rule-card' + (rule.enabled ? '' : ' disabled');

    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = !!rule.enabled;
    cb.title = '启用/停用';
    cb.addEventListener('change', async () => {
      const list = await getRules();
      await setRules(list.map((r) => (r.id === rule.id ? { ...r, enabled: cb.checked } : r)));
    });

    const body = document.createElement('div');
    body.className = 'rule-body';

    const title = document.createElement('div');
    title.className = 'rule-title';
    const strong = document.createElement('strong');
    strong.textContent = rule.name || '未命名规则';
    const badge = document.createElement('span');
    badge.className = 'badge';
    badge.textContent = actionTypeLabel(rule.action && rule.action.type);
    const methodBadge = document.createElement('span');
    methodBadge.className = 'badge gray';
    methodBadge.textContent = (rule.match && rule.match.method) || '任意方法';
    title.append(strong, badge, methodBadge);

    const line1 = document.createElement('div');
    line1.className = 'rule-line';
    const urlCode = document.createElement('code');
    urlCode.textContent = (rule.match && rule.match.urlPattern) || '*';
    line1.append('URL：', urlCode);

    const line2 = document.createElement('div');
    line2.className = 'rule-line';
    line2.textContent = actionSummary(rule.action);

    body.append(title, line1, line2);

    const actions = document.createElement('div');
    actions.className = 'rule-actions';
    const editBtn = document.createElement('button');
    editBtn.textContent = '编辑';
    editBtn.addEventListener('click', () => openEditor(rule, false));
    const delBtn = document.createElement('button');
    delBtn.className = 'danger';
    delBtn.textContent = '删除';
    delBtn.addEventListener('click', async () => {
      if (!confirm(`确定删除规则「${rule.name || '未命名规则'}」吗？`)) return;
      const list = await getRules();
      await setRules(list.filter((r) => r.id !== rule.id));
    });
    actions.append(editBtn, delBtn);

    card.append(cb, body, actions);
    els.list.appendChild(card);
  }
}

els.addBtn.addEventListener('click', () => openEditor(null, false));
els.cancelBtn.addEventListener('click', closeEditor);
els.actionType.addEventListener('change', updatePanels);

els.saveBtn.addEventListener('click', async () => {
  const rule = collectRule();
  const err = validateRule(rule);
  if (err) {
    alert(err);
    return;
  }
  const rules = await getRules();
  const idx = rules.findIndex((r) => r.id === rule.id);
  if (idx >= 0) rules[idx] = rule;
  else rules.push(rule);
  await setRules(rules);
  closeEditor();
});

els.exportBtn.addEventListener('click', async () => {
  const rules = await getRules();
  const blob = new Blob([JSON.stringify(rules, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'net-rewriter-rules.json';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});

els.importBtn.addEventListener('click', () => els.importFile.click());

els.importFile.addEventListener('change', async () => {
  const file = els.importFile.files && els.importFile.files[0];
  els.importFile.value = '';
  if (!file) return;
  try {
    const text = await file.text();
    const data = JSON.parse(text);
    if (!Array.isArray(data)) throw new Error('JSON 顶层必须是规则数组');
    const incoming = data
      .filter((r) => r && typeof r === 'object' && r.action)
      .map((r) => ({
        id: r.id || genId(),
        name: r.name || '未命名规则',
        enabled: r.enabled !== false,
        match: {
          urlPattern: (r.match && r.match.urlPattern) || '*',
          method: (r.match && r.match.method) || '',
          resourceTypes: Array.isArray(r.match && r.match.resourceTypes) ? r.match.resourceTypes : [],
        },
        action: r.action,
      }));
    if (!incoming.length) throw new Error('没有可导入的有效规则');
    const existing = await getRules();
    const existingIds = new Set(existing.map((r) => r.id));
    for (const r of incoming) {
      if (existingIds.has(r.id)) r.id = genId();
      existingIds.add(r.id);
    }
    await setRules(existing.concat(incoming));
    alert(`已导入 ${incoming.length} 条规则`);
  } catch (e) {
    alert('导入失败：' + ((e && e.message) || String(e)));
  }
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.rules) render();
});

/* ---------------- init ---------------- */

(async function init() {
  await render();
  await loadTabs();
  await refreshTabState();
})();
