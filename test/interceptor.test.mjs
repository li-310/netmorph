import test from 'node:test';
import assert from 'node:assert/strict';
import { handlePaused } from '../src/background/interceptor.js';
import { fromBase64 } from '../src/background/codec.js';

function makeCtx(handlers = {}) {
  const calls = [];
  const send = async (tabId, method, params = {}) => {
    calls.push({ tabId, method, params });
    if (handlers[method]) return handlers[method](params);
    return {};
  };
  return { calls, ctx: { send, log: { warn() {} } } };
}

const URL = 'https://a.com/api/list?page=1';

function reqParams(overrides = {}) {
  return {
    requestId: 'req-1',
    resourceType: 'XHR',
    request: { url: URL, method: 'GET', headers: { 'User-Agent': 'test', Host: 'a.com' } },
    ...overrides,
  };
}

function mockRule(actionOverrides = {}) {
  return {
    id: 'r-mock',
    enabled: true,
    match: { urlPattern: URL, method: 'GET', resourceTypes: ['Fetch'] },
    action: {
      type: 'mockResponse',
      status: 200,
      contentType: 'application/json;charset=UTF-8',
      body: '{"ok":true}',
      headers: [{ name: 'X-Test', value: '1' }],
      addCors: true,
      ...actionOverrides,
    },
  };
}

test('mockResponse 在请求阶段直接 fulfill（含 base64 响应体）', async () => {
  const { calls, ctx } = makeCtx();
  await handlePaused(7, reqParams(), [mockRule()], ctx);

  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, 'Fetch.fulfillRequest');
  const p = calls[0].params;
  assert.equal(p.requestId, 'req-1');
  assert.equal(p.responseCode, 200);
  assert.equal(fromBase64(p.body), '{"ok":true}');

  const names = p.responseHeaders.map((h) => h.name.toLowerCase());
  assert.ok(names.includes('content-type'));
  assert.ok(names.includes('x-test'));
  assert.ok(names.includes('access-control-allow-origin'));
  assert.equal(p.responseHeaders.find((h) => h.name.toLowerCase() === 'content-type').value, 'application/json;charset=UTF-8');
});

test('mockResponse 保留已有 CORS 头，addCors=false 时不追加', async () => {
  const { calls, ctx } = makeCtx();
  await handlePaused(
    7,
    reqParams(),
    [mockRule({ headers: [{ name: 'access-control-allow-origin', value: 'https://a.com' }] })],
    ctx
  );
  const headers = calls[0].params.responseHeaders;
  assert.equal(headers.filter((h) => h.name.toLowerCase() === 'access-control-allow-origin').length, 1);
  assert.equal(headers.find((h) => h.name.toLowerCase() === 'access-control-allow-origin').value, 'https://a.com');

  const second = makeCtx();
  await handlePaused(7, reqParams(), [mockRule({ addCors: false, headers: [] })], second.ctx);
  assert.equal(
    second.calls[0].params.responseHeaders.some((h) => h.name.toLowerCase() === 'access-control-allow-origin'),
    false
  );
});

test('重定向与请求头修改在请求阶段通过 continueRequest 应用', async () => {
  const rules = [
    {
      enabled: true,
      match: { urlPattern: URL },
      action: { type: 'redirect', targetUrl: 'https://b.com/new' },
    },
    {
      enabled: true,
      match: { urlPattern: URL },
      action: {
        type: 'modifyHeaders',
        requestHeaders: [
          { op: 'set', name: 'X-Token', value: 'abc' },
          { op: 'remove', name: 'user-agent' },
        ],
      },
    },
  ];
  const { calls, ctx } = makeCtx();
  await handlePaused(7, reqParams(), rules, ctx);

  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, 'Fetch.continueRequest');
  assert.equal(calls[0].params.url, 'https://b.com/new');
  const headers = calls[0].params.headers;
  assert.ok(headers.some((h) => h.name === 'X-Token' && h.value === 'abc'));
  assert.ok(!headers.some((h) => h.name.toLowerCase() === 'user-agent'));
  assert.ok(!headers.some((h) => h.name.toLowerCase() === 'host'));
});

