import {
  ACTION_DEFAULTS,
  ACTION_NAMES,
  ACTION_SHORT,
  actionSummary,
  exactUrlPattern,
  fileNameOf,
  formatJsonText,
  normalizeType,
  readRules,
  runWithRulesLock,
  sendMessage,
  updateRules,
  writeRules,
} from '../ui/shared.js';
import { MAX_RULES, isValidHeaderName, makeRuleId, normalizeRule, validateRule } from '../shared/rule-schema.js';

const $ = (id) => document.getElementById(id);

const els = {
  tabSelect: $('tabSelect'),
  attachBtn: $('attachBtn'),
  resCount: $('resCount'),
  resSearch: $('resSearch'),
  resTypeFilter: $('resTypeFilter'),
  refreshRes: $('refreshRes'),
  resStatus: $('resStatus'),
  resError: $('resError'),
  resTbody: $('resTbody'),
  resHint: $('resHint'),

  menuResources: $('menuResources'),
  menuRules: $('menuRules'),
  resourcesView: $('resourcesView'),
  rulesView: $('rulesView'),

  addBtn: $('addBtn'),
  exportBtn: $('exportBtn'),
  importBtn: $('importBtn'),
  importFile: $('importFile'),
  count: $('count'),
  tabEditor: $('tabEditor'),
  tabList: $('tabList'),
  rulesEditorPane: $('rulesEditorPane'),
  rulesListPane: $('rulesListPane'),
  editorEmpty: $('editorEmpty'),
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
  mkFormatJson: $('mk-formatJson'),
  mkHeaders: $('mk-headers'),
  mkCors: $('mk-cors'),
  rdTarget: $('rd-target'),
  hdRequest: $('hd-request'),
  hdResponse: $('hd-response'),
};

let editingId = null;
let draftDirty = false;
let editorToken = 0;
let editorTrigger = null;

/* ---------------- 标签页与资源 ---------------- */

const MAX_IMPORT_FILE_BYTES = 5 * 1024 * 1024;
let tabs = [];
let tabsError = '';
let selectedTabId = null;
let attached = false;
let stateUnknown = false;
let resources = [];
let resLoading = false;
let resError = '';
let resTimer = null;
let tabGeneration = 0;
let resRequestSeq = 0;
let stateSyncing = false;
let activeMainView = 'resources';

function hostOf(url) {
  try {
    return new URL(url).host;
  } catch (e) {
    return '';
  }
}

function isCurrentTab(tabId, generation) {
  return generation === tabGeneration && tabId === selectedTabId;
}

function renderTabSelect() {
  els.tabSelect.textContent = '';
  if (tabsError) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = '读取标签页失败';
    els.tabSelect.appendChild(opt);
    els.tabSelect.disabled = true;
    return;
  }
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

function setSelection(nextId) {
  if (nextId === selectedTabId) return;
  selectedTabId = nextId;
  tabGeneration++;
  resRequestSeq++;
  resLoading = false;
  resources = [];
  resError = '';
  stateUnknown = false;
  attached = false;
  stopResTimer();
  renderAttachBtn();
  renderResources();
}

async function loadTabs() {
  let all = [];
  tabsError = '';
  try {
    all = await chrome.tabs.query({});
  } catch (e) {
    tabsError = (e && e.message) || String(e);
    all = [];
  }
  tabs = all.filter((t) => t && t.id >= 0 && t.url && /^(https?|file):/i.test(t.url));
  let stored = null;
  try {
    const data = await chrome.storage.local.get({ selectedTabId: null });
    stored = data.selectedTabId;
  } catch (e) {
    stored = null;
  }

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
  setSelection(pick);
  renderTabSelect();
}

function renderAttachBtn() {
  els.attachBtn.textContent = attached ? '关闭拦截' : '开启拦截';
  els.attachBtn.classList.toggle('danger', attached);
  els.attachBtn.classList.toggle('primary', !attached);
  els.attachBtn.disabled = typeof selectedTabId !== 'number';
  if (stateUnknown) {
    els.resStatus.textContent = '状态未知';
    els.resStatus.classList.remove('on');
  } else {
    els.resStatus.textContent = attached ? '拦截已开启' : '未开启拦截';
    els.resStatus.classList.toggle('on', attached);
  }
}

