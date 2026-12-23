import test from 'node:test';
import assert from 'node:assert/strict';
import { renderIconPng } from '../scripts/icons.mjs';

test('激活与未激活图标内容不同且尺寸正确', () => {
  const active = renderIconPng(16, true);
  const inactive = renderIconPng(16, false);
  assert.deepEqual([...active.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  assert.equal(active.readUInt32BE(16), 16);
  assert.equal(active.readUInt32BE(20), 16);
  assert.notDeepEqual(active, inactive);
  assert.equal(renderIconPng(32, true).readUInt32BE(16), 32);
});
