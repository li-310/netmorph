import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyBodyRewrite,
  applyHeaderModsArray,
  filterMockHeaders,
  findContentType,
  fromBase64,
  isTextualContentType,
  stripBodyHeaders,
  toBase64,
} from '../src/background/codec.js';

test('base64 编解码支持中文与多字节字符', () => {
  const text = 'hello {"name":"张三","emoji":"😀"}';
  assert.equal(fromBase64(toBase64(text)), text);
  assert.equal(toBase64(''), '');
});

test('applyBodyRewrite 支持整体替换、普通替换、正则捕获组', () => {
  assert.equal(applyBodyRewrite('hello guest', { pattern: 'guest', replacement: 'admin', useRegex: true, flags: 'g' }), 'hello admin');
  assert.equal(
    applyBodyRewrite('a=1&a=2', { pattern: 'a=(\\d)', replacement: 'b=$1', useRegex: true, flags: 'g' }),
    'b=1&b=2'
  );
  assert.equal(applyBodyRewrite('a-a', { pattern: 'a', replacement: 'b', useRegex: false }), 'b-b');
  assert.equal(applyBodyRewrite('a-a', { pattern: 'a', replacement: 'b', useRegex: false, replaceAll: false }), 'b-a');
  assert.equal(applyBodyRewrite('a-a', { pattern: 'a', replacement: '$&-$$', useRegex: false, replaceAll: false }), '$&-$$-a');
  assert.equal(applyBodyRewrite('anything', { pattern: '', replacement: 'replaced' }), 'replaced');
  assert.equal(applyBodyRewrite('keep', { pattern: '[', replacement: 'x', useRegex: true, flags: 'g' }), 'keep');
});

test('applyHeaderModsArray 大小写不敏感地设置与删除', () => {
  const headers = [
    { name: 'Content-Type', value: 'text/html' },
    { name: 'Set-Cookie', value: 'a=1' },
    { name: 'Set-Cookie', value: 'b=2' },
  ];
  const out = applyHeaderModsArray(headers, [
    { op: 'set', name: 'content-type', value: 'application/json' },
    { op: 'remove', name: 'SET-COOKIE' },
    { op: 'set', name: 'X-New', value: '1' },
  ]);
  assert.deepEqual(out, [
    { name: 'content-type', value: 'application/json' },
    { name: 'X-New', value: '1' },
  ]);
});

test('stripBodyHeaders 移除与响应体相关的头', () => {
  const out = stripBodyHeaders([
    { name: 'Content-Type', value: 'text/plain' },
    { name: 'Content-Length', value: '10' },
    { name: 'content-encoding', value: 'gzip' },
    { name: 'Transfer-Encoding', value: 'chunked' },
    { name: 'ETag', value: '"abc"' },
    { name: 'Content-Range', value: 'bytes 0-9/20' },
    { name: 'X-Keep', value: '1' },
  ]);
  assert.deepEqual(out, [
    { name: 'Content-Type', value: 'text/plain' },
    { name: 'X-Keep', value: '1' },
  ]);
});

test('filterMockHeaders 过滤不适合 Mock 的响应头', () => {
  const out = filterMockHeaders({
    'content-type': 'application/json',
    'content-length': '12',
    'content-encoding': 'gzip',
    'set-cookie': 'a=1',
    'access-control-allow-origin': '*',
    'x-trace': 'abc',
  });
  assert.deepEqual(out, [
    { name: 'access-control-allow-origin', value: '*' },
    { name: 'x-trace', value: 'abc' },
  ]);
});

test('findContentType 与 isTextualContentType', () => {
  assert.equal(findContentType({ 'Content-Type': 'application/json' }, ''), 'application/json');
  assert.equal(findContentType(null, 'text/html'), 'text/html');
  assert.equal(isTextualContentType('application/json;charset=UTF-8'), true);
  assert.equal(isTextualContentType('text/javascript'), true);
  assert.equal(isTextualContentType('image/png'), false);
  assert.equal(isTextualContentType(''), false);
  assert.equal(isTextualContentType('application/octet-stream'), false);
  assert.equal(isTextualContentType('application/problem+json'), true);
});