function stopResTimer() {
  if (resTimer) {
    clearInterval(resTimer);
    resTimer = null;
  }
}

function startResTimer() {
  stopResTimer();
  if (activeMainView !== 'resources') return;
  resTimer = setInterval(() => {
    if (activeMainView !== 'resources' || document.hidden || resLoading || stateSyncing) return;
    const tabId = selectedTabId;
    const generation = tabGeneration;
    if (typeof tabId !== 'number') return;
    stateSyncing = true;
    refreshTabState(tabId, generation, true)
      .catch(() => {})
      .finally(() => {
        stateSyncing = false;
      });
  }, 1500);
}

function setMainView(view, options = {}) {
  const showRules = view === 'rules';
  activeMainView = showRules ? 'rules' : 'resources';
  els.menuResources.classList.toggle('active', !showRules);
  els.menuRules.classList.toggle('active', showRules);
  if (showRules) els.menuResources.removeAttribute('aria-current');
  else els.menuResources.setAttribute('aria-current', 'page');
  if (showRules) els.menuRules.setAttribute('aria-current', 'page');
  else els.menuRules.removeAttribute('aria-current');
  els.resourcesView.classList.toggle('hidden', showRules);
  els.rulesView.classList.toggle('hidden', !showRules);
  if (showRules) {
    stopResTimer();
  } else if (!options.skipRefresh) {
    refreshTabState().catch(() => {});
  }
}

function onMainMenuKeydown(event) {
  const keys = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End'];
  if (!keys.includes(event.key)) return;
  event.preventDefault();
  const current = event.currentTarget === els.menuRules ? 'rules' : 'resources';
  const views = ['resources', 'rules'];
  let index = views.indexOf(current);
  if (event.key === 'Home') index = 0;
  else if (event.key === 'End') index = views.length - 1;
  else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') index = (index - 1 + views.length) % views.length;
  else index = (index + 1) % views.length;
  const next = views[index];
  setMainView(next);
  (next === 'rules' ? els.menuRules : els.menuResources).focus();
}

async function refreshTabState(tabId = selectedTabId, generation = tabGeneration, loadIfAttached = true) {
  if (typeof tabId !== 'number') {
    attached = false;
    stateUnknown = false;
    stopResTimer();
    resources = [];
    resError = '';
    renderAttachBtn();
    renderResources();
    return;
  }
  const res = await sendMessage({ type: 'getState', tabId });
  if (!isCurrentTab(tabId, generation)) return;
  if (!res.ok) {
    attached = false;
    stateUnknown = true;
    resError = res.error || '无法获取拦截状态';
    renderAttachBtn();
    renderResources();
    startResTimer();
    return;
  }
  stateUnknown = false;
  attached = !!res.attached;
  renderAttachBtn();
  if (attached) {
    startResTimer();
    if (loadIfAttached && activeMainView === 'resources') await loadResources(tabId, generation);
  } else {
    stopResTimer();
    resRequestSeq++;
    resources = [];
    resError = '';
    resLoading = false;
    renderResources();
  }
}

async function loadResources(tabId = selectedTabId, generation = tabGeneration) {
  if (
    activeMainView !== 'resources' ||
    !attached ||
    typeof tabId !== 'number' ||
    !isCurrentTab(tabId, generation) ||
    resLoading
  ) {
    return;
  }
  const seq = ++resRequestSeq;
  resLoading = true;
  try {
    const res = await sendMessage({ type: 'getResources', tabId });
    if (seq !== resRequestSeq || !isCurrentTab(tabId, generation)) return;
    if (res.ok && Array.isArray(res.resources)) {
      resources = res.resources;
      resError = '';
      renderResources();
    } else {
      resError = res.error || '读取资源失败';
      if (res.attached === false) {
        attached = false;
        stateUnknown = false;
        stopResTimer();
        resources = [];
        renderAttachBtn();
      }
      renderResources();
    }
  } catch (e) {
    if (seq === resRequestSeq && isCurrentTab(tabId, generation)) {
      resError = (e && e.message) || String(e);
      renderResources();
    }
  } finally {
    if (seq === resRequestSeq) resLoading = false;
  }
}

