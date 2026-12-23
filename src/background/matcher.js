const regexCache = new Map();

export function clearMatcherCache() {
  regexCache.clear();
}

export function matchesUrl(pattern, url) {
  const key = pattern || '*';
  let re = regexCache.get(key);
  if (!re) {
    try {
      const p = String(key).trim();
      if (p.startsWith('regex:')) {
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
    regexCache.set(key, re);
  }
  return re.test(url || '');
}

// CDP Fetch.requestPaused 对 fetch() 上报的 resourceType 可能是 XHR，
// 与资源列表里的 Fetch 需要视为等价类型。
const XHR_LIKE_TYPES = ['XHR', 'Fetch'];

export function resourceTypeMatches(allowed, actual) {
  if (!Array.isArray(allowed) || !allowed.length) return true;
  if (!actual) return false;
  if (allowed.includes(actual)) return true;
  if (XHR_LIKE_TYPES.includes(actual) && allowed.some((t) => XHR_LIKE_TYPES.includes(t))) return true;
  return false;
}

export function ruleMatches(rule, req) {
  if (!rule || !rule.enabled) return false;
  const m = rule.match || {};
  if (m.method && m.method.toUpperCase() !== (req.method || 'GET').toUpperCase()) return false;
  if (!matchesUrl(m.urlPattern || '*', req.url || '')) return false;
  if (!resourceTypeMatches(m.resourceTypes, req.resourceType)) return false;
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
  if (!p || p.startsWith('regex:')) return '*';
  if (!/^[a-zA-Z*]+:\/\//.test(p)) return '*';
  return p;
}

export function buildPatterns(rules) {
  const out = [];
  const seen = new Set();
  for (const r of rules || []) {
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
    if (seen.has(p.requestStage)) continue;
    seen.add(p.requestStage);
    fallback.push({ urlPattern: '*', requestStage: p.requestStage });
  }
  return fallback;
}
