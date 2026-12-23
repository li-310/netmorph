import test from 'node:test';
import assert from 'node:assert/strict';

test('background 入口生命周期与资源详情不产生隐式 fetch', async () => {
  let targets = [];
  const listeners = {};
  const calls = [];
  const actionCalls = [];
  const failures = new Map();
  let detachCount = 0;

  const chrome = {
    storage: {
      local: {
        async get(defaults, cb) {
          const data = { rules: defaults && defaults.rules != null ? defaults.rules : [] };
          if (typeof cb === 'function') {
            cb(data);
            return undefined;
          }
          return data;
        },
        async set() {},
      },
      onChanged: { addListener() {} },
    },
    runtime: {
      lastError: null,
      getURL(p) {
        return 'chrome-extension://netmorph/' + p;
      },
      onInstalled: { addListener() {} },
      onStartup: { addListener() {} },
      onMessage: {
        addListener(fn) {
          listeners.message = fn;
        },
      },
    },
    debugger: {
      attach(_target, _version, cb) {
        cb();
      },
      detach(_target, cb) {
        detachCount++;
        cb();
      },
      sendCommand(_target, method, _params, cb) {
        calls.push(method);
        const fail = failures.get(method);
        if (fail) {
          chrome.runtime.lastError = { message: fail };
          cb();
          chrome.runtime.lastError = null;
        } else {
          chrome.runtime.lastError = null;
          if (method === 'Runtime.evaluate') cb({ result: { value: JSON.stringify({ timeOrigin: 1000, entries: [] }) } });
          else if (method === 'Network.getResponseBody') cb({ body: 'aGVsbG8=', base64Encoded: true });
          else cb({});
        }
      },
      getTargets(cb) {
        cb(targets);
      },
      onEvent: {
        addListener(fn) {
          listeners.event = fn;
        },
      },
      onDetach: { addListener() {} },
    },
    tabs: { onRemoved: { addListener() {} } },
    action: {
      setIcon(details, cb) {
        actionCalls.push({ type: 'icon', ...details });
        if (cb) cb();
      },
      setTitle(details, cb) {
        actionCalls.push({ type: 'title', ...details });
        if (cb) cb();
      },
      setBadgeText(details, cb) {
        actionCalls.push({ type: 'badge', ...details });
        if (cb) cb();
      },
      setBadgeBackgroundColor(details, cb) {
        actionCalls.push({ type: 'badgeColor', ...details });
        if (cb) cb();
      },
    },
  };

  globalThis.chrome = chrome;
  await import('../src/background/index.js');
  await new Promise((resolve) => setTimeout(resolve, 0));

  function sendMessage(msg) {
    return new Promise((resolve) => {
      listeners.message(msg, {}, resolve);
    });
  }

  targets = [{ tabId: 7, attached: true }];
  const state = await sendMessage({ type: 'getState', tabId: 7 });
  assert.equal(state.ok, true);
  assert.equal(state.attached, true);
  assert.equal(state.ruleCount, 0);

  calls.length = 0;
  actionCalls.length = 0;
  const attach = await sendMessage({ type: 'attach', tabId: 8 });
  assert.equal(attach.ok, true, attach.error);
  assert.ok(calls.includes('Network.enable'));
  assert.ok(calls.includes('Page.enable'));
  assert.ok(calls.includes('Fetch.disable'));
  const activeIcon = actionCalls.find((c) => c.type === 'icon' && c.tabId === 8);
  assert.ok(activeIcon);
  assert.equal(activeIcon.path[16], 'chrome-extension://netmorph/icons/active/icon16.png');
  assert.equal(actionCalls.some((c) => c.type === 'badge' && c.tabId === 8), false);

  actionCalls.length = 0;
  const detach = await sendMessage({ type: 'detach', tabId: 8 });
  assert.equal(detach.ok, true);
  const inactiveIcon = actionCalls.find((c) => c.type === 'icon' && c.tabId === 8);
  assert.ok(inactiveIcon);
  assert.equal(inactiveIcon.path[16], 'chrome-extension://netmorph/icons/icon16.png');
  assert.equal(actionCalls.some((c) => c.type === 'badge' && c.tabId === 8), false);

  failures.set('Network.enable', 'network failed');
  const beforeDetach = detachCount;
  const failedAttach = await sendMessage({ type: 'attach', tabId: 9 });
  assert.equal(failedAttach.ok, false);
  assert.equal(detachCount, beforeDetach + 1);
  failures.delete('Network.enable');

  listeners.event({ tabId: 7 }, 'Network.requestWillBeSent', {
    requestId: 'r1',
    type: 'XHR',
    request: { url: 'https://a.com/x', method: 'GET' },
  });
  listeners.event({ tabId: 7 }, 'Network.responseReceived', {
    requestId: 'r1',
    type: 'XHR',
    response: { url: 'https://a.com/x', status: 200, statusText: 'OK', headers: { 'content-type': 'text/plain' } },
  });
  calls.length = 0;
  failures.set('Network.getResponseBody', 'No resource with given identifier found');
  const detail = await sendMessage({
    type: 'getResourceDetail',
    tabId: 7,
    url: 'https://a.com/x',
    method: 'GET',
    requestId: 'r1',
  });
  failures.delete('Network.getResponseBody');
  assert.equal(detail.ok, true);
  assert.match(detail.detail.error, /No resource/);
  assert.equal(calls.includes('Runtime.evaluate'), false);

  calls.length = 0;
  const resources = await sendMessage({ type: 'getResources', tabId: 7 });
  assert.equal(resources.ok, true);
  assert.equal(resources.resources[0].requestId, 'r1');

  const invalid = await sendMessage({ type: 'getState', tabId: -1 });
  assert.equal(invalid.ok, false);
});