function resourceKey(r) {
  return r.requestId || `${r.method || 'GET'} ${r.url}`;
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

function renderResources() {
  const focusKey = captureFocusKey();
  els.resError.textContent = resError;
  els.resError.classList.toggle('hidden', !resError);

  if (!attached) {
    els.resCount.textContent = '';
    els.resTbody.textContent = '';
    els.resHint.textContent = stateUnknown
      ? '暂时无法确认拦截状态，正在重试。'
      : '选择目标标签页并点击「开启拦截」后，这里会列出页面加载的资源（含开启前已加载的资源）。';
    els.resHint.classList.remove('hidden');
    return;
  }

  const keyword = els.resSearch.value.trim().toLowerCase();
  const typeFilter = els.resTypeFilter.value;
  const filtered = resources.filter((r) => {
    const url = String(r.url || '');
    if (keyword && !url.toLowerCase().includes(keyword) && !fileNameOf(url).toLowerCase().includes(keyword)) return false;
    if (typeFilter && normalizeType(r.type) !== typeFilter) return false;
    return true;
  });

  els.resCount.textContent = resources.length ? `共 ${resources.length} 条` : '';
  els.resTbody.textContent = '';

  if (!filtered.length) {
    els.resHint.textContent = resources.length
      ? '没有匹配的资源，试试调整搜索条件。'
      : '还没有采集到资源：在目标页面刷新或触发一些请求后会自动刷新，也可以点「刷新」。';
    els.resHint.classList.remove('hidden');
    return;
  }
  els.resHint.classList.add('hidden');

  for (const r of filtered) {
    const tr = document.createElement('tr');
    const key = resourceKey(r);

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
      btn.setAttribute('aria-label', `${ACTION_NAMES[actionType]}：${fileNameOf(r.url)}`);
      btn.dataset.focusKey = `res:${key}:${actionType}`;
      btn.addEventListener('click', () => createDraftFromRes(r, actionType));
      tdActions.appendChild(btn);
    }

    tr.append(tdMethod, tdStatus, tdType, tdMain, tdActions);
    els.resTbody.appendChild(tr);
  }
  restoreFocusKey(focusKey);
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

function confirmDiscardIfDirty() {
  if (els.editor.classList.contains('hidden') || !draftDirty) return true;
  return confirm('当前规则有未保存的修改，确定放弃吗？');
}

async function createDraftFromRes(res, actionType) {
  if (!confirmDiscardIfDirty()) return;
  const tabId = selectedTabId;
  const generation = tabGeneration;
  const token = ++editorToken;
  const action = ACTION_DEFAULTS[actionType]();
  let notice = '';

  if (actionType === 'mockResponse') {
    const r = await sendMessage({
      type: 'getResourceDetail',
      tabId,
      url: res.url,
      method: res.method,
      requestId: res.requestId || '',
    });
    if (token !== editorToken || !isCurrentTab(tabId, generation)) return;
    const d = r && r.ok ? r.detail : null;
    if (!r.ok) {
      notice = '读取原始响应失败：' + (r.error || '未知原因');
    } else if (!d) {
      notice = '读取原始响应失败：未知原因';
    } else {
      action.status = d.status >= 100 && d.status <= 599 ? d.status : 200;
      action.contentType = d.contentType || 'application/json; charset=utf-8';
      action.headers = Array.isArray(d.headers) ? d.headers : [];
      action.body = typeof d.body === 'string' ? d.body : '';
      const looksJson = /json/i.test(action.contentType) || /^[\[{]/.test(action.body.trim());
      if (looksJson) {
        const formatted = formatJsonText(action.body);
        if (formatted.ok) action.body = formatted.text;
      }
      if (d.binary) {
        notice = '该资源为二进制内容，未填入响应体（状态码与响应头已填入，可手动填写响应体）。';
      } else if (d.error && !action.body) {
        notice = '未能读取原始响应体：' + d.error + '（已填入状态码与响应头，可手动填写响应体）';
      }
    }
  }

  if (!confirmDiscardIfDirty()) return;
  const draft = {
    name: `${ACTION_NAMES[actionType]}：${fileNameOf(res.url)}`,
    enabled: true,
    match: {
      urlPattern: exactUrlPattern(res.url),
      method: res.method || '',
      resourceTypes: [normalizeType(res.type)],
    },
    action,
  };
  if (!openEditor(draft, true)) return;
  setEditorNotice(notice);
}

els.tabSelect.addEventListener('change', async () => {
  const v = Number(els.tabSelect.value);
  const next = Number.isFinite(v) && v >= 0 ? v : null;
  setSelection(next);
  if (selectedTabId != null) {
    try {
      await chrome.storage.local.set({ selectedTabId });
    } catch (e) {
      resError = '保存标签页选择失败：' + ((e && e.message) || String(e));
      renderResources();
    }
  }
  await refreshTabState();
});

els.attachBtn.addEventListener('click', async () => {
  if (typeof selectedTabId !== 'number') return;
  const tabId = selectedTabId;
  const generation = tabGeneration;
  els.attachBtn.disabled = true;
  try {
    const res = await sendMessage({ type: attached ? 'detach' : 'attach', tabId }, 45000);
    if (!res.ok) {
      alert((attached ? '关闭失败：' : '开启失败：') + (res.error || '未知错误'));
    }
    await refreshTabState(tabId, generation, true);
  } finally {
    if (isCurrentTab(tabId, generation)) els.attachBtn.disabled = false;
  }
});

els.refreshRes.addEventListener('click', () => loadResources());
els.resSearch.addEventListener('input', renderResources);
els.resTypeFilter.addEventListener('change', renderResources);

window.addEventListener('focus', async () => {
  try {
    await loadTabs();
    await refreshTabState();
  } catch (e) {
    resError = (e && e.message) || String(e);
    renderResources();
  }
});

document.addEventListener('visibilitychange', () => {
  if (!document.hidden && activeMainView === 'resources' && attached && !resLoading) loadResources();
});

/* ---------------- 规则 ---------------- */

async function getRules() {
  try {
    return await readRules();
  } catch (e) {
    throw new Error('读取规则失败：' + ((e && e.message) || String(e)));
  }
}

function parseHeaderLines(text) {
  const items = [];
  const errors = [];
  const lines = String(text || '').split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();
    if (!t) continue;
    const idx = t.indexOf(':');
    if (idx <= 0) {
      errors.push(`第 ${i + 1} 行缺少冒号`);
      continue;
    }
    const name = t.slice(0, idx).trim();
    if (!isValidHeaderName(name)) {
      errors.push(`第 ${i + 1} 行 Header 名称无效`);
      continue;
    }
    items.push({ name, value: t.slice(idx + 1).trim() });
  }
  return { items, errors };
}

function formatHeaderLines(headers) {
  return (Array.isArray(headers) ? headers : [])
    .filter((h) => h && typeof h === 'object')
    .map((h) => `${h.name == null ? '' : h.name}: ${h.value == null ? '' : h.value}`)
    .join('\n');
}

function parseHeaderMods(text) {
  const items = [];
  const errors = [];
  const lines = String(text || '').split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();
    if (!t) continue;
    if (t.startsWith('-')) {
      const name = t.slice(1).trim();
      if (!isValidHeaderName(name)) {
        errors.push(`第 ${i + 1} 行要删除的 Header 名称无效`);
        continue;
      }
      items.push({ op: 'remove', name, value: '' });
    } else {
      const idx = t.indexOf(':');
      if (idx <= 0) {
        errors.push(`第 ${i + 1} 行缺少冒号`);
        continue;
      }
      const name = t.slice(0, idx).trim();
      if (!isValidHeaderName(name)) {
        errors.push(`第 ${i + 1} 行 Header 名称无效`);
        continue;
      }
      items.push({ op: 'set', name, value: t.slice(idx + 1).trim() });
    }
  }
  return { items, errors };
}

function formatHeaderMods(mods) {
  return (Array.isArray(mods) ? mods : [])
    .filter((m) => m && typeof m === 'object')
    .map((m) => (m.op === 'remove' ? `-${m.name}` : `${m.name}: ${m.value}`))
    .join('\n');
}

function actionTypeLabel(type) {
  return ACTION_NAMES[type] || '未知动作';
}

function updatePanels() {
  const type = els.actionType.value;
  for (const [key, el] of Object.entries(els.panels)) {
    el.classList.toggle('hidden', key !== type);
  }
}

function setRuleTab(tab) {
  const showList = tab === 'list';
  els.tabEditor.classList.toggle('active', !showList);
  els.tabList.classList.toggle('active', showList);
  els.tabEditor.setAttribute('aria-selected', String(!showList));
  els.tabList.setAttribute('aria-selected', String(showList));
  els.tabEditor.tabIndex = showList ? -1 : 0;
  els.tabList.tabIndex = showList ? 0 : -1;
  els.rulesEditorPane.classList.toggle('hidden', showList);
  els.rulesListPane.classList.toggle('hidden', !showList);
}

function onRuleTabKeydown(event) {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
  event.preventDefault();
  const current = event.currentTarget === els.tabList ? 'list' : 'editor';
  let next = current;
  if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
    next = current === 'editor' ? 'list' : 'editor';
  } else if (event.key === 'Home') {
    next = 'editor';
  } else if (event.key === 'End') {
    next = 'list';
  }
  setRuleTab(next);
  (next === 'list' ? els.tabList : els.tabEditor).focus();
}

