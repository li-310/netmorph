import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeRule, normalizeRules, validateRule } from '../src/shared/rule-schema.js';

function baseRule(overrides = {}) {
  return {
    id: 'r-1',
    name: 'test',
    enabled: true,
    match: { urlPattern: '*://a.com/*', method: 'get', resourceTypes: ['Fetch'] },
    action: { type: 'rewriteBody', pattern: 'a', replacement: 'b', useRegex: false },
    ...overrides,
  };
}

test('normalizeRule 规范化合法规则', () => {
  const res = normalizeRule(baseRule());
  assert.equal(res.ok, true);
  assert.equal(res.rule.match.method, 'GET');
  assert.equal(res.rule.action.useRegex, false);
  assert.equal(res.rule.action.flags, 'g');
});

test('normalizeRule 拒绝非法 ID、Header、状态码和动作', () => {
  assert.equal(normalizeRule(baseRule({ id: { bad: true } })).ok, false);
  assert.equal(normalizeRule(baseRule({ enabled: 'yes' })).ok, false);
  assert.equal(
    normalizeRule(
      baseRule({
        action: { type: 'mockResponse', status: 700, headers: [], body: '' },
      })
    ).ok,
    false
  );
  assert.equal(
    normalizeRule(
      baseRule({
        action: { type: 'mockResponse', status: 200, headers: [null], body: '' },
      })
    ).ok,
    false
  );
  assert.equal(
    normalizeRule(
      baseRule({
        action: { type: 'mockResponse', status: 200, headers: [{ name: 'Bad Name', value: 'x' }] },
      })
    ).ok,
    false
  );
  assert.equal(normalizeRule(baseRule({ action: { type: 'redirect', targetUrl: 'https://' } })).ok, false);
  assert.equal(normalizeRule(baseRule({ action: { type: 'redirect', targetUrl: 'ftp://a.com/x' } })).ok, false);
  assert.equal(
    normalizeRule(baseRule({ action: { type: 'rewriteBody', pattern: '[', useRegex: true, flags: 'g' } })).ok,
    false
  );
  assert.equal(
    normalizeRule(baseRule({ match: { urlPattern: 'regex:[', method: '', resourceTypes: [] } })).ok,
    false
  );
  assert.equal(
    normalizeRule(baseRule({ match: { urlPattern: '*', method: '', resourceTypes: ['Unknown'] } })).ok,
    false
  );
  assert.equal(normalizeRule(baseRule({ action: { type: 'modifyHeaders', requestHeaders: [], responseHeaders: [] } })).ok, false);
});

test('normalizeRules 过滤无效规则并返回明确错误', () => {
  const out = normalizeRules([baseRule(), baseRule({ id: null }), { id: 'bad', action: { type: 'nope' } }], {
    generateId: false,
  });
  assert.equal(out.rules.length, 1);
  assert.equal(out.errors.length, 2);
  assert.match(out.errors[0], /第 2 条/);
});

test('validateRule 保存时返回规范化规则', () => {
  const res = validateRule(
    baseRule({
      action: { type: 'modifyHeaders', requestHeaders: [{ op: 'remove', name: 'User-Agent', value: 'x' }] },
    })
  );
  assert.equal(res.ok, true);
  assert.equal(res.rule.id, 'r-1');
  assert.equal(res.rule.action.requestHeaders[0].value, '');
});