test('无命中规则时直接 continueRequest', async () => {
  const { calls, ctx } = makeCtx();
  await handlePaused(7, reqParams(), [], ctx);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, 'Fetch.continueRequest');
  assert.equal(calls[0].params.requestId, 'req-1');
});

function responseParams(overrides = {}) {
  return {
    requestId: 'req-2',
    resourceType: 'XHR',
    responseStatusCode: 200,
    responseHeaders: [
      { name: 'Content-Type', value: 'application/json' },
      { name: 'Content-Length', value: '16' },
      { name: 'Content-Encoding', value: 'gzip' },
      { name: 'X-Trace', value: 't1' },
    ],
    request: { url: URL, method: 'GET' },
    ...overrides,
  };
}

function rewriteRule(actionOverrides = {}) {
  return {
    id: 'r-rewrite',
    enabled: true,
    match: { urlPattern: URL, method: 'GET', resourceTypes: ['Fetch'] },
    action: { type: 'rewriteBody', pattern: 'guest', replacement: 'admin', useRegex: true, flags: 'g', ...actionOverrides },
  };
}

test('rewriteBody 在响应阶段替换内容并清理 body 相关头', async () => {
  const { calls, ctx } = makeCtx({
    'Fetch.getResponseBody': () => ({ body: '{"user":"guest"}', base64Encoded: false }),
  });
  await handlePaused(7, responseParams(), [rewriteRule()], ctx);

  assert.equal(calls[0].method, 'Fetch.getResponseBody');
  assert.equal(calls[1].method, 'Fetch.fulfillRequest');
  const p = calls[1].params;
  assert.equal(p.responseCode, 200);
  assert.equal(fromBase64(p.body), '{"user":"admin"}');
  const names = p.responseHeaders.map((h) => h.name.toLowerCase());
  assert.deepEqual(names, ['content-type', 'x-trace']);
});

test('rewriteBody 支持 base64 响应体解码后再替换', async () => {
  const raw = Buffer.from('你好 guest', 'utf8').toString('base64');
  const { calls, ctx } = makeCtx({
    'Fetch.getResponseBody': () => ({ body: raw, base64Encoded: true }),
  });
  await handlePaused(
    7,
    responseParams({ responseHeaders: [{ name: 'Content-Type', value: 'text/plain; charset=utf-8' }] }),
    [rewriteRule()],
    ctx
  );
  assert.equal(fromBase64(calls[1].params.body), '你好 admin');
});

test('响应阶段无 rewrite 规则时 continueResponse；HEAD 与 204 跳过重写', async () => {
  const a = makeCtx();
  await handlePaused(7, responseParams(), [], a.ctx);
  assert.equal(a.calls.length, 1);
  assert.equal(a.calls[0].method, 'Fetch.continueResponse');

  const b = makeCtx();
  await handlePaused(7, responseParams({ request: { url: URL, method: 'HEAD' } }), [rewriteRule()], b.ctx);
  assert.equal(b.calls[0].method, 'Fetch.continueResponse');
  assert.equal(b.calls.some((c) => c.method === 'Fetch.getResponseBody'), false);

  const c = makeCtx();
  await handlePaused(7, responseParams({ responseStatusCode: 204 }), [rewriteRule()], c.ctx);
  assert.equal(c.calls[0].method, 'Fetch.continueResponse');
});

test('二进制响应跳过重写并继续原始响应', async () => {
  const { calls, ctx } = makeCtx({
    'Fetch.getResponseBody': () => ({ body: 'AAAA', base64Encoded: true }),
  });
  await handlePaused(
    7,
    responseParams({
      resourceType: 'Image',
      responseHeaders: [{ name: 'Content-Type', value: 'image/png' }],
    }),
    [rewriteRule()],
    ctx
  );
  assert.equal(calls.some((c) => c.method === 'Fetch.fulfillRequest'), false);
  assert.ok(calls.some((c) => c.method === 'Fetch.continueResponse'));
});

