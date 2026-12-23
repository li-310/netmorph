import { MAX_RESOURCES, MAX_RESOURCES_RESPONSE } from './constants.js';

export function createResourceMap() {
  return new Map();
}

export function clearResourceMap(map) {
  if (map && typeof map.clear === 'function') map.clear();
}

function trimMap(map, max) {
  const limit = max > 0 ? max : MAX_RESOURCES;
  while (map.size > limit) {
    const firstKey = map.keys().next().value;
    map.delete(firstKey);
  }
}

function makeEntry(requestId, req, type, now) {
  return {
    requestId,
    url: req.url || '',
    method: (req.method || 'GET').toUpperCase(),
    type: type || 'Other',
    status: 0,
    statusText: '',
    mimeType: '',
    headers: null,
    startTime: now,
    finished: false,
    failed: '',
  };
}

export function applyNetworkEvent(map, method, params, options = {}) {
  if (!params || !params.requestId) return;
  const now = options.now != null ? options.now : Date.now();
  const max = options.max || MAX_RESOURCES;

  if (method === 'Network.requestWillBeSent') {
    const req = params.request || {};
    const existing = map.get(params.requestId);
    if (existing && params.redirectResponse) {
      const rr = params.redirectResponse;
      const historyKey = `redirect:${params.requestId}:${existing.startTime || 0}:${existing.url || ''}`;
      map.set(historyKey, {
        ...existing,
        requestId: '',
        status: rr.status || 0,
        statusText: rr.statusText || '',
        mimeType: rr.mimeType || '',
        headers: rr.headers || null,
        finished: true,
        redirectOf: params.requestId,
      });
    }
    map.set(params.requestId, makeEntry(params.requestId, req, params.type, now));
    trimMap(map, max);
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
      const entry = makeEntry(params.requestId, { url: res.url || '', method: 'GET' }, params.type, now);
      entry.status = res.status || 0;
      entry.statusText = res.statusText || '';
      entry.mimeType = res.mimeType || '';
      entry.headers = res.headers || null;
      map.set(params.requestId, entry);
      trimMap(map, max);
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

export function listResources(map, perfInput, options = {}) {
  const limit = options.limit || MAX_RESOURCES_RESPONSE;
  const perfEntries = Array.isArray(perfInput) ? perfInput : (perfInput && perfInput.entries) || [];
  const timeOrigin =
    !Array.isArray(perfInput) && perfInput && Number.isFinite(Number(perfInput.timeOrigin))
      ? Number(perfInput.timeOrigin)
      : 0;

  const rawNetwork = Array.from(map.values()).filter((it) => it.url && !SKIP_URL_RE.test(it.url));
  const byKey = new Map();
  for (const it of rawNetwork) {
    const method = (it.method || 'GET').toUpperCase();
    const key = method + ' ' + it.url;
    const prev = byKey.get(key);
    if (!prev || (it.startTime || 0) >= (prev.startTime || 0)) byKey.set(key, it);
  }
  const networkItems = Array.from(byKey.values());
  const netKeys = new Set(networkItems.map((it) => (it.method || 'GET').toUpperCase() + ' ' + it.url));

  const perfItems = [];
  const perfSeen = new Set();
  for (const p of perfEntries) {
    if (!p || !p.url) continue;
    if (SKIP_URL_RE.test(p.url)) continue;
    if (perfSeen.has(p.url) || netKeys.has('GET ' + p.url)) continue;
    perfSeen.add(p.url);
    const relative = Number.isFinite(Number(p.startTime)) ? Number(p.startTime) : 0;
    perfItems.push({
      requestId: '',
      url: p.url,
      method: 'GET',
      type: initiatorToType(p.initiatorType),
      status: 0,
      statusText: '',
      mimeType: '',
      failed: '',
      startTime: timeOrigin ? timeOrigin + relative : relative,
    });
  }

  return networkItems
    .concat(perfItems)
    .sort((a, b) => (b.startTime || 0) - (a.startTime || 0))
    .slice(0, limit)
    .map((it) => ({
      requestId: it.requestId || '',
      url: it.url,
      method: it.method || 'GET',
      type: it.type || 'Other',
      status: it.status || 0,
      mimeType: it.mimeType || '',
      failed: it.failed || '',
    }));
}

export function pickResourceTarget(map, url, method, requestId) {
  const wantedMethod = typeof method === 'string' && method ? method.toUpperCase() : '';
  if (typeof requestId === 'string' && requestId) {
    const exact = map.get(requestId);
    if (!exact || exact.url !== url) return null;
    if (wantedMethod && (exact.method || 'GET').toUpperCase() !== wantedMethod) return null;
    return exact;
  }
  let target = null;
  for (const it of map.values()) {
    if (it.url !== url) continue;
    if (wantedMethod && (it.method || 'GET').toUpperCase() !== wantedMethod) continue;
    if (!target || (it.startTime || 0) >= (target.startTime || 0)) target = it;
  }
  return target;
}
