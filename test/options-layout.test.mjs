import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const html = fs.readFileSync(path.join(root, 'src', 'options', 'options.html'), 'utf8');
const js = fs.readFileSync(path.join(root, 'src', 'options', 'options.js'), 'utf8');

test('options 页面脚本引用的元素 ID 均存在于 HTML', () => {
  const ids = new Set();
  for (const match of js.matchAll(/\$\('([^']+)'\)/g)) ids.add(match[1]);
  assert.ok(ids.size > 20);
  for (const id of ids) {
    assert.equal(html.includes(`id="${id}"`), true, `HTML 缺少 id="${id}"`);
  }
});

test('options 页面使用左侧主菜单切换页面资源与规则管理', () => {
  assert.match(html, /class="[^"]*app-shell/);
  assert.match(html, /class="[^"]*app-sidebar/);
  assert.match(html, /class="[^"]*main-menu/);
  assert.match(html, /id="menuResources"[^>]*aria-controls="resourcesView"/);
  assert.match(html, /id="menuRules"[^>]*aria-controls="rulesView"/);
  assert.match(html, /id="resourcesView"/);
  assert.match(html, /id="rulesView"[^>]*class="[^"]*hidden/);
});

test('规则管理内部保留规则配置与规则列表二级页签', () => {
  assert.match(html, /class="[^"]*rule-tabs/);
  assert.match(html, /id="rulesEditorPane"/);
  assert.match(html, /id="rulesListPane"/);
});
