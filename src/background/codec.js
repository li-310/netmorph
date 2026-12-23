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

const STRIP_ON_REWRITE_RE =
  /^(content-length|content-encoding|transfer-encoding|content-md5|digest|content-range|etag)$/i;

const CHARSET_RE = /charset\s*=\s*"?([^";\s]+)/i;

export function bytesToBase64(bytes) {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function toBase64(str) {
  return bytesToBase64(new TextEncoder().encode(str));
}

export function fromBase64Bytes(b64) {
  const binary = atob(b64 || '');
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export function fromBase64(b64) {
  return new TextDecoder('utf-8').decode(fromBase64Bytes(b64));
}

export function decodeUtf8Base64(b64) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(fromBase64Bytes(b64));
  } catch (e) {
    return null;
  }
}

export function isTextualContentType(ct) {
  return TEXTUAL_CT_RE.test(ct || '');
}

export function isUtf8CompatibleContentType(ct) {
  const m = CHARSET_RE.exec(ct || '');
  if (!m) return true;
  return /^(utf-?8|us-ascii)$/i.test(m[1]);
}

export function applyHeaderModsArray(headers, mods) {
  const list = (Array.isArray(headers) ? headers : [])
    .filter((h) => h && h.name != null)
    .map((h) => ({ name: String(h.name), value: h.value == null ? '' : String(h.value) }));
  for (const mod of Array.isArray(mods) ? mods : []) {
    const rawName = mod && mod.name;
    if (rawName == null) continue;
    const name = String(rawName);
    if (!name) continue;
    const lower = name.toLowerCase();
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
    if (a.replaceAll === false) {
      const idx = text.indexOf(pattern);
      if (idx < 0) return text;
      return text.slice(0, idx) + replacement + text.slice(idx + pattern.length);
    }
    return text.split(pattern).join(replacement);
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
