import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyNetworkEvent,
  createResourceMap,
  initiatorToType,
  listResources,
  pickResourceTarget,
} from '../src/background/resources.js';

function seedRequest(map, requestId, url, method = 'GET', now = 1000, type = 'XHR') {
  applyNetworkEvent(map, 'Network.requestWillBeSent', {
    requestId,
    type,
    request: { url, method },
  }, { now });
}

function seedResponse(map, requestId, { status = 200, headers = {}, mimeType = 'application/json', url } = {}, now = 1000) {
  applyNetworkEvent(map, 'Network.responseReceived', {
    requestId,
    type: 'XHR',
    response: { url, status, statusText: 'OK', headers, mimeType },
  }, { now });
}

test('applyNetworkEvent 记录请求、响应与完成状态', () => {
  const map = createResourceMap();
  seedRequest(map, '1', 'https://a.com/api', 'POST', 100);
  seedResponse(map, '1', { status: 201, headers: { 'content-type': 'application/json' }, url: 'https://a.com/api' }, 101);
  applyNetworkEvent(map, 'Network.loadingFinished', { requestId: '1' });

  const it = map.get('1');
  assert.equal(it.url, 'https://a.com/api');
  assert.equal(it.method, 'POST');
  assert.equal(it.status, 201);
  assert.equal(it.statusText, 'OK');
  assert.equal(it.mimeType, 'application/json');
  assert.deepEqual(it.headers, { 'content-type': 'application/json' });
  assert.equal(it.finished, true);
  assert.equal(it.failed, '');
});

test('applyNetworkEvent 记录失败与容量上限', () => {
  const map = createResourceMap();
  seedRequest(map, 'fail', 'https://a.com/fail');
  applyNetworkEvent(map, 'Network.loadingFailed', { requestId: 'fail', errorText: 'net::ERR_FAILED' });
  assert.equal(map.get('fail').failed, 'net::ERR_FAILED');

  const small = createResourceMap();
  for (let i = 0; i < 5; i++) seedRequest(small, String(i), `https://a.com/${i}`, 'GET', i, 'XHR');
  applyNetworkEvent(small, 'Network.requestWillBeSent', {
    requestId: 'new',
    request: { url: 'https://a.com/new', method: 'GET' },
  }, { max: 3 });
  assert.equal(small.size, 3);
  assert.equal(small.has('0'), false);
  assert.equal(small.has('new'), true);
});

test('listResources 去重保留最新、合并 performance 条目并过滤 data/blob', () => {
  const map = createResourceMap();
  seedRequest(map, 'old', 'https://a.com/api', 'GET', 100);
  seedResponse(map, 'old', { status: 200 }, 100);
  seedRequest(map, 'new', 'https://a.com/api', 'GET', 200);
  seedResponse(map, 'new', { status: 500 }, 200);

  const perf = [
    { url: 'https://a.com/api', initiatorType: 'xmlhttprequest', startTime: 10 },
    { url: 'https://a.com/app.js', initiatorType: 'script', startTime: 20 },
    { url: 'data:image/png;base64,xxx', initiatorType: 'img', startTime: 30 },
    { url: 'blob:https://a.com/1', initiatorType: 'fetch', startTime: 40 },
    { url: 'https://a.com/app.js', initiatorType: 'script', startTime: 50 },
  ];
  const out = listResources(map, perf);
  assert.equal(out.length, 2);
  assert.equal(out[0].url, 'https://a.com/api');
  assert.equal(out[0].status, 500);
  assert.equal(out[0].method, 'GET');
  assert.equal(out[1].url, 'https://a.com/app.js');
  assert.equal(out[1].type, 'Script');
  assert.equal(out[1].status, 0);
});

test('pickResourceTarget 返回匹配的最新条目', () => {
  const map = createResourceMap();
  seedRequest(map, 'a', 'https://a.com/api', 'GET', 100);
  seedResponse(map, 'a', { status: 200 }, 100);
  seedRequest(map, 'b', 'https://a.com/api', 'GET', 200);
  seedResponse(map, 'b', { status: 404 }, 200);
  seedRequest(map, 'c', 'https://a.com/api', 'POST', 300);

  assert.equal(pickResourceTarget(map, 'https://a.com/api', 'GET').requestId, 'b');
  assert.equal(pickResourceTarget(map, 'https://a.com/api', 'POST').requestId, 'c');
  assert.equal(pickResourceTarget(map, 'https://a.com/none', 'GET'), null);
});

test('initiatorToType 映射 performance initiatorType', () => {
  assert.equal(initiatorToType('fetch'), 'Fetch');
  assert.equal(initiatorToType('xmlhttprequest'), 'XHR');
  assert.equal(initiatorToType('script'), 'Script');
  assert.equal(initiatorToType('link'), 'Stylesheet');
  assert.equal(initiatorToType('img'), 'Image');
  assert.equal(initiatorToType('unknown'), 'Other');
});