test('continueResponse 不被支持时回退到 continueRequest', async () => {
  const { calls, ctx } = makeCtx({
    'Fetch.continueResponse': () => {
      throw new Error('method not found');
    },
  });
  await handlePaused(7, responseParams(), [], ctx);
  assert.deepEqual(
    calls.map((c) => c.method),
    ['Fetch.continueResponse', 'Fetch.continueRequest']
  );
});

test('响应阶段 modifyHeaders 修改响应头并通过 continueResponse 继续', async () => {
  const rule = {
    enabled: true,
    match: { urlPattern: URL },
    action: {
      type: 'modifyHeaders',
      requestHeaders: [],
      responseHeaders: [{ op: 'set', name: 'Access-Control-Allow-Origin', value: '*' }],
    },
  };
  const { calls, ctx } = makeCtx();
  await handlePaused(7, responseParams(), [rule], ctx);
  assert.equal(calls[0].method, 'Fetch.continueResponse');
  assert.equal(calls[0].params.responseCode, 200);
  assert.ok(
    calls[0].params.responseHeaders.some(
      (h) => h.name.toLowerCase() === 'access-control-allow-origin' && h.value === '*'
    )
  );
});

test('XHR/Fetch 二进制响应不做 UTF-8 往返并继续原始响应', async () => {
  const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0xff, 0xfe]).toString('base64');
  const { calls, ctx } = makeCtx({
    'Fetch.getResponseBody': () => ({ body: bytes, base64Encoded: true }),
  });
  await handlePaused(
    7,
    responseParams({
      resourceType: 'XHR',
      responseHeaders: [{ name: 'Content-Type', value: 'application/octet-stream' }],
    }),
    [rewriteRule()],
    ctx
  );
  assert.equal(calls.some((c) => c.method === 'Fetch.fulfillRequest'), false);
  assert.ok(calls.some((c) => c.method === 'Fetch.continueResponse'));
});

test('缺少 Content-Type 的 XHR 非法 UTF-8 响应跳过重写', async () => {
  const bytes = Buffer.from([0xff, 0xfe, 0x00]).toString('base64');
  const { calls, ctx } = makeCtx({
    'Fetch.getResponseBody': () => ({ body: bytes, base64Encoded: true }),
  });
  await handlePaused(
    7,
    responseParams({ resourceType: 'XHR', responseHeaders: [] }),
    [rewriteRule()],
    ctx
  );
  assert.equal(calls.some((c) => c.method === 'Fetch.fulfillRequest'), false);
  assert.ok(calls.some((c) => c.method === 'Fetch.continueResponse'));
});

test('非 UTF-8 charset 响应跳过重写', async () => {
  const bytes = Buffer.from([0xff, 0xfe]).toString('base64');
  const { calls, ctx } = makeCtx({
    'Fetch.getResponseBody': () => ({ body: bytes, base64Encoded: true }),
  });
  await handlePaused(
    7,
    responseParams({ responseHeaders: [{ name: 'Content-Type', value: 'text/plain; charset=gbk' }] }),
    [rewriteRule()],
    ctx
  );
  assert.equal(calls.some((c) => c.method === 'Fetch.fulfillRequest'), false);
  assert.ok(calls.some((c) => c.method === 'Fetch.continueResponse'));
});

test('SSE/EventSource 响应跳过完整 Body 读取与重写', async () => {
  const { calls, ctx } = makeCtx({
    'Fetch.getResponseBody': () => ({ body: 'data: guest\n\n', base64Encoded: false }),
  });
  await handlePaused(
    7,
    responseParams({
      resourceType: 'EventSource',
      responseHeaders: [{ name: 'Content-Type', value: 'text/event-stream' }],
    }),
    [rewriteRule()],
    ctx
  );
  assert.equal(calls.some((c) => c.method === 'Fetch.getResponseBody'), false);
  assert.ok(calls.some((c) => c.method === 'Fetch.continueResponse'));
});

test('超过 Body 大小上限时跳过重写', async () => {
  const { calls, ctx } = makeCtx();
  await handlePaused(
    7,
    responseParams({
      responseHeaders: [
        { name: 'Content-Type', value: 'application/json' },
        { name: 'Content-Length', value: String(6 * 1024 * 1024) },
      ],
    }),
    [rewriteRule()],
    ctx
  );
  assert.equal(calls.some((c) => c.method === 'Fetch.getResponseBody'), false);
  assert.ok(calls.some((c) => c.method === 'Fetch.continueResponse'));
});

