import {
  applyBodyRewrite,
  applyHeaderModsArray,
  decodeUtf8Base64,
  isTextualContentType,
  isUtf8CompatibleContentType,
  stripBodyHeaders,
  toBase64,
} from './codec.js';
import { ruleMatches } from './matcher.js';
import { CDP_TIMEOUT_MS, MAX_REWRITE_BODY_BYTES } from './constants.js';

const TEXTUAL_RESOURCE_TYPES = ['Document', 'Script', 'Stylesheet', 'XHR', 'Fetch', 'Manifest'];
const TERMINAL_METHODS = new Set([
  'Fetch.fulfillRequest',
  'Fetch.continueRequest',
  'Fetch.continueResponse',
  'Fetch.failRequest',
]);
const NO_BODY_STATUSES = new Set([204, 205, 304]);
const SENSITIVE_REDIRECT_HEADERS = new Set([
  'host',
  'authorization',
  'cookie',
  'proxy-authorization',
  'origin',
  'referer',
]);

function withTimeout(promise, timeoutMs, label) {
  if (!timeoutMs || timeoutMs <= 0) return promise;
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${timeoutMs}ms`)), timeoutMs);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function createSafeSender(send, timeoutMs) {
  let terminal = false;
  const wrapped = async (tabId, method, params) => {
    if (terminal && TERMINAL_METHODS.has(method)) return { skipped: true };
    const res = await withTimeout(send(tabId, method, params), timeoutMs, method);
    if (TERMINAL_METHODS.has(method)) terminal = true;
    return res;
  };
  return { send: wrapped, isTerminal: () => terminal };
}

async function continueRequestSafe(send, tabId, requestId, log) {
  try {
    await send(tabId, 'Fetch.continueRequest', { requestId });
    return true;
  } catch (e) {
    if (log) log.warn('[netmorph] continueRequest failed:', e);
    return false;
  }
}

async function failRequestSafe(send, tabId, requestId, log) {
  try {
    await send(tabId, 'Fetch.failRequest', { requestId, errorReason: 'Failed' });
    return true;
  } catch (e) {
    if (log) log.warn('[netmorph] failRequest failed:', e);
    return false;
  }
}

async function continueResponseSafe(send, tabId, requestId, opts, log) {
  try {
    const params = { requestId };
    if (opts) Object.assign(params, opts);
    await send(tabId, 'Fetch.continueResponse', params);
    return true;
  } catch (e) {
    if (opts && (opts.responseHeaders || opts.responseCode != null) && log) {
      log.warn('[netmorph] continueResponse failed; response header modifications were not applied:', e);
    }
    try {
      await send(tabId, 'Fetch.continueRequest', { requestId });
      return true;
    } catch (e2) {
      if (log) log.warn('[netmorph] continueRequest fallback failed:', e2);
      return false;
    }
  }
}

function getRequestHeader(request, name) {
  const target = name.toLowerCase();
  const entries = Object.entries((request && request.headers) || {});
  for (const [key, value] of entries) {
    if (String(key).toLowerCase() === target) return value == null ? '' : String(value);
  }
  return '';
}

function getHeader(headers, name) {
  const target = name.toLowerCase();
  const found = (headers || []).find((h) => String(h.name).toLowerCase() === target);
  return found ? found.value : '';
}

function buildMockHeaders(a, request) {
  const headers = (Array.isArray(a.headers) ? a.headers : [])
    .filter((h) => h && h.name)
    .map((h) => ({ name: String(h.name), value: h.value == null ? '' : String(h.value) }));
  const has = (name) => headers.some((h) => h.name.toLowerCase() === name);
  const hasCT = has('content-type');
  if (!hasCT && a.contentType) headers.push({ name: 'Content-Type', value: String(a.contentType) });
  if (a.addCors !== false) {
    const origin = getRequestHeader(request, 'origin');
    if (origin) {
      const existingAcao = headers.find((h) => h.name.toLowerCase() === 'access-control-allow-origin');
      if (!existingAcao) {
        headers.push({ name: 'Access-Control-Allow-Origin', value: origin });
        if (!has('access-control-allow-credentials')) {
          headers.push({ name: 'Access-Control-Allow-Credentials', value: 'true' });
        }
        if (!has('vary')) headers.push({ name: 'Vary', value: 'Origin' });
      } else if (existingAcao.value === origin && !has('access-control-allow-credentials')) {
        headers.push({ name: 'Access-Control-Allow-Credentials', value: 'true' });
      }
    } else if (!has('access-control-allow-origin')) {
      headers.push({ name: 'Access-Control-Allow-Origin', value: '*' });
    }
    const requestedHeaders = getRequestHeader(request, 'access-control-request-headers');
    if (requestedHeaders && !has('access-control-allow-headers')) {
      headers.push({ name: 'Access-Control-Allow-Headers', value: requestedHeaders });
    }
    const requestedMethod = getRequestHeader(request, 'access-control-request-method');
    if (requestedMethod && !has('access-control-allow-methods')) {
      headers.push({ name: 'Access-Control-Allow-Methods', value: requestedMethod });
    }
  }
  return headers;
}

function isCrossOrigin(fromUrl, toUrl) {
  try {
    return new URL(fromUrl).origin !== new URL(toUrl).origin;
  } catch (e) {
    return true;
  }
}

function responseContinueOptions(headers, statusCode, hasHeaderRules) {
  return hasHeaderRules ? { responseCode: statusCode, responseHeaders: headers } : null;
}

export async function handleRequestStage(tabId, p, matched, ctx) {
  const { send, log = console } = ctx;
  const { requestId, request } = p;
  try {
    const mock = matched.find((r) => r && r.action && r.action.type === 'mockResponse');
    if (mock) {
      const a = mock.action;
      const status = Number(a.status) || 200;
      const noBody = NO_BODY_STATUSES.has(status) || (request && request.method === 'HEAD');
      await send(tabId, 'Fetch.fulfillRequest', {
        requestId,
        responseCode: status,
        responseHeaders: buildMockHeaders(a, request),
        body: noBody ? '' : toBase64(typeof a.body === 'string' ? a.body : ''),
      });
      return true;
    }

    const redirect = matched.find(
      (r) => r && r.action && r.action.type === 'redirect' && r.action.targetUrl && String(r.action.targetUrl).trim()
    );
    const headerRules = matched.filter(
      (r) =>
        r &&
        r.action &&
        r.action.type === 'modifyHeaders' &&
        Array.isArray(r.action.requestHeaders) &&
        r.action.requestHeaders.length
    );

    const targetUrl = redirect ? String(redirect.action.targetUrl).trim() : null;
    if (!targetUrl && !headerRules.length) return false;

    const params = { requestId };
    if (targetUrl) params.url = targetUrl;
    if (headerRules.length) {
      let arr = [];
      const reqHeaders = (request && request.headers) || {};
      for (const [k, v] of Object.entries(reqHeaders)) arr.push({ name: k, value: v });
      const crossOrigin = targetUrl && request && request.url ? isCrossOrigin(request.url, targetUrl) : false;
      if (crossOrigin) {
        arr = arr.filter((h) => !SENSITIVE_REDIRECT_HEADERS.has(String(h.name).toLowerCase()));
      }
      for (const r of headerRules) arr = applyHeaderModsArray(arr, r.action.requestHeaders);
      if (targetUrl) arr = arr.filter((h) => h.name.toLowerCase() !== 'host');
      params.headers = arr;
    }
    await send(tabId, 'Fetch.continueRequest', params);
    return true;
  } catch (e) {
    log.warn('[netmorph] request stage error:', e);
    await continueRequestSafe(send, tabId, requestId, log);
    return true;
  }
}

export async function handleResponseStage(tabId, p, matched, ctx) {
  const { send, log = console } = ctx;
  const { requestId, responseStatusCode, responseHeaders, request } = p;
  const statusCode = responseStatusCode || 200;
  const headerRules = matched.filter(
    (r) =>
      r &&
      r.action &&
      r.action.type === 'modifyHeaders' &&
      Array.isArray(r.action.responseHeaders) &&
      r.action.responseHeaders.length
  );
  const rewriteRules = matched.filter((r) => r && r.action && r.action.type === 'rewriteBody');

  let headers = (responseHeaders || []).map((h) => ({ name: h.name, value: h.value }));
  for (const r of headerRules) headers = applyHeaderModsArray(headers, r.action.responseHeaders);
  const hasHeaderRules = headerRules.length > 0;
  const continueOpts = () => responseContinueOptions(headers, statusCode, hasHeaderRules);
  const isTerminal = ctx.isTerminal || (() => false);

  const ct = getHeader(headers, 'content-type');
  const noBodyStatus = NO_BODY_STATUSES.has(responseStatusCode);
  const isHead = request && request.method === 'HEAD';
  const isStreaming = p.resourceType === 'EventSource' || /event-stream/i.test(ct);
  const skipRewrite =
    !rewriteRules.length ||
    noBodyStatus ||
    statusCode === 206 ||
    isHead ||
    isStreaming;

  if (skipRewrite) {
    if (isStreaming && rewriteRules.length) {
      log.warn('[netmorph] streaming response body rewrite skipped:', p.request && p.request.url);
    }
    if (hasHeaderRules) {
      await continueResponseSafe(send, tabId, requestId, continueOpts(), log);
    } else if (!isTerminal()) {
      await continueResponseSafe(send, tabId, requestId, null, log);
    }
    return;
  }

  const declaredLength = Number(getHeader(headers, 'content-length'));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_REWRITE_BODY_BYTES) {
    log.warn('[netmorph] response body too large for rewrite; skipped:', declaredLength);
    await continueResponseSafe(send, tabId, requestId, continueOpts(), log);
    return;
  }

  let raw;
  let base64Encoded = false;
  try {
    const res = await send(tabId, 'Fetch.getResponseBody', { requestId });
    raw = res.body;
    base64Encoded = !!res.base64Encoded;
  } catch (e) {
    log.warn('[netmorph] getResponseBody failed:', e);
    await continueResponseSafe(send, tabId, requestId, continueOpts(), log);
    return;
  }

  const textualContentType = isTextualContentType(ct);
  const knownBinaryContentType = ct && !textualContentType;
  const textual = knownBinaryContentType
    ? false
    : textualContentType
      ? isUtf8CompatibleContentType(ct)
      : TEXTUAL_RESOURCE_TYPES.includes(p.resourceType);
  if (!textual) {
    await continueResponseSafe(send, tabId, requestId, continueOpts(), log);
    return;
  }

  if (typeof raw === 'string') {
    const estimatedBytes = base64Encoded ? Math.floor((raw.length * 3) / 4) : raw.length;
    if (estimatedBytes > MAX_REWRITE_BODY_BYTES) {
      log.warn('[netmorph] response body too large for rewrite; skipped:', estimatedBytes);
      await continueResponseSafe(send, tabId, requestId, continueOpts(), log);
      return;
    }
  }

  let text;
  if (base64Encoded) {
    text = decodeUtf8Base64(typeof raw === 'string' ? raw : '');
    if (text == null) {
      await continueResponseSafe(send, tabId, requestId, continueOpts(), log);
      return;
    }
  } else {
    text = typeof raw === 'string' ? raw : '';
  }
  if (new TextEncoder().encode(text).length > MAX_REWRITE_BODY_BYTES) {
    log.warn('[netmorph] decoded response body too large for rewrite; skipped');
    await continueResponseSafe(send, tabId, requestId, continueOpts(), log);
    return;
  }

  for (const r of rewriteRules) text = applyBodyRewrite(text, r.action);
  headers = stripBodyHeaders(headers);

  try {
    await send(tabId, 'Fetch.fulfillRequest', {
      requestId,
      responseCode: statusCode,
      responseHeaders: headers,
      body: toBase64(text),
    });
  } catch (e) {
    log.warn('[netmorph] fulfillRequest failed:', e);
    await continueResponseSafe(
      send,
      tabId,
      requestId,
      responseContinueOptions(headers, statusCode, true),
      log
    );
  }
}

export async function handlePaused(tabId, p, rules, ctx) {
  const { send: rawSend, log = console, timeoutMs = CDP_TIMEOUT_MS } = ctx;
  const safe = createSafeSender(rawSend, timeoutMs);
  const stageCtx = { ...ctx, send: safe.send, log, timeoutMs, isTerminal: safe.isTerminal };
  const isResponse = typeof p.responseStatusCode === 'number';
  const req = {
    url: (p.request && p.request.url) || '',
    method: (p.request && p.request.method) || 'GET',
    resourceType: p.resourceType || '',
  };

  let matched = [];
  try {
    matched = (Array.isArray(rules) ? rules : []).filter((r) => ruleMatches(r, req));
  } catch (e) {
    log.warn('[netmorph] rule matching error:', e);
  }

  try {
    if (isResponse) {
      await handleResponseStage(tabId, p, matched, stageCtx);
    } else {
      const handled = matched.length ? await handleRequestStage(tabId, p, matched, stageCtx) : false;
      if (!handled && !safe.isTerminal()) await continueRequestSafe(safe.send, tabId, p.requestId, log);
    }
  } catch (e) {
    log.warn('[netmorph] paused handler error:', e);
  }

  if (!safe.isTerminal()) {
    const released = isResponse
      ? await continueResponseSafe(safe.send, tabId, p.requestId, null, log)
      : await continueRequestSafe(safe.send, tabId, p.requestId, log);
    if (!released && !safe.isTerminal()) {
      await failRequestSafe(safe.send, tabId, p.requestId, log);
    }
  }
}
