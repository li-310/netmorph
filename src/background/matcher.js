import { RESOURCE_TYPES } from '../shared/rule-schema.js';

const regexCache = new Map();
const MAX_CACHE_ENTRIES = 200;
const MAX_URL_PATTERN_LENGTH = 2048;

export function clearMatcherCache() {
  regexCache.clear();
}

export function matchesUrl(pattern, url) {
  const key = pattern == null ? '*' : String(pattern);
  if (key.length > MAX_URL_PATTERN_LENGTH) return false;
  const target = url == null ? '' : String(url);
  let re = regexCache.get(key);
  if (!re) {
    try {
      const p = key.trim();
      if (p.startsWith('exact:')) {
        re = new RegExp('^' + escapeRegExp(p.slice(6)) + '$');
      } else if (p.startsWith('regex:')) {
        re = new RegExp(p.slice(6));
      } else {
        const escaped = p
          .replace(/[.+^${}()|[\]\\]/g, '\\$&')
          .replace(/\*/g, '.*')
          .replace(/\?/g, '.');
        re = new RegExp('^' + escaped + '$');
      }
    } catch (e) {
      re = /$^/;
    }
    if (regexCache.size >= MAX_CACHE_ENTRIES) regexCache.clear();
    regexCache.set(key, re);
  }
  return re.test(target);
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const XHR_LIKE_TYPES = ['XHR', 'Fetch'];

export function resourceTypeMatches(allowed, actual) {
  if (!Array.isArray(allowed) || !allowed.length) return true;
  if (typeof actual !== 'string' || !actual) return false;
  const normalizedActual = RESOURCE_TYPES.includes(actual) ? actual : 'Other';
  if (allowed.includes(normalizedActual)) return true;
  if (XHR_LIKE_TYPES.includes(normalizedActual) && allowed.some((t) => XHR_LIKE_TYPES.includes(t))) return true;
  return false;
}

export function ruleMatches(rule, req) {
  if (!rule || typeof rule !== 'object' || !rule.enabled) return false;
  const m = rule.match && typeof rule.match === 'object' ? rule.match : {};
  const reqMethod = req && typeof req.method === 'string' && req.method ? req.method : 'GET';
  if (m.method != null && typeof m.method === 'string' && m.method.trim()) {
    if (m.method.trim().toUpperCase() !== reqMethod.toUpperCase()) return false;
  }
  const pattern = typeof m.urlPattern === 'string' && m.urlPattern.trim() ? m.urlPattern : '*';
  if (!matchesUrl(pattern, req && req.url)) return false;
  if (!resourceTypeMatches(m.resourceTypes, req && req.resourceType)) return false;
  return true;
}

export function ruleStages(rule) {
  const a = (rule && rule.action) || {};
  const stages = [];
  if (a.type === 'mockResponse' || a.type === 'redirect') {
    stages.push('Request');
  } else if (a.type === 'rewriteBody') {
    stages.push('Response');
  } else if (a.type === 'modifyHeaders') {
    if (Array.isArray(a.requestHeaders) && a.requestHeaders.length) stages.push('Request');
    if (Array.isArray(a.responseHeaders) && a.responseHeaders.length) stages.push('Response');
  }
  return stages;
}

export function cdpUrlPattern(p) {
  p = String(p || '*').trim();
  if (!p || p.startsWith('regex:') || p.startsWith('exact:')) return '*';
  if (!/^[a-zA-Z*]+:\/\//.test(p)) return '*';
  return p;
}

export function buildPatterns(rules) {
  const out = [];
  const seen = new Set();
  for (const r of Array.isArray(rules) ? rules : []) {
    if (!r || !r.enabled) continue;
    const pat = cdpUrlPattern(r.match && r.match.urlPattern);
    for (const stage of ruleStages(r)) {
      const key = pat + '|' + stage;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ urlPattern: pat, requestStage: stage });
    }
  }
  return out;
}

export function buildFallbackPatterns(patterns) {
  const seen = new Set();
  const fallback = [];
  for (const p of patterns || []) {
    if (!p || seen.has(p.requestStage)) continue;
    seen.add(p.requestStage);
    fallback.push({ urlPattern: '*', requestStage: p.requestStage });
  }
  return fallback;
}