test('异常规则不会抛出或遗留 paused 请求', async () => {
  const badRule = {
    enabled: true,
    match: { urlPattern: URL, method: 123 },
    action: { type: 'rewriteBody', pattern: '[', replacement: 'x', useRegex: true },
  };
  const { calls, ctx } = makeCtx();
  await handlePaused(7, reqParams(), [badRule], ctx);
  assert.ok(calls.length >= 1);
  assert.ok(calls.some((c) => c.method === 'Fetch.continueRequest'));
});

test('continueResponse 失败且带响应头修改时记录告警并回退', async () => {
  const logs = [];
  const { calls, ctx } = makeCtx({
    'Fetch.continueResponse': () => {
      throw new Error('method not found');
    },
  });
  ctx.log = { warn: (...args) => logs.push(args) };
  const rule = {
    enabled: true,
    match: { urlPattern: URL },
    action: {
      type: 'modifyHeaders',
      requestHeaders: [],
      responseHeaders: [{ op: 'set', name: 'X-Test', value: '1' }],
    },
  };
  await handlePaused(7, responseParams(), [rule], ctx);
  assert.ok(calls.some((c) => c.method === 'Fetch.continueRequest'));
  assert.ok(logs.some((args) => args.join(' ').includes('response header modifications')));
});

test('getResponseBody 失败时仍应用已计算出的响应头修改', async () => {
  const { calls, ctx } = makeCtx({
    'Fetch.getResponseBody': () => {
      throw new Error('no body');
    },
  });
  const rule = {
    enabled: true,
    match: { urlPattern: URL },
    action: {
      type: 'modifyHeaders',
      requestHeaders: [],
      responseHeaders: [{ op: 'set', name: 'X-Test', value: '1' }],
    },
  };
  await handlePaused(7, responseParams(), [rewriteRule(), rule], ctx);
  const continued = calls.find((c) => c.method === 'Fetch.continueResponse');
  assert.ok(continued);
  assert.ok(continued.params.responseHeaders.some((h) => h.name === 'X-Test' && h.value === '1'));
});

test('continueRequest/continueResponse 均失败时使用 failRequest 释放请求', async () => {
  const { calls, ctx } = makeCtx({
    'Fetch.continueResponse': () => {
      throw new Error('continueResponse failed');
    },
    'Fetch.continueRequest': () => {
      throw new Error('continueRequest failed');
    },
  });
  await handlePaused(7, responseParams({ responseStatusCode: 304 }), [rewriteRule()], ctx);
  assert.ok(calls.some((c) => c.method === 'Fetch.failRequest'));
});

test('Mock CORS 在带 Origin 时回显来源并允许凭据', async () => {
  const { calls, ctx } = makeCtx();
  await handlePaused(
    7,
    reqParams({
      request: {
        url: URL,
        method: 'GET',
        headers: {
          Origin: 'https://a.com',
          'Access-Control-Request-Headers': 'X-Token',
          'Access-Control-Request-Method': 'POST',
        },
      },
    }),
    [mockRule()],
    ctx
  );
  const headers = calls[0].params.responseHeaders;
  const find = (name) => headers.find((h) => h.name.toLowerCase() === name);
  assert.equal(find('access-control-allow-origin').value, 'https://a.com');
  assert.equal(find('access-control-allow-credentials').value, 'true');
  assert.equal(find('access-control-allow-headers').value, 'X-Token');
  assert.equal(find('access-control-allow-methods').value, 'POST');
});

test('getResponseBody 超时后释放 paused 请求', async () => {
  const { calls, ctx } = makeCtx({
    'Fetch.getResponseBody': () => new Promise(() => {}),
  });
  ctx.timeoutMs = 15;
  const start = Date.now();
  await handlePaused(7, responseParams(), [rewriteRule()], ctx);
  assert.ok(Date.now() - start < 1000);
  assert.ok(calls.some((c) => c.method === 'Fetch.continueResponse'));
});
