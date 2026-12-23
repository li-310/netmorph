import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'src', 'manifest.json'), 'utf8'));
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

test('manifest 为 MV3 且使用 module service worker', () => {
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.name, 'NetMorph');
  assert.equal(manifest.version, '0.0.0');
  assert.equal(manifest.background.type, 'module');
  assert.ok(manifest.background.service_worker.endsWith('.js'));
});

test('manifest 权限保持最小集合', () => {
  assert.deepEqual(manifest.permissions, ['debugger', 'storage', 'tabs']);
});

test('manifest 引用的源文件均存在', () => {
  const refs = [
    manifest.action.default_popup,
    manifest.options_page,
    manifest.background.service_worker,
  ];
  for (const ref of refs) {
    assert.equal(fs.existsSync(path.join(root, 'src', ref)), true, `缺少文件: ${ref}`);
  }
});

test('package.json 基本信息', () => {
  assert.equal(pkg.name, 'netmorph');
  assert.match(pkg.version, /^\d+\.\d+\.\d+$/);
  assert.equal(pkg.private, true);
  assert.equal(pkg.type, 'module');
});