function openEditor(rule, isDraft) {
  if (!editorTrigger || !editorTrigger.isConnected) {
    editorTrigger = document.activeElement && document.activeElement.focus ? document.activeElement : null;
  }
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
  els.editorEmpty.classList.add('hidden');
  els.editor.classList.remove('hidden');
  setMainView('rules');
  setRuleTab('editor');
  draftDirty = false;
  els.editor.scrollIntoView({ block: 'start' });
  els.name.focus();
  return true;
}

function closeEditor() {
  editingId = null;
  draftDirty = false;
  els.editor.classList.add('hidden');
  els.editorEmpty.classList.remove('hidden');
  const trigger = editorTrigger;
  editorTrigger = null;
  if (trigger && trigger.isConnected && !trigger.closest('.hidden')) trigger.focus();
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
    action.status = Number(els.mkStatus.value);
    action.contentType = els.mkContentType.value.trim() || 'text/plain; charset=utf-8';
    action.body = els.mkBody.value;
    const parsed = parseHeaderLines(els.mkHeaders.value);
    if (parsed.errors.length) return { error: '响应头格式错误：' + parsed.errors.join('；') };
    action.headers = parsed.items;
    action.addCors = els.mkCors.checked;
  } else if (actionType === 'redirect') {
    action.targetUrl = els.rdTarget.value.trim();
  } else if (actionType === 'modifyHeaders') {
    const req = parseHeaderMods(els.hdRequest.value);
    const resp = parseHeaderMods(els.hdResponse.value);
    const errors = req.errors.concat(resp.errors);
    if (errors.length) return { error: 'Header 修改格式错误：' + errors.join('；') };
    action.requestHeaders = req.items;
    action.responseHeaders = resp.items;
  }
  const raw = {
    id: editingId || makeRuleId(),
    name: els.name.value.trim() || '未命名规则',
    enabled: els.enabled.checked,
    match: {
      urlPattern: els.urlPattern.value.trim() || '*',
      method: els.method.value,
      resourceTypes: Array.from(els.resourceTypes.selectedOptions).map((o) => o.value),
    },
    action,
  };
  const validated = validateRule(raw);
  if (!validated.ok) return { error: validated.error };
  return { rule: validated.rule };
}

