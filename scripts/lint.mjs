import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SKIP_DIRS = new Set(['node_modules', 'dist', 'release', '.git']);
const errors = [];
let checkedFiles = 0;

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name) || entry.name.startsWith('.dist-')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

function rel(p) {
  return path.relative(root, p);
}

const files = walk(root);

/* 1. 语法检查 */

for (const file of files) {
  if (!/\.(js|mjs)$/.test(file)) continue;
  checkedFiles++;
  const res = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
  if (res.status !== 0) {
    errors.push(`语法错误 ${rel(file)}: ${(res.stderr || '').trim()}`);
  }
}

/* 2. JSON 校验 */

for (const file of files) {
  if (!file.endsWith('.json')) continue;
  try {
    JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    errors.push(`JSON 解析失败 ${rel(file)}: ${e.message}`);
  }
}

/* 3. manifest 检查 */

const manifestPath = path.join(root, 'src', 'manifest.json');
let manifest = null;
try {
  manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
} catch (e) {
  errors.push(`manifest 解析失败 ${rel(manifestPath)}: ${e.message}`);
}

if (manifest) {
  const ALLOWED_PERMISSIONS = new Set(['debugger', 'storage', 'tabs', 'activeTab', 'scripting']);
  if (manifest.manifest_version !== 3) errors.push('manifest_version 必须为 3');
  if (!manifest.name || !manifest.description) errors.push('manifest 缺少 name 或 description');
  if (manifest.background?.type !== 'module') errors.push('background 必须使用 type: module');
  for (const perm of manifest.permissions || []) {
    if (!ALLOWED_PERMISSIONS.has(perm)) {
      errors.push(`未评审的权限声明: ${perm}（请先确认必要性并更新白名单）`);
    }
  }
  if ((manifest.permissions || []).includes('scripting') || (manifest.permissions || []).includes('activeTab')) {
    errors.push('当前设计不依赖 scripting/activeTab，请移除');
  }

  const srcRefs = [];
  if (manifest.action?.default_popup) srcRefs.push(manifest.action.default_popup);
  if (manifest.options_page) srcRefs.push(manifest.options_page);
  if (manifest.background?.service_worker) srcRefs.push(manifest.background.service_worker);
  if (manifest.icons) srcRefs.push(...Object.values(manifest.icons));
  if (manifest.action?.default_icon) srcRefs.push(...Object.values(manifest.action.default_icon));
  for (const ref of srcRefs) {
    if (!ref.endsWith('.png') && !fs.existsSync(path.join(root, 'src', ref))) {
      errors.push(`manifest 引用的源文件不存在: ${ref}`);
    }
  }
  for (const [size, ref] of Object.entries(manifest.icons || {})) {
    if (!ref.endsWith(`icon${size}.png`)) errors.push(`manifest 图标 ${size} 的路径异常: ${ref}`);
  }
}

/* 4. HTML 检查（无内联脚本/事件、本地资源存在） */

for (const file of files) {
  if (!file.endsWith('.html')) continue;
  const html = fs.readFileSync(file, 'utf8');
  const dir = path.dirname(file);

  if (/<script(?![^>]*\bsrc=)[^>]*>[\s\S]*?\S[\s\S]*?<\/script>/.test(html)) {
    errors.push(`发现内联脚本（MV3 CSP 禁止）: ${rel(file)}`);
  }
  if (/\son[a-z]+\s*=/i.test(html)) {
    errors.push(`发现内联事件处理器: ${rel(file)}`);
  }
  if (/javascript:/i.test(html)) {
    errors.push(`发现 javascript: URL: ${rel(file)}`);
  }
  for (const m of html.matchAll(/(?:src|href)=["']([^"']+)["']/g)) {
    const ref = m[1];
    if (/^(https?:|data:|\/\/|#)/.test(ref)) continue;
    if (!fs.existsSync(path.resolve(dir, ref))) {
      errors.push(`引用文件不存在 ${rel(file)} -> ${ref}`);
    }
  }
}

/* 5. 源文件禁止遗留旧日志前缀/旧产品名 */

for (const file of files) {
  if (!file.startsWith(path.join(root, 'src'))) continue;
  if (!/\.(js|mjs|html)$/.test(file)) continue;
  const text = fs.readFileSync(file, 'utf8');
  if (text.includes('[net-rewriter]')) errors.push(`遗留旧日志前缀 [net-rewriter]: ${rel(file)}`);
  if (text.includes('Network Rewriter')) errors.push(`遗留旧产品名 Network Rewriter: ${rel(file)}`);
}

if (errors.length) {
  console.error(`\n✗ lint 失败（${errors.length} 项）:`);
  for (const e of errors) console.error('  - ' + e);
  process.exit(1);
}
console.log(`✓ lint 通过（检查 ${checkedFiles} 个 JS 文件）`);
