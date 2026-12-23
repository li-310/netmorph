import { MAX_RESOURCES, MAX_RESOURCES_RESPONSE } from './constants.js';

export function createResourceMap() {
  return new Map();
}

export function applyNetworkEvent(map, method, params, options = {}) {
  if (!params || !params.requestId) return;
  const now = options.now != null ? options.now : Date.now();
  const max = options.max || MAX_RESOURCES;

  if (method === 'Network.requestWillBeSent') {
    const req = params.request || {};
    map.set(params.requestId, {
      requestId: params.requestId,
      url: req.url || '',
      method: req.method || 'GET',
      type: params.type || 'Other',
      status: 0,
      statusText: '',
      mimeType: '',
      headers: null,
      startTime: now,
      finished: false,
      failed: '',
    });
    while (map.size > max) {
      const firstKey = map.keys().next().value;
      map.delete(firstKey);
    }
  } else if (method === 'Network.responseReceived') {
    const it = map.get(params.requestId);
    const res = params.response || {};
    if (it) {
      it.url = res.url || it.url;
      it.status = res.status || 0;
      it.statusText = res.statusText || '';
      it.mimeType = res.mimeType || '';
      it.headers = res.headers || null;
      it.type = params.type || it.type;
    } else {
      map.set(params.requestId, {
        requestId: params.requestId,
        url: res.url || '',
        method: 'GET',
        type: params.type || 'Other',
        status: res.status || 0,
        statusText: res.statusText || '',
        mimeType: res.mimeType || '',
        headers: res.headers || null,
        startTime: now,
        finished: false,
        failed: '',
      });
    }
  } else if (method === 'Network.loadingFinished') {
    const it = map.get(params.requestId);
    if (it) it.finished = true;
  } else if (method === 'Network.loadingFailed') {
    const it = map.get(params.requestId);
    if (it) {
      it.failed = params.errorText || 'failed';
      it.finished = true;
    }
  }
}

export function initiatorToType(t) {
  switch (t) {
    case 'script':
      return 'Script';
    case 'link':
    case 'css':
      return 'Stylesheet';
    case 'img':
    case 'image':
      return 'Image';
    case 'xmlhttprequest':
      return 'XHR';
    case 'fetch':
      return 'Fetch';
    case 'iframe':
    case 'frame':
      return 'Document';
    case 'video':
    case 'audio':
      return 'Media';
    default:
      return 'Other';
  }
}

const SKIP_URL_RE = /^(data|blob):/i;

export function listResources(map, perfEntries, options = {}) {
  const limit = options.limit || MAX_RESOURCES_RESPONSE;

  const rawNetwork = Array.from(map.values()).filter((it) => it.url && !SKIP_URL_RE.test(it.url));
  const byKey = new Map();
  for (const it of rawNetwork) {
    const key = (it.method || 'GET') + ' ' + it.url;
    const prev = byKey.get(key);
    if (!prev || (it.startTime || 0) >= (prev.startTime || 0)) byKey.set(key, it);
  }
  const networkItems = Array.from(byKey.values());
  networkItems.sort((a, b) => (b.startTime || 0) - (a.startTime || 0));

  const netUrls = new Set(networkItems.map((it) => it.url));
  const perfItems = [];
  const perfSeen = new Set();
  for (const p of perfEntries || []) {
    if (!p || !p.url) continue;
    if (SKIP_URL_RE.test(p.url)) continue;
    if (netUrls.has(p.url) || perfSeen.has(p.url)) continue;
    perfSeen.add(p.url);
    perfItems.push({
      url: p.url,
      method: 'GET',
      type: initiatorToType(p.initiatorType),
      status: 0,
      mimeType: '',
      failed: '',
      startTime: p.startTime || 0,
    });
  }
  perfItems.sort((a, b) => (b.startTime || 0) - (a.startTime || 0));

  return networkItems
    .concat(perfItems)
    .slice(0, limit)
    .map((it) => ({
      url: it.url,
      method: it.method || 'GET',
      type: it.type || 'Other',
      status: it.status || 0,
      mimeType: it.mimeType || '',
      failed: it.failed || '',
    }));
}

export function pickResourceTarget(map, url, method) {
  let target = null;
  for (const it of map.values()) {
    if (it.url !== url) continue;
    if (method && it.method && it.method !== method) continue;
    if (!target || (it.startTime || 0) >= (target.startTime || 0)) target = it;
  }
  return target;
}