let renderSeq = 0;

async function render() {
  const seq = ++renderSeq;
  const focusKey = captureFocusKey();
  let rules;
  try {
    rules = await getRules();
  } catch (e) {
    if (seq !== renderSeq) return;
    els.count.textContent = '';
    els.list.textContent = '';
    const err = document.createElement('div');
    err.className = 'empty error';
    err.textContent = (e && e.message) || String(e);
    els.list.appendChild(err);
    return;
  }
  if (seq !== renderSeq) return;
  els.count.textContent = `共 ${rules.length} 条规则，已启用 ${rules.filter((r) => r && r.enabled).length} 条`;
  els.list.textContent = '';
  if (!rules.length) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.textContent = '还没有规则，点击「新建规则」，或在上方页面资源中直接选择资源创建。';
    els.list.appendChild(empty);
    return;
  }
  for (const rule of rules) {
    if (!rule || typeof rule !== 'object') continue;
    const card = document.createElement('div');
    card.className = 'rule-card' + (rule.enabled ? '' : ' disabled');

    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = !!rule.enabled;
    cb.title = '启用/停用';
    cb.setAttribute('aria-label', `启用规则：${rule.name || '未命名规则'}`);
    cb.dataset.focusKey = `rule:${rule.id}:enabled`;
    cb.addEventListener('change', async () => {
      try {
        await updateRules((list) => list.map((r) => (r && r.id === rule.id ? { ...r, enabled: cb.checked } : r)));
        await render();
      } catch (e) {
        alert('保存规则状态失败：' + ((e && e.message) || String(e)));
        await render();
      }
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
    editBtn.dataset.focusKey = `rule:${rule.id}:edit`;
    editBtn.setAttribute('aria-label', `编辑规则：${rule.name || '未命名规则'}`);
    editBtn.addEventListener('click', () => {
      if (!confirmDiscardIfDirty()) return;
      editorToken++;
      openEditor(rule, false);
    });
    const delBtn = document.createElement('button');
    delBtn.className = 'danger';
    delBtn.textContent = '删除';
    delBtn.dataset.focusKey = `rule:${rule.id}:delete`;
    delBtn.setAttribute('aria-label', `删除规则：${rule.name || '未命名规则'}`);
    delBtn.addEventListener('click', async () => {
      if (!confirm(`确定删除规则「${rule.name || '未命名规则'}」吗？`)) return;
      try {
        await updateRules((list) => list.filter((r) => !r || r.id !== rule.id));
        if (editingId === rule.id) closeEditor();
        await render();
      } catch (e) {
        alert('删除规则失败：' + ((e && e.message) || String(e)));
      }
    });
    actions.append(editBtn, delBtn);

    card.append(cb, body, actions);
    els.list.appendChild(card);
  }
  restoreFocusKey(focusKey);
}

els.menuResources.addEventListener('click', () => setMainView('resources'));
els.menuRules.addEventListener('click', () => setMainView('rules'));
els.menuResources.addEventListener('keydown', onMainMenuKeydown);
els.menuRules.addEventListener('keydown', onMainMenuKeydown);
els.tabEditor.addEventListener('click', () => setRuleTab('editor'));
els.tabList.addEventListener('click', () => setRuleTab('list'));
els.tabEditor.addEventListener('keydown', onRuleTabKeydown);
els.tabList.addEventListener('keydown', onRuleTabKeydown);
els.addBtn.addEventListener('click', () => {
  if (!confirmDiscardIfDirty()) return;
  editorToken++;
  openEditor(null, false);
});
els.cancelBtn.addEventListener('click', () => {
  if (!confirmDiscardIfDirty()) return;
  closeEditor();
});
els.actionType.addEventListener('change', updatePanels);
els.mkFormatJson.addEventListener('click', () => {
  const formatted = formatJsonText(els.mkBody.value);
  if (!formatted.ok) {
    setEditorNotice('响应体不是合法 JSON，无法格式化：' + formatted.error);
    els.mkBody.focus();
    return;
  }
  els.mkBody.value = formatted.text;
  draftDirty = true;
  setEditorNotice(formatted.changed ? '已格式化 JSON 响应体。' : '响应体已是格式化后的合法 JSON。');
  els.mkBody.focus();
});
els.editor.addEventListener('input', () => {
  draftDirty = true;
});
els.editor.addEventListener('change', () => {
  draftDirty = true;
});

els.saveBtn.addEventListener('click', async () => {
  const collected = collectRule();
  if (collected.error) {
    alert(collected.error);
    return;
  }
  const rule = collected.rule;
  const wasEditingId = editingId;
  try {
    await runWithRulesLock(async () => {
      const rules = await readRules();
      const idx = rules.findIndex((r) => r && r.id === rule.id);
      if (wasEditingId && idx < 0) {
        throw new Error('该规则已被删除，无法保存');
      }
      const next = rules.slice();
      if (idx >= 0) next[idx] = rule;
      else next.push(rule);
      await writeRules(next);
    });
    closeEditor();
    setRuleTab('list');
    await render();
  } catch (e) {
    alert((e && e.message) || String(e));
  }
});

els.exportBtn.addEventListener('click', async () => {
  try {
    const rules = await getRules();
    const blob = new Blob([JSON.stringify(rules, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'netmorph-rules.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch (e) {
    alert('导出失败：' + ((e && e.message) || String(e)));
  }
});

els.importBtn.addEventListener('click', () => els.importFile.click());

els.importFile.addEventListener('change', async () => {
  const file = els.importFile.files && els.importFile.files[0];
  els.importFile.value = '';
  if (!file) return;
  try {
    if (file.size > MAX_IMPORT_FILE_BYTES) throw new Error('导入文件不能超过 5MB');
    const text = await file.text();
    const data = JSON.parse(text);
    if (!Array.isArray(data)) throw new Error('JSON 顶层必须是规则数组');
    if (data.length > MAX_RULES) throw new Error(`单次最多导入 ${MAX_RULES} 条规则`);
    const incoming = [];
    const errors = [];
    for (let i = 0; i < data.length; i++) {
      const normalized = normalizeRule(data[i], { generateId: true });
      if (normalized.ok) incoming.push(normalized.rule);
      else errors.push(`第 ${i + 1} 条：${normalized.error}`);
    }
    if (errors.length) {
      throw new Error(`发现 ${errors.length} 条无效规则：${errors.slice(0, 3).join('；')}${errors.length > 3 ? ' …' : ''}`);
    }
    if (!incoming.length) throw new Error('没有可导入的有效规则');
    if (!confirm(`将追加导入 ${incoming.length} 条规则并立即生效，是否继续？`)) return;
    await runWithRulesLock(async () => {
      const existing = await readRules();
      const existingIds = new Set(existing.map((r) => r && r.id));
      for (const r of incoming) {
        while (!r.id || existingIds.has(r.id)) r.id = makeRuleId();
        existingIds.add(r.id);
      }
      await writeRules(existing.concat(incoming));
    });
    alert(`已导入 ${incoming.length} 条规则`);
    await render();
  } catch (e) {
    alert('导入失败：' + ((e && e.message) || String(e)));
  }
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.rules) render();
});

window.addEventListener('beforeunload', (e) => {
  if (!els.editor.classList.contains('hidden') && draftDirty) {
    e.preventDefault();
    e.returnValue = '';
  }
});

/* ---------------- init ---------------- */

(async function init() {
  try {
    await render();
    await loadTabs();
    await refreshTabState();
  } catch (e) {
    alert((e && e.message) || String(e));
  }
})();
