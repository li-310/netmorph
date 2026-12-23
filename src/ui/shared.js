export const KNOWN_TYPES = ['XHR', 'Fetch', 'Document', 'Script', 'Stylesheet', 'Image', 'Media', 'Font', 'Other'];

export const ACTION_NAMES = {
  rewriteBody: '重写响应体',
  mockResponse: 'Mock 响应',
  redirect: '重定向',
  modifyHeaders: '修改请求/响应头',
};

export const ACTION_SHORT = {
  rewriteBody: '重写',
  mockResponse: 'Mock',
  redirect: '重定向',
  modifyHeaders: '改头',
};

export const ACTION_DEFAULTS = {
  rewriteBody: () => ({ type: 'rewriteBody', pattern: '', replacement: '', useRegex: true, flags: 'g' }),
  mockResponse: () => ({
    type: 'mockResponse',
    status: 200,
    contentType: 'application/json; charset=utf-8',
    body: '',
    headers: [],
    addCors: true,
  }),
  redirect: () => ({ type: 'redirect', targetUrl: '' }),
  modifyHeaders: () => ({ type: 'modifyHeaders', requestHeaders: [], responseHeaders: [] }),
};

export function sendMessage(msg) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(msg, (res) => {
      if (chrome.runtime.lastError) resolve({ ok: false, error: chrome.runtime.lastError.message });
      else resolve(res || { ok: false, error: 'no response' });
    });
  });
}

export function normalizeType(type) {
  return KNOWN_TYPES.includes(type) ? type : 'Other';
}

export function fileNameOf(url) {
  try {
    const u = new URL(url);
    const segs = u.pathname.split('/').filter(Boolean);
    const last = segs.length ? segs[segs.length - 1] : u.hostname;
    return decodeURIComponent(last).slice(0, 40) || u.hostname;
  } catch (e) {
    return String(url || '').slice(0, 40);
  }
}
