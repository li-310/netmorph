import { EXAMPLE_RULES, LOG_PREFIX } from './constants.js';
import {
  applyNetworkEvent,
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
  filterMockHeaders,
  findContentType,
  fromBase64,
  isTextualContentType,
} from './codec.js';
import { handlePaused } from './interceptor.js';

/* ------------------------------------------------------------------ */
/* 规则缓存                                                            */
/* ------------------------------------------------------------------ */

let rules = [];
let rulesReady = refreshRules();

async function refreshRules() {
  try {
    const data = await chrome.storage.local.get({ rules: [] });
    rules = Array.isArray(data.rules) ? data.rules : [];
  } catch (e) {
    rules = [];
  }
  clearMatcherCache();
  return rules;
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
        "JSON.stringify(performance.getEntriesByType('resource').map(function(e){return {url:e.name,initiatorType:e.initiatorType,startTime:e.startTime}}))",
      returnByValue: true,
    });
    const raw = res && res.result && res.result.value;
    if (typeof raw !== 'string') return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr : [];
  } catch (e) {
    return [];
  }
}

async function getResourcesForTab(tabId) {
  const perfEntries = await getPerfEntries(tabId);
  return listResources(getResMap(tabId), perfEntries);
}

async function getResourceDetail(tabId, url, method) {
  const target = pickResourceTarget(getResMap(tabId), url, method);

  const detail = {
    url,
    method: method || 'GET',
    status: target && target.status ? target.status : 0,
    statusText: target ? target.statusText || '' : '',
    mimeType: target ? target.mimeType || '' : '',
    contentType: target ? findContentType(target.headers, target.mimeType) : '',
    headers: filterMockHeaders(target ? target.headers : null),
    body: '',
    binary: false,
    error: '',
  };

  if (target && target.requestId) {
    try {
      const res = await send(tabId, 'Network.getResponseBody', { requestId: target.requestId });
      let body = res.body || '';
      if (res.base64Encoded) {
        if (isTextualContentType(detail.contentType)) body = fromBase64(body);
        else {
          detail.binary = true;
          body = '';
        }
      }
      detail.body = body;
      return detail;
    } catch (e) {
      detail.error = (e && e.message) || String(e);
    }
  }

  if (!method || method.toUpperCase() === 'GET') {
    try {
      const expression = `(async function(){try{var r=await fetch(${JSON.stringify(url)},{credentials:'include'});var t=await r.text();var h={};r.headers.forEach(function(v,k){h[k]=v;});return JSON.stringify({ok:true,status:r.status,statusText:r.statusText,headers:h,body:t});}catch(e){return JSON.stringify({ok:false,error:String(e)});}})()`;
      const res = await send(tabId, 'Runtime.evaluate', {
        expression,
        awaitPromise: true,
        returnByValue: true,
      });
      const raw = res && res.result && res.result.value;
      if (typeof raw === 'string') {
        const data = JSON.parse(raw);
        if (data && data.ok) {
          detail.status = detail.status || data.status || 200;
          detail.statusText = detail.statusText || data.statusText || '';
          if (!detail.headers.length) detail.headers = filterMockHeaders(data.headers);
          detail.contentType = detail.contentType || findContentType(data.headers, detail.mimeType);
          detail.body = data.body || '';
          detail.binary = false;
          detail.error = '';
          return detail;
        }
        if (!detail.error && data && data.error) detail.error = data.error;
      }
    } catch (e) {
      if (!detail.error) detail.error = (e && e.message) || String(e);
    }
  }

  return detail;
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
  return new Promise((resolve) => {
    chrome.debugger.detach({ tabId }, () => {
      void chrome.runtime.lastError;
      resolve();
    });
  });
}

function send(tabId, method, params) {
  return new Promise((resolve, reject) => {
    chrome.debugger.sendCommand({ tabId }, method, params || {}, (res) => {
      if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
      else resolve(res);
    });
  });
}

function getTargets() {
  return new Promise((resolve) => {
    chrome.debugger.getTargets((targets) => {
      void chrome.runtime.lastError;
      resolve(targets || []);
    });
  });
}

async function probeAttached(tabId) {
  try {
    const targets = await getTargets();
    const t = targets.find((x) => x.tabId === tabId);
    if (!t || !t.attached) return false;
  } catch (e) {
    return false;
  }
  try {
    await send(tabId, 'Page.getFrameTree');
    return true;
  } catch (e) {
    const m = (e && e.message) || '';
    if (/not attached/i.test(m)) return false;
    return true;
  }
}

