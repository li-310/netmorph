import {
  ACTIVE_ICON_PATHS,
  ACTIVE_TITLE,
  CDP_TIMEOUT_MS,
  EXAMPLE_RULES,
  INACTIVE_ICON_PATHS,
  INACTIVE_TITLE,
  LOG_PREFIX,
} from './constants.js';
import {
  applyNetworkEvent,
  clearResourceMap,
  createResourceMap,
  listResources,
  pickResourceTarget,
} from './resources.js';
import {
  buildFallbackPatterns,
  buildPatterns,
  clearMatcherCache,
} from './matcher.js';
import {
  decodeUtf8Base64,
  filterMockHeaders,
  findContentType,
  isTextualContentType,
  isUtf8CompatibleContentType,
} from './codec.js';
import { handlePaused } from './interceptor.js';
import { normalizeRules } from '../shared/rule-schema.js';

/* ------------------------------------------------------------------ */
/* 规则缓存                                                            */
/* ------------------------------------------------------------------ */

let rules = [];
let rulesLoadSeq = 0;
let rulesReady = refreshRules();
rulesReady
  .then(() => restoreAttachedTabs())
  .catch((e) => console.warn(LOG_PREFIX, 'restore attached tabs failed:', e));

function applyRules(raw) {
  const normalized = normalizeRules(raw, { generateId: true });
  if (normalized.errors.length) {
    console.warn(LOG_PREFIX, 'invalid rules ignored:', normalized.errors.slice(0, 5));
  }
  rules = normalized.rules;
  clearMatcherCache();
  return rules;
}

async function refreshRules() {
  const seq = ++rulesLoadSeq;
  try {
    const data = await chrome.storage.local.get({ rules: [] });
    if (seq !== rulesLoadSeq) return rules;
    return applyRules(data.rules);
  } catch (e) {
    if (seq === rulesLoadSeq) applyRules([]);
    return rules;
  }
}

async function ensureRules() {
  await rulesReady;
  return rules;
}

/* ------------------------------------------------------------------ */
/* 资源采集                                                            */
/* ------------------------------------------------------------------ */

const tabResources = new Map();

function getResMap(tabId) {
  let m = tabResources.get(tabId);
  if (!m) {
    m = createResourceMap();
    tabResources.set(tabId, m);
  }
  return m;
}

async function getPerfEntries(tabId) {
  try {
    const res = await send(tabId, 'Runtime.evaluate', {
      expression:
        "JSON.stringify({timeOrigin:performance.timeOrigin||Date.now(),entries:performance.getEntriesByType('resource').map(function(e){return {url:e.name,initiatorType:e.initiatorType,startTime:e.startTime}})})",
      returnByValue: true,
    });
    const raw = res && res.result && res.result.value;
    if (typeof raw !== 'string') return { timeOrigin: 0, entries: [] };
    const data = JSON.parse(raw);
    return {
      timeOrigin: data && Number.isFinite(Number(data.timeOrigin)) ? Number(data.timeOrigin) : 0,
      entries: data && Array.isArray(data.entries) ? data.entries : [],
    };
  } catch (e) {
    return { timeOrigin: 0, entries: [] };
  }
}

async function getResourcesForTab(tabId) {
  const attached = await probeAttached(tabId);
  if (!attached) return { attached: false, resources: [] };
  const map = tabResources.get(tabId) || createResourceMap();
  const perfEntries = await getPerfEntries(tabId);
  return { attached: true, resources: listResources(map, perfEntries) };
}

async function getResourceDetail(tabId, url, method, requestId) {
  const map = tabResources.get(tabId);
  const target = map ? pickResourceTarget(map, url, method, requestId) : null;
  const detail = {
    url,
    method: typeof method === 'string' && method ? method.toUpperCase() : 'GET',
    status: target && target.status ? target.status : 0,
    statusText: target ? target.statusText || '' : '',
    mimeType: target ? target.mimeType || '' : '',
    contentType: target ? findContentType(target.headers, target.mimeType) : '',
    headers: filterMockHeaders(target ? target.headers : null),
    body: '',
    binary: false,
    error: '',
  };

  if (!target) {
    detail.error = '未找到对应的网络请求记录，无法读取响应体';
    return detail;
  }
  if (!target.requestId) {
    detail.error = '该资源来自 performance 记录，未采集到响应体';
    return detail;
  }

  try {
    const res = await send(tabId, 'Network.getResponseBody', { requestId: target.requestId });
    const raw = res && typeof res.body === 'string' ? res.body : '';
    if (res && res.base64Encoded) {
      const textual = isTextualContentType(detail.contentType) && isUtf8CompatibleContentType(detail.contentType);
      if (textual) {
        const decoded = decodeUtf8Base64(raw);
        if (decoded == null) {
          detail.binary = true;
          detail.body = '';
        } else {
          detail.body = decoded;
        }
      } else {
        detail.binary = true;
        detail.body = '';
      }
    } else {
      detail.body = raw;
    }
    return detail;
  } catch (e) {
    detail.error = (e && e.message) || String(e);
    return detail;
  }
}

