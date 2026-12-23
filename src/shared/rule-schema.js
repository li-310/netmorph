export const RESOURCE_TYPES = [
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

export const ACTION_TYPES = ['rewriteBody', 'mockResponse', 'redirect', 'modifyHeaders'];

export const MAX_RULES = 2000;
export const MAX_RULE_TEXT = 2000;
export const MAX_MOCK_BODY = 2 * 1024 * 1024;
export const MAX_REGEX_LENGTH = 1024;

const HEADER_NAME_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const METHOD_RE = /^[A-Z]+$/;

export function isPlainObject(value) {
  return Object.prototype.toString.call(value) === '[object Object]';
}

export function makeRuleId() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
  return 'r-' + Date.now() + '-' + Math.random().toString(36).slice(2);
}

export function isValidHeaderName(name) {
  return typeof name === 'string' && HEADER_NAME_RE.test(name);
}

function normalizeHeaderList(list) {
  if (!Array.isArray(list)) return { ok: false, error: '响应头列表必须是数组' };
  const out = [];
  for (let i = 0; i < list.length; i++) {
    const h = list[i];
    if (!isPlainObject(h)) return { ok: false, error: `第 ${i + 1} 个响应头格式无效` };
    const name = typeof h.name === 'string' ? h.name.trim() : '';
    if (!isValidHeaderName(name)) return { ok: false, error: `第 ${i + 1} 个响应头名称无效` };
    if (h.value != null && typeof h.value !== 'string') return { ok: false, error: `第 ${i + 1} 个响应头值必须是字符串` };
    out.push({ name, value: h.value == null ? '' : h.value });
  }
  return { ok: true, headers: out };
}

function normalizeHeaderMods(list, fieldName) {
  if (list == null) return { ok: true, mods: [] };
  if (!Array.isArray(list)) return { ok: false, error: `${fieldName} 必须是数组` };
  const out = [];
  for (let i = 0; i < list.length; i++) {
    const mod = list[i];
    if (!isPlainObject(mod)) return { ok: false, error: `${fieldName} 第 ${i + 1} 项格式无效` };
    const op = mod.op === 'remove' ? 'remove' : mod.op === 'set' ? 'set' : '';
    if (!op) return { ok: false, error: `${fieldName} 第 ${i + 1} 项操作必须是 set 或 remove` };
    const name = typeof mod.name === 'string' ? mod.name.trim() : '';
    if (!isValidHeaderName(name)) return { ok: false, error: `${fieldName} 第 ${i + 1} 项名称无效` };
    if (op === 'set' && mod.value != null && typeof mod.value !== 'string') {
      return { ok: false, error: `${fieldName} 第 ${i + 1} 项值必须是字符串` };
    }
    out.push({ op, name, value: op === 'remove' ? '' : mod.value == null ? '' : mod.value });
  }
  return { ok: true, mods: out };
}

function normalizeUrlPattern(value) {
  const pattern = value == null ? '*' : value;
  if (typeof pattern !== 'string') return { ok: false, error: 'URL 匹配模式必须是字符串' };
  const out = pattern.trim() || '*';
  if (out.length > MAX_RULE_TEXT) return { ok: false, error: 'URL 匹配模式过长' };
  if (out.startsWith('regex:')) {
    const source = out.slice(6);
    if (source.length > MAX_REGEX_LENGTH) return { ok: false, error: 'URL 正则过长' };
    try {
      new RegExp(source);
    } catch (e) {
      return { ok: false, error: 'URL 正则无效：' + ((e && e.message) || String(e)) };
    }
  }
  return { ok: true, pattern: out };
}

