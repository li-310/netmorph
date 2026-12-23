export const KNOWN_TYPES = [
  'XHR',
  'Fetch',
  'Document',
  'Script',
  'Stylesheet',
  'Image',
  'Media',
  'Font',
  'EventSource',
  'Manifest',
  'Other',
];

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

export function sendMessage(msg, timeoutMs = 30000) {
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve({ ok: false, error: `请求超时（${timeoutMs}ms）` });
    }, timeoutMs);
    try {
      chrome.runtime.sendMessage(msg, (res) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (chrome.runtime.lastError) resolve({ ok: false, error: chrome.runtime.lastError.message });
        else resolve(res || { ok: false, error: 'no response' });
      });
    } catch (e) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ok: false, error: (e && e.message) || String(e) });
    }
  });
}

export function normalizeType(type) {
  return KNOWN_TYPES.includes(type) ? type : 'Other';
}

export function exactUrlPattern(url) {
  const value = String(url || '').trim();
  return value ? 'exact:' + value : '*';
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

function formatJsonLossless(raw) {
  let out = '';
  let indent = 0;
  let inString = false;
  let escaped = false;
  const pad = () => '  '.repeat(indent);
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (inString) {
      out += ch;
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
    } else if (ch === '{' || ch === '[') {
      let j = i + 1;
      while (j < raw.length && /\s/.test(raw[j])) j++;
      const closer = ch === '{' ? '}' : ']';
      if (raw[j] === closer) {
        out += ch + closer;
        i = j;
      } else {
        indent++;
        out += ch + '\n' + pad();
      }
    } else if (ch === '}' || ch === ']') {
      indent = Math.max(0, indent - 1);
      out += '\n' + pad() + ch;
    } else if (ch === ',') {
      out += ',\n' + pad();
    } else if (ch === ':') {
      out += ': ';
    } else if (!/\s/.test(ch)) {
      out += ch;
    }
  }
  return out;
}

export function formatJsonText(text) {
  const raw = typeof text === 'string' ? text : '';
  if (!raw.trim()) return { ok: false, text: raw, changed: false, error: '响应体为空' };
  try {
    JSON.parse(raw);
    const formatted = formatJsonLossless(raw);
    return { ok: true, text: formatted, changed: formatted !== raw, error: '' };
  } catch (e) {
    return { ok: false, text: raw, changed: false, error: (e && e.message) || String(e) };
  }
}

export function actionSummary(action) {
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

let localRulesQueue = Promise.resolve();

export function runWithRulesLock(task) {
  const run = async () => task();
  const locks = typeof navigator !== 'undefined' && navigator.locks;
  if (locks && typeof locks.request === 'function') {
    return locks.request('netmorph-rules', run);
  }
  const result = localRulesQueue.then(run, run);
  localRulesQueue = result.catch(() => {});
  return result;
}

export async function readRules() {
  const data = await chrome.storage.local.get({ rules: [] });
  return Array.isArray(data.rules) ? data.rules : [];
}

export async function writeRules(rules) {
  await chrome.storage.local.set({ rules });
}

export async function updateRules(mutator) {
  return runWithRulesLock(async () => {
    const current = await readRules();
    const next = await mutator(current);
    if (Array.isArray(next)) {
      await writeRules(next);
      return next;
    }
    return current;
  });
}