/* ------------------------------------------------------------------ */
/* chrome.debugger 封装                                                */
/* ------------------------------------------------------------------ */

function dbgAttach(tabId) {
  return new Promise((resolve, reject) => {
    chrome.debugger.attach({ tabId }, '1.3', () => {
      if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
      else resolve();
    });
  });
}

function dbgDetach(tabId) {
  return new Promise((resolve, reject) => {
    chrome.debugger.detach({ tabId }, () => {
      const message = chrome.runtime.lastError && chrome.runtime.lastError.message;
      if (!message || /not attached/i.test(message)) resolve();
      else reject(new Error(message));
    });
  });
}

function send(tabId, method, params, timeoutMs = CDP_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error(`${method} timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    chrome.debugger.sendCommand({ tabId }, method, params || {}, (res) => {
      const lastError = chrome.runtime.lastError;
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (lastError) reject(new Error(lastError.message));
      else resolve(res);
    });
  });
}

function resolveIconPaths(paths) {
  const out = {};
  for (const [size, path] of Object.entries(paths)) {
    out[size] = typeof chrome.runtime.getURL === 'function' ? chrome.runtime.getURL(path) : path;
  }
  return out;
}

function setActionState(tabId, active) {
  if (!chrome.action) return;
  const path = resolveIconPaths(active ? ACTIVE_ICON_PATHS : INACTIVE_ICON_PATHS);
  try {
    chrome.action.setIcon({ tabId, path }, () => {
      const err = chrome.runtime.lastError;
      if (err) console.warn(LOG_PREFIX, 'setIcon failed:', err.message);
    });
    chrome.action.setTitle({ tabId, title: active ? ACTIVE_TITLE : INACTIVE_TITLE }, () => {
      void chrome.runtime.lastError;
    });
  } catch (e) {
    console.warn(LOG_PREFIX, 'setActionState failed:', e);
  }
}

function getTargets() {
  return new Promise((resolve, reject) => {
    chrome.debugger.getTargets((targets) => {
      if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
      else resolve(targets || []);
    });
  });
}

async function probeAttached(tabId) {
  const targets = await getTargets();
  const t = targets.find((x) => x.tabId === tabId);
  if (!t || !t.attached) return false;
  try {
    await send(tabId, 'Page.getFrameTree');
    return true;
  } catch (e) {
    const m = (e && e.message) || '';
    if (/not attached/i.test(m)) return false;
    throw e;
  }
}

let syncQueue = Promise.resolve();

function enqueueSync(task) {
  const run = syncQueue.then(task, task);
  syncQueue = run.catch((e) => console.warn(LOG_PREFIX, 'sync queue error:', e));
  return run;
}

async function syncTab(tabId, ruleList = rules) {
  const patterns = buildPatterns(ruleList);
  if (!patterns.length) {
    await send(tabId, 'Fetch.disable');
    return;
  }
  try {
    await send(tabId, 'Fetch.enable', { patterns });
  } catch (e) {
    await send(tabId, 'Fetch.enable', { patterns: buildFallbackPatterns(patterns) });
  }
}

async function syncAllTabs() {
  const targets = await getTargets();
  for (const t of targets) {
    if (!t.attached || typeof t.tabId !== 'number' || t.tabId < 0) continue;
    try {
      await syncTab(t.tabId);
    } catch (e) {
      console.warn(LOG_PREFIX, `syncTab failed for tab ${t.tabId}:`, e);
    }
  }
}

function scheduleSyncAll() {
  enqueueSync(syncAllTabs).catch((e) => console.warn(LOG_PREFIX, 'syncAllTabs error:', e));
}

async function restoreAttachedTabs() {
  let targets = [];
  try {
    targets = await getTargets();
  } catch (e) {
    return;
  }
  for (const t of targets) {
    if (!t.attached || typeof t.tabId !== 'number' || t.tabId < 0) continue;
    let restored = false;
    try {
      await send(t.tabId, 'Network.enable');
      restored = true;
    } catch (e) {
      console.warn(LOG_PREFIX, `Network.enable restore failed for tab ${t.tabId}:`, e);
    }
    if (!restored) continue;
    try {
      await send(t.tabId, 'Page.enable');
    } catch (e) {
      void e;
    }
    try {
      await enqueueSync(() => syncTab(t.tabId));
      setActionState(t.tabId, true);
    } catch (e) {
      console.warn(LOG_PREFIX, `Fetch restore failed for tab ${t.tabId}:`, e);
    }
  }
}

/* ------------------------------------------------------------------ */
/* 事件监听                                                            */
/* ------------------------------------------------------------------ */

chrome.debugger.onEvent.addListener((source, method, params) => {
  if (!source || typeof source.tabId !== 'number' || source.tabId < 0) return;

  if (method === 'Page.frameNavigated' && params && params.frame && !params.frame.parentId) {
    const map = tabResources.get(source.tabId);
    if (map) clearResourceMap(map);
    return;
  }

  if (method.startsWith('Network.')) {
    applyNetworkEvent(getResMap(source.tabId), method, params);
    return;
  }

  if (method === 'Fetch.requestPaused') {
    ensureRules()
      .then((list) => handlePaused(source.tabId, params, list, { send }))
      .catch(async (err) => {
        console.warn(LOG_PREFIX, 'handlePaused error:', err);
        try {
          if (params && typeof params.responseStatusCode === 'number') {
            await send(source.tabId, 'Fetch.continueResponse', { requestId: params.requestId });
          } else {
            await send(source.tabId, 'Fetch.continueRequest', { requestId: params.requestId });
          }
        } catch (e) {
          console.warn(LOG_PREFIX, 'paused request recovery failed:', e);
        }
      });
  }
});

chrome.debugger.onDetach.addListener((source) => {
  if (source && typeof source.tabId === 'number') {
    tabResources.delete(source.tabId);
    setActionState(source.tabId, false);
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  tabResources.delete(tabId);
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.rules) {
    rulesLoadSeq++;
    applyRules(changes.rules.newValue);
    scheduleSyncAll();
  }
});

chrome.runtime.onInstalled.addListener(() => {
  chrome.storage.local.get({ rules: null }, (data) => {
    if (chrome.runtime.lastError) return;
    if (data.rules === null) chrome.storage.local.set({ rules: normalizeRules(EXAMPLE_RULES, { generateId: true }).rules });
  });
});

chrome.runtime.onStartup.addListener(() => {
  restoreAttachedTabs().catch((e) => console.warn(LOG_PREFIX, 'startup restore failed:', e));
});

/* ------------------------------------------------------------------ */
/* 消息分发                                                            */
/* ------------------------------------------------------------------ */

function assertTabId(tabId) {
  if (typeof tabId !== 'number' || !Number.isInteger(tabId) || tabId < 0) throw new Error('无效的标签页');
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    try {
      if (msg && msg.type === 'getState') {
        assertTabId(msg.tabId);
        const attached = await probeAttached(msg.tabId);
        const list = await ensureRules();
        sendResponse({
          ok: true,
          attached,
          ruleCount: list.length,
          enabledCount: list.filter((r) => r && r.enabled).length,
        });
      } else if (msg && msg.type === 'getAttachedTabs') {
        const targets = await getTargets();
        const tabIds = targets
          .filter((x) => x.attached && typeof x.tabId === 'number' && x.tabId >= 0)
          .map((x) => x.tabId);
        sendResponse({ ok: true, tabIds });
      } else if (msg && msg.type === 'attach') {
        assertTabId(msg.tabId);
        let alreadyAttached = false;
        try {
          await dbgAttach(msg.tabId);
        } catch (e) {
          const m = (e && e.message) || '';
          if (/another debugger/i.test(m)) {
            throw new Error('该标签页已被其他调试器占用（如已打开的 DevTools 或其他扩展），请先关闭后再试');
          }
          if (/already attached/i.test(m)) alreadyAttached = true;
          else throw e;
        }
        try {
          await send(msg.tabId, 'Network.enable');
          try {
            await send(msg.tabId, 'Page.enable');
          } catch (e) {
            void e;
          }
          await ensureRules();
          await enqueueSync(() => syncTab(msg.tabId));
          setActionState(msg.tabId, true);
          sendResponse({ ok: true });
        } catch (e) {
          if (!alreadyAttached) {
            try {
              await dbgDetach(msg.tabId);
            } catch (e2) {
              void e2;
            }
          }
          throw e;
        }
      } else if (msg && msg.type === 'detach') {
        assertTabId(msg.tabId);
        await dbgDetach(msg.tabId);
        tabResources.delete(msg.tabId);
        setActionState(msg.tabId, false);
        sendResponse({ ok: true });
      } else if (msg && msg.type === 'getResources') {
        assertTabId(msg.tabId);
        const result = await getResourcesForTab(msg.tabId);
        if (!result.attached) {
          sendResponse({ ok: false, attached: false, error: '当前标签页未开启拦截' });
        } else {
          sendResponse({ ok: true, attached: true, resources: result.resources });
        }
      } else if (msg && msg.type === 'getResourceDetail') {
        assertTabId(msg.tabId);
        if (typeof msg.url !== 'string' || !msg.url.trim()) throw new Error('缺少资源 URL');
        if (msg.method != null && typeof msg.method !== 'string') throw new Error('无效的请求方法');
        if (msg.requestId != null && typeof msg.requestId !== 'string') throw new Error('无效的请求标识');
        if (!(await probeAttached(msg.tabId))) throw new Error('当前标签页未开启拦截');
        const detail = await getResourceDetail(msg.tabId, msg.url.trim(), msg.method || '', msg.requestId || '');
        sendResponse({ ok: true, detail });
      } else {
        sendResponse({ ok: false, error: 'unknown message' });
      }
    } catch (e) {
      sendResponse({ ok: false, error: (e && e.message) || String(e) });
    }
  })();
  return true;
});
