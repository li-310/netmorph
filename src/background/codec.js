const TEXTUAL_CT_RE = /text\/|json|javascript|ecmascript|xml|svg|x-www-form-urlencoded|event-stream/i;

const SKIP_MOCK_HEADERS = new Set([
  'content-type',
  'content-length',
  'content-encoding',
  'transfer-encoding',
  'connection',
  'keep-alive',
  'date',
  'set-cookie',
]);

const STRIP_ON_REWRITE_RE = /^(content-length|content-encoding|transfer-encoding)$/i;

export function toBase64(str) {
  const bytes = new TextEncoder().encode(str);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function fromBase64(b64) {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new TextDecoder('utf-8').decode(bytes);
}

export function isTextualContentType(ct) {
  return TEXTUAL_CT_RE.test(ct || '');
}

export function applyHeaderModsArray(headers, mods) {
  const list = headers.map((h) => ({ name: h.name, value: h.value }));
  for (const mod of mods || []) {
    const name = mod && mod.name;
    if (!name) continue;
    const lower = String(name).toLowerCase();
    if (mod.op === 'remove') {
      for (let i = list.length - 1; i >= 0; i--) {
        if (list[i].name.toLowerCase() === lower) list.splice(i, 1);
      }
    } else {
      let found = false;
      for (const h of list) {
        if (h.name.toLowerCase() === lower) {
          h.name = name;
          h.value = mod.value == null ? '' : String(mod.value);
          found = true;
        }
      }
      if (!found) list.push({ name, value: mod.value == null ? '' : String(mod.value) });
    }
  }
  return list;
}

export function applyBodyRewrite(text, a) {
  const replacement = typeof a.replacement === 'string' ? a.replacement : '';
  const pattern = typeof a.pattern === 'string' ? a.pattern : '';
  if (!pattern) return replacement;
  if (a.useRegex === false) {
    return a.replaceAll === false ? text.replace(pattern, replacement) : text.split(pattern).join(replacement);
  }
  const flags = typeof a.flags === 'string' ? a.flags : 'g';
  try {
    return text.replace(new RegExp(pattern, flags), replacement);
  } catch (e) {
    return text;
  }
}

export function stripBodyHeaders(headers) {
  return headers.filter((h) => !STRIP_ON_REWRITE_RE.test(h.name));
}

export function filterMockHeaders(headersObj) {
  const out = [];
  if (!headersObj) return out;
  for (const [name, value] of Object.entries(headersObj)) {
    if (!name || SKIP_MOCK_HEADERS.has(name.toLowerCase())) continue;
    out.push({ name, value: value == null ? '' : String(value) });
  }
  return out;
}

export function findContentType(headersObj, mimeType) {
  if (headersObj) {
    for (const [name, value] of Object.entries(headersObj)) {
      if (name.toLowerCase() === 'content-type') return String(value || '');
    }
  }
  return mimeType || '';
}
