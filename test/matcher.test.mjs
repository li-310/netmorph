import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildFallbackPatterns,
  buildPatterns,
  cdpUrlPattern,
  matchesUrl,
  resourceTypeMatches,
  ruleMatches,
  ruleStages,
} from '../src/background/matcher.js';

test('matchesUrl 支持通配符与正则', () => {
  assert.equal(matchesUrl('*://*/api/user*', 'https://a.com/api/user/list'), true);
  assert.equal(matchesUrl('*://*/api/user*', 'https://a.com/api/order'), false);
  assert.equal(matchesUrl('https://a.com/a?b=1', 'https://a.com/a?b=1'), true);
  assert.equal(matchesUrl('regex:^https://a\\.com/api/(user|order)', 'https://a.com/api/order/1'), true);
  assert.equal(matchesUrl('regex:[', 'https://a.com'), false);
  assert.equal(matchesUrl('*', 'https://anything'), true);
  assert.equal(matchesUrl('exact:https://a.com/a?b=1', 'https://a.com/a?b=1'), true);
  assert.equal(matchesUrl('exact:https://a.com/a?b=1', 'https://a.com/aXb=1'), false);
});

test('resourceTypeMatches 将 XHR 与 Fetch 视为等价', () => {
  assert.equal(resourceTypeMatches(['Fetch'], 'XHR'), true);
  assert.equal(resourceTypeMatches(['XHR'], 'Fetch'), true);
  assert.equal(resourceTypeMatches(['XHR'], 'Script'), false);
  assert.equal(resourceTypeMatches(['Script'], 'Script'), true);
  assert.equal(resourceTypeMatches([], 'Image'), true);
  assert.equal(resourceTypeMatches(['Script'], ''), false);
  assert.equal(resourceTypeMatches(['Other'], 'Ping'), true);
});

test('ruleMatches 综合校验 enabled/method/url/type', () => {
  const rule = {
    enabled: true,
    match: { urlPattern: '*://*/api/*', method: 'GET', resourceTypes: ['Fetch'] },
    action: { type: 'rewriteBody', pattern: 'a', replacement: 'b' },
  };
  assert.equal(ruleMatches(rule, { url: 'https://x.com/api/1', method: 'get', resourceType: 'XHR' }), true);
  assert.equal(ruleMatches(rule, { url: 'https://x.com/api/1', method: 'POST', resourceType: 'XHR' }), false);
  assert.equal(ruleMatches(rule, { url: 'https://x.com/api/1', method: 'GET', resourceType: 'Script' }), false);
  assert.equal(ruleMatches({ ...rule, enabled: false }, { url: 'https://x.com/api/1', method: 'GET' }), false);
  assert.equal(ruleMatches({ ...rule, match: { ...rule.match, method: 123 } }, { url: 'https://x.com/api/1', method: 'GET', resourceType: 'XHR' }), true);
});

test('ruleStages 按动作类型返回拦截阶段', () => {
  assert.deepEqual(ruleStages({ action: { type: 'mockResponse' } }), ['Request']);
  assert.deepEqual(ruleStages({ action: { type: 'redirect', targetUrl: 'https://x' } }), ['Request']);
  assert.deepEqual(ruleStages({ action: { type: 'rewriteBody' } }), ['Response']);
  assert.deepEqual(
    ruleStages({
      action: {
        type: 'modifyHeaders',
        requestHeaders: [{ name: 'A', value: '1' }],
        responseHeaders: [{ name: 'B', value: '2' }],
      },
    }),
    ['Request', 'Response']
  );
  assert.deepEqual(ruleStages({ action: { type: 'modifyHeaders', requestHeaders: [] } }), []);
  assert.deepEqual(ruleStages({}), []);
});

test('cdpUrlPattern 将无法直接转换的模式退化为 *', () => {
  assert.equal(cdpUrlPattern('*://*.a.com/*'), '*://*.a.com/*');
  assert.equal(cdpUrlPattern('regex:^https://a'), '*');
  assert.equal(cdpUrlPattern('exact:https://a.com/x'), '*');
  assert.equal(cdpUrlPattern('*.a.com/*'), '*');
  assert.equal(cdpUrlPattern(''), '*');
});

test('buildPatterns 跳过禁用规则并按 模式|阶段 去重', () => {
  const rules = [
    { enabled: false, match: { urlPattern: '*://a/*' }, action: { type: 'rewriteBody' } },
    { enabled: true, match: { urlPattern: '*://a/*' }, action: { type: 'rewriteBody' } },
    { enabled: true, match: { urlPattern: '*://a/*' }, action: { type: 'rewriteBody' } },
    {
      enabled: true,
      match: { urlPattern: '*://b/*' },
      action: {
        type: 'modifyHeaders',
        requestHeaders: [{ name: 'A', value: '1' }],
        responseHeaders: [{ name: 'B', value: '2' }],
      },
    },
  ];
  const patterns = buildPatterns(rules);
  assert.deepEqual(patterns, [
    { urlPattern: '*://a/*', requestStage: 'Response' },
    { urlPattern: '*://b/*', requestStage: 'Request' },
    { urlPattern: '*://b/*', requestStage: 'Response' },
  ]);
  assert.deepEqual(buildFallbackPatterns(patterns), [
    { urlPattern: '*', requestStage: 'Response' },
    { urlPattern: '*', requestStage: 'Request' },
  ]);
});
