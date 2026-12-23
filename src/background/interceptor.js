import {
  applyBodyRewrite,
  applyHeaderModsArray,
  fromBase64,
  isTextualContentType,
  stripBodyHeaders,
  toBase64,
} from './codec.js';
import { ruleMatches } from './matcher.js';

const TEXTUAL_RESOURCE_TYPES = ['Document', 'Script', 'Stylesheet', 'XHR', 'Fetch', 'EventSource', 'Manifest'];

async function continueRequestSafe(send, tabId, requestId) {
  try {
    await send(tabId, 'Fetch.continueRequest', { requestId });
    return true;
  } catch (e) {
    return false;
  }
}

async function continueResponseSafe(send, tabId, requestId, opts) {
  try {
    const params = { requestId };
    if (opts) Object.assign(params, opts);
    await send(tabId, 'Fetch.continueResponse', params);
    return true;
  } catch (e) {
    try {
      await send(tabId, 'Fetch.continueRequest', { requestId });
      return true;
    } catch (e2) {
      return false;
    }
  }
}

function buildMockHeaders(a) {
  const headers = (Array.isArray(a.headers) ? a.headers : [])
    .filter((h) => h && h.name)
    .map((h) => ({ name: String(h.name), value: h.value == null ? '' : String(h.value) }));
  const hasCT = headers.some((h) => h.name.toLowerCase() === 'content-type');
  if (!hasCT && a.contentType) headers.push({ name: 'Content-Type', value: String(a.contentType) });
  if (a.addCors !== false) {
    const hasCors = headers.some((h) => h.name.toLowerCase() === 'access-control-allow-origin');
    if (!hasCors) headers.push({ name: 'Access-Control-Allow-Origin', value: '*' });
  }
  return headers;
}

export async function handleRequestStage(tabId, p, matched, ctx) {
  const { send, log = console } = ctx;
  const { requestId, request } = p;
  try {
    const mock = matched.find((r) => r.action && r.action.type === 'mockResponse');
    if (mock) {
      const a = mock.action;
      await send(tabId, 'Fetch.fulfillRequest', {
        requestId,
        responseCode: Number(a.status) || 200,
        responseHeaders: buildMockHeaders(a),
        body: toBase64(typeof a.body === 'string' ? a.body : ''),
      });
      return true;
    }

    const redirect = matched.find(
      (r) => r.action && r.action.type === 'redirect' && r.action.targetUrl && String(r.action.targetUrl).trim()
    );
    const headerRules = matched.filter(
      (r) =>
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
      for (const r of headerRules) arr = applyHeaderModsArray(arr, r.action.requestHeaders);
      if (targetUrl) arr = arr.filter((h) => h.name.toLowerCase() !== 'host');
      params.headers = arr;
    }
    await send(tabId, 'Fetch.continueRequest', params);
    return true;
  } catch (e) {
    log.warn('[netmorph] request stage error:', e);
    await continueRequestSafe(send, tabId, requestId);
    return true;
  }
}

export async function handleResponseStage(tabId, p, matched, ctx) {
  const { send, log = console } = ctx;
  const { requestId, responseStatusCode, responseHeaders, request } = p;
  try {
    const headerRules = matched.filter(
      (r) =>
        r.action &&
        r.action.type === 'modifyHeaders' &&
        Array.isArray(r.action.responseHeaders) &&
        r.action.responseHeaders.length
    );
    const rewriteRules = matched.filter((r) => r.action && r.action.type === 'rewriteBody');

    let headers = (responseHeaders || []).map((h) => ({ name: h.name, value: h.value }));
    for (const r of headerRules) headers = applyHeaderModsArray(headers, r.action.responseHeaders);

    const noBodyStatus = responseStatusCode === 204 || responseStatusCode === 304;
    const isHead = request && request.method === 'HEAD';

    if (!rewriteRules.length || noBodyStatus || isHead) {
      if (headerRules.length) {
        await continueResponseSafe(send, tabId, requestId, {
          responseCode: responseStatusCode || 200,
          responseHeaders: headers,
        });
      } else {
        await continueResponseSafe(send, tabId, requestId);
      }
      return;
    }

    let raw;
    let base64Encoded = false;
    try {
      const res = await send(tabId, 'Fetch.getResponseBody', { requestId });
      raw = res.body;
      base64Encoded = !!res.base64Encoded;
    } catch (e) {
      if (headerRules.length) {
        await continueResponseSafe(send, tabId, requestId, {
          responseCode: responseStatusCode || 200,
          responseHeaders: headers,
        });
      } else {
        await continueResponseSafe(send, tabId, requestId);
      }
      return;
    }

    const ctHeader = headers.find((h) => h.name.toLowerCase() === 'content-type');
    const ct = ctHeader ? ctHeader.value : '';
    const textual = isTextualContentType(ct) || TEXTUAL_RESOURCE_TYPES.includes(p.resourceType);

    if (!textual && base64Encoded) {
      await continueResponseSafe(send, tabId, requestId, {
        responseCode: responseStatusCode || 200,
        responseHeaders: headers,
      });
      return;
    }

    let text = base64Encoded ? fromBase64(raw) : raw;
    for (const r of rewriteRules) text = applyBodyRewrite(text, r.action);

    headers = stripBodyHeaders(headers);

    await send(tabId, 'Fetch.fulfillRequest', {
      requestId,
      responseCode: responseStatusCode || 200,
      responseHeaders: headers,
      body: toBase64(text),
    });
  } catch (e) {
    log.warn('[netmorph] response stage error:', e);
    await continueResponseSafe(send, tabId, requestId);
  }
}

export async function handlePaused(tabId, p, rules, ctx) {
  const { send, log = console } = ctx;
  const req = {
    url: (p.request && p.request.url) || '',
    method: (p.request && p.request.method) || 'GET',
    resourceType: p.resourceType || '',
  };
  const matched = (rules || []).filter((r) => ruleMatches(r, req));
  const isResponse = typeof p.responseStatusCode === 'number';

  if (isResponse) {
    await handleResponseStage(tabId, p, matched, ctx);
  } else {
    const handled = matched.length ? await handleRequestStage(tabId, p, matched, ctx) : false;
    if (!handled) await continueRequestSafe(send, tabId, p.requestId);
  }
}