async function syncTab(tabId) {
  const patterns = buildPatterns(rules);
  try {
    if (!patterns.length) {
      try {
        await send(tabId, 'Fetch.disable');
      } catch (e) {
        void e;
      }
      return;
    }
    try {
      await send(tabId, 'Fetch.enable', { patterns });
    } catch (e) {
      await send(tabId, 'Fetch.enable', { patterns: buildFallbackPatterns(patterns) });
    }
  } catch (e) {
    console.warn(LOG_PREFIX, 'syncTab failed:', e);
  }
}

async function syncAllTabs() {
  const targets = await getTargets();
  for (const t of targets) {
    if (!t.attached || typeof t.tabId !== 'number' || t.tabId < 0) continue;
    await syncTab(t.tabId);
  }
}

/* ------------------------------------------------------------------ */
/* 事件监听                                                            */
/* ------------------------------------------------------------------ */

chrome.debugger.onEvent.addListener((source, method, params) => {
  if (!source || typeof source.tabId !== 'number' || source.tabId < 0) return;

  if (method.startsWith('Network.')) {
    applyNetworkEvent(getResMap(source.tabId), method, params);
    return;
  }

  if (method === 'Fetch.requestPaused') {
    ensureRules()
      .then((list) => handlePaused(source.tabId, params, list, { send }))
      .catch((err) => console.warn(LOG_PREFIX, 'handlePaused error:', err));
  }
});

chrome.debugger.onDetach.addListener((source) => {
  if (source && typeof source.tabId === 'number') tabResources.delete(source.tabId);
});

chrome.tabs.onRemoved.addListener((tabId) => {
  tabResources.delete(tabId);
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.rules) {
    rules = Array.isArray(changes.rules.newValue) ? changes.rules.newValue : [];
    clearMatcherCache();
    rulesReady = Promise.resolve();
    syncAllTabs().catch((e) => console.warn(LOG_PREFIX, 'syncAllTabs error:', e));
  }
});

chrome.runtime.onInstalled.addListener(() => {
  chrome.storage.local.get({ rules: null }, (data) => {
    if (chrome.runtime.lastError) return;
    if (data.rules === null) chrome.storage.local.set({ rules: EXAMPLE_RULES });
  });
});

/* ------------------------------------------------------------------ */
/* 消息分发                                                            */
/* ------------------------------------------------------------------ */

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    try {
      if (msg && msg.type === 'getState') {
        const attached = typeof msg.tabId === 'number' ? await probeAttached(msg.tabId) : false;
        const list = await ensureRules();
        sendResponse({
          ok: true,
          attached,
          ruleCount: list.length,
          enabledCount: list.filter((r) => r.enabled).length,
        });
      } else if (msg && msg.type === 'getAttachedTabs') {
        const targets = await getTargets();
        const tabIds = targets
          .filter((x) => x.attached && typeof x.tabId === 'number' && x.tabId >= 0)
          .map((x) => x.tabId);
        sendResponse({ ok: true, tabIds });
      } else if (msg && msg.type === 'attach') {
        if (typeof msg.tabId !== 'number') throw new Error('无效的标签页');
        try {
          await dbgAttach(msg.tabId);
        } catch (e) {
          const m = (e && e.message) || '';
          if (/another debugger/i.test(m)) {
            throw new Error('该标签页已被其他调试器占用（如已打开的 DevTools 或其他扩展），请先关闭后再试');
          }
          if (!/already attached/i.test(m)) throw e;
        }
        try {
          await send(msg.tabId, 'Network.enable');
        } catch (e) {
          console.warn(LOG_PREFIX, 'Network.enable failed:', e);
        }
        await ensureRules();
        await syncTab(msg.tabId);
        sendResponse({ ok: true });
      } else if (msg && msg.type === 'detach') {
        if (typeof msg.tabId !== 'number') throw new Error('无效的标签页');
        await dbgDetach(msg.tabId);
        sendResponse({ ok: true });
      } else if (msg && msg.type === 'getResources') {
        if (typeof msg.tabId !== 'number') throw new Error('无效的标签页');
        const resources = await getResourcesForTab(msg.tabId);
        sendResponse({ ok: true, resources });
      } else if (msg && msg.type === 'getResourceDetail') {
        if (typeof msg.tabId !== 'number') throw new Error('无效的标签页');
        if (!msg.url) throw new Error('缺少资源 URL');
        const detail = await getResourceDetail(msg.tabId, msg.url, msg.method);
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