function normalizeAction(raw) {
  if (!isPlainObject(raw)) return { ok: false, error: '缺少动作配置' };
  const type = raw.type;
  if (!ACTION_TYPES.includes(type)) return { ok: false, error: '未知动作类型' };

  if (type === 'rewriteBody') {
    if (raw.pattern != null && typeof raw.pattern !== 'string') return { ok: false, error: '查找内容必须是字符串' };
    if (raw.replacement != null && typeof raw.replacement !== 'string') return { ok: false, error: '替换内容必须是字符串' };
    if (raw.useRegex != null && typeof raw.useRegex !== 'boolean') return { ok: false, error: 'useRegex 必须是布尔值' };
    if (raw.replaceAll != null && typeof raw.replaceAll !== 'boolean') return { ok: false, error: 'replaceAll 必须是布尔值' };
    const pattern = raw.pattern == null ? '' : raw.pattern;
    const replacement = raw.replacement == null ? '' : raw.replacement;
    if (pattern.length > MAX_RULE_TEXT) return { ok: false, error: '查找内容过长' };
    if (replacement.length > MAX_MOCK_BODY) return { ok: false, error: '替换内容过长' };
    const useRegex = raw.useRegex !== false;
    const flags = raw.flags == null ? 'g' : raw.flags;
    if (typeof flags !== 'string' || flags.length > 10) return { ok: false, error: '正则 flags 无效' };
    if (useRegex) {
      if (pattern.length > MAX_REGEX_LENGTH) return { ok: false, error: '正则表达式过长' };
      try {
        new RegExp(pattern, flags);
      } catch (e) {
        return { ok: false, error: '正则表达式无效：' + ((e && e.message) || String(e)) };
      }
    }
    const action = { type, pattern, replacement, useRegex, flags };
    if (raw.replaceAll != null) action.replaceAll = raw.replaceAll;
    return { ok: true, action };
  }

  if (type === 'mockResponse') {
    const status = raw.status == null ? 200 : Number(raw.status);
    if (!Number.isInteger(status) || status < 100 || status > 599) {
      return { ok: false, error: 'Mock 状态码必须是 100-599 的整数' };
    }
    if (raw.contentType != null && typeof raw.contentType !== 'string') return { ok: false, error: 'Content-Type 必须是字符串' };
    if (raw.body != null && typeof raw.body !== 'string') return { ok: false, error: 'Mock 响应体必须是字符串' };
    if (raw.addCors != null && typeof raw.addCors !== 'boolean') return { ok: false, error: 'addCors 必须是布尔值' };
    const contentType = (raw.contentType || 'text/plain; charset=utf-8').trim();
    if (!contentType || contentType.length > 500) return { ok: false, error: 'Content-Type 无效' };
    const body = raw.body == null ? '' : raw.body;
    if (body.length > MAX_MOCK_BODY) return { ok: false, error: 'Mock 响应体过大' };
    const headers = normalizeHeaderList(raw.headers == null ? [] : raw.headers);
    if (!headers.ok) return { ok: false, error: headers.error };
    return {
      ok: true,
      action: {
        type,
        status,
        contentType,
        body,
        headers: headers.headers,
        addCors: raw.addCors !== false,
      },
    };
  }

  if (type === 'redirect') {
    if (typeof raw.targetUrl !== 'string') return { ok: false, error: '重定向目标必须是字符串' };
    const targetUrl = raw.targetUrl.trim();
    let parsed;
    try {
      parsed = new URL(targetUrl);
    } catch (e) {
      return { ok: false, error: '重定向目标需为完整的 http(s) 地址' };
    }
    if (!/^https?:$/.test(parsed.protocol)) return { ok: false, error: '重定向目标需为 http(s) 完整地址' };
    return { ok: true, action: { type, targetUrl } };
  }

  const requestHeaders = normalizeHeaderMods(raw.requestHeaders, '请求头修改');
  if (!requestHeaders.ok) return { ok: false, error: requestHeaders.error };
  const responseHeaders = normalizeHeaderMods(raw.responseHeaders, '响应头修改');
  if (!responseHeaders.ok) return { ok: false, error: responseHeaders.error };
  if (!requestHeaders.mods.length && !responseHeaders.mods.length) {
    return { ok: false, error: '请至少配置一条请求头或响应头修改' };
  }
  return { ok: true, action: { type, requestHeaders: requestHeaders.mods, responseHeaders: responseHeaders.mods } };
}

export function normalizeRule(raw, options = {}) {
  if (!isPlainObject(raw)) return { ok: false, error: '规则必须是对象' };
  let id = raw.id;
  if (id == null) id = options.generateId ? makeRuleId() : '';
  if (typeof id === 'number' && Number.isFinite(id)) id = String(id);
  if (typeof id !== 'string' || !id.trim()) return { ok: false, error: '规则 ID 必须是非空字符串' };
  if (raw.enabled != null && typeof raw.enabled !== 'boolean') return { ok: false, error: 'enabled 必须是布尔值' };
  if (raw.name != null && typeof raw.name !== 'string') return { ok: false, error: '规则名称必须是字符串' };
  const name = (raw.name || '未命名规则').trim().slice(0, 200) || '未命名规则';

  const matchRaw = raw.match == null ? {} : raw.match;
  if (!isPlainObject(matchRaw)) return { ok: false, error: 'match 必须是对象' };
  const url = normalizeUrlPattern(matchRaw.urlPattern);
  if (!url.ok) return { ok: false, error: url.error };
  if (matchRaw.method != null && typeof matchRaw.method !== 'string') return { ok: false, error: '请求方法必须是字符串' };
  const method = (matchRaw.method || '').trim().toUpperCase();
  if (method && (!METHOD_RE.test(method) || method.length > 20)) return { ok: false, error: '请求方法无效' };
  const rtRaw = matchRaw.resourceTypes == null ? [] : matchRaw.resourceTypes;
  if (!Array.isArray(rtRaw)) return { ok: false, error: '资源类型必须是数组' };
  const resourceTypes = [];
  for (const type of rtRaw) {
    if (typeof type !== 'string' || !RESOURCE_TYPES.includes(type)) return { ok: false, error: '包含未知资源类型' };
    if (!resourceTypes.includes(type)) resourceTypes.push(type);
  }

  const action = normalizeAction(raw.action);
  if (!action.ok) return { ok: false, error: action.error };

  return {
    ok: true,
    rule: {
      id: id.trim(),
      name,
      enabled: raw.enabled !== false,
      match: { urlPattern: url.pattern, method, resourceTypes },
      action: action.action,
    },
  };
}

export function normalizeRules(raw, options = {}) {
  if (!Array.isArray(raw)) return { rules: [], errors: ['规则数据必须是数组'] };
  const rules = [];
  const errors = [];
  const limit = Math.min(raw.length, MAX_RULES);
  for (let i = 0; i < limit; i++) {
    const result = normalizeRule(raw[i], { generateId: options.generateId !== false });
    if (result.ok) rules.push(result.rule);
    else errors.push(`第 ${i + 1} 条：${result.error}`);
  }
  if (raw.length > MAX_RULES) errors.push(`规则数量超过上限 ${MAX_RULES}，超出部分已忽略`);
  return { rules, errors };
}

export function validateRule(raw) {
  const result = normalizeRule(raw);
  return result.ok ? { ok: true, rule: result.rule, error: '' } : { ok: false, rule: null, error: result.error };
}
