import test from 'node:test';
import assert from 'node:assert/strict';
import { actionSummary, exactUrlPattern, formatJsonText, normalizeType } from '../src/ui/shared.js';

test('exactUrlPattern 生成字面 URL 匹配并避免通配符扩大范围', () => {
  assert.equal(exactUrlPattern('https://a.com/user?id=1&x=*'), 'exact:https://a.com/user?id=1&x=*');
  assert.equal(exactUrlPattern(''), '*');
});

test('normalizeType 与 actionSummary 保持统一展示语义', () => {
  assert.equal(normalizeType('Fetch'), 'Fetch');
  assert.equal(normalizeType('Ping'), 'Other');
  assert.equal(actionSummary({ type: 'mockResponse', status: 201, contentType: 'text/plain' }), 'Mock 响应：201 text/plain');
  assert.equal(actionSummary({ type: 'rewriteBody', pattern: '', replacement: 'x' }), '重写响应体：整体替换');
});

test('formatJsonText 格式化合法 JSON 并保留非法内容', () => {
  const formatted = formatJsonText('{"a":1,"b":[{"c":"中"}]}');
  assert.equal(formatted.ok, true);
  assert.equal(formatted.changed, true);
  assert.equal(formatted.text, '{\n  "a": 1,\n  "b": [\n    {\n      "c": "中"\n    }\n  ]\n}');
  const invalid = formatJsonText('{"a":');
  assert.equal(invalid.ok, false);
  assert.equal(invalid.text, '{"a":');
  assert.equal(formatJsonText('').ok, false);
  const lossless = formatJsonText('{"big":12345678901234567890,"s":"a,b:{c}\\"d\\""}');
  assert.equal(lossless.ok, true);
  assert.ok(lossless.text.includes('12345678901234567890'));
  assert.ok(lossless.text.includes('"a,b:{c}\\"d\\""'));
  assert.equal(formatJsonText('{"a":{}}').text, '{\n  "a": {}\n}');
});
