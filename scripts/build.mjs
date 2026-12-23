import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderIconPng } from './icons.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const srcDir = path.join(root, 'src');
const distDir = path.join(root, 'dist');
const ICON_SIZES = [16, 32, 48, 128];
const WATCH = process.argv.includes('--watch');

function readJson(p) {
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

function validateManifest(manifest, outDir) {
  const errors = [];
  if (manifest.manifest_version !== 3) errors.push('manifest_version 必须为 3');
  if (!manifest.name) errors.push('缺少 name');
  if (!manifest.version) errors.push('缺少 version');
  const refs = [];
  if (manifest.action?.default_popup) refs.push(manifest.action.default_popup);
  if (manifest.options_page) refs.push(manifest.options_page);
  if (manifest.background?.service_worker) refs.push(manifest.background.service_worker);
  if (manifest.icons) refs.push(...Object.values(manifest.icons));
  if (manifest.action?.default_icon) refs.push(...Object.values(manifest.action.default_icon));
  for (const ref of [...new Set(refs)]) {
    if (!fs.existsSync(path.join(outDir, ref))) errors.push(`manifest 引用的文件不存在: ${ref}`);
  }
  return errors;
}

function build() {
  const pkg = readJson(path.join(root, 'package.json'));
  const nonce = `${process.pid}-${Date.now()}`;
  const stagingDir = path.join(root, `.dist-new-${nonce}`);
  const backupDir = path.join(root, `.dist-old-${nonce}`);

  try {
    fs.rmSync(stagingDir, { recursive: true, force: true });
    fs.rmSync(backupDir, { recursive: true, force: true });
    fs.mkdirSync(stagingDir, { recursive: true });
    fs.cpSync(srcDir, stagingDir, { recursive: true });

    const manifestPath = path.join(stagingDir, 'manifest.json');
    const manifest = readJson(manifestPath);
    manifest.version = pkg.version;
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');

    const iconsDir = path.join(stagingDir, 'icons');
    const activeIconsDir = path.join(iconsDir, 'active');
    fs.mkdirSync(activeIconsDir, { recursive: true });
    for (const size of ICON_SIZES) {
      fs.writeFileSync(path.join(iconsDir, `icon${size}.png`), renderIconPng(size, false));
      fs.writeFileSync(path.join(activeIconsDir, `icon${size}.png`), renderIconPng(size, true));
    }

    const errors = validateManifest(manifest, stagingDir);
    if (errors.length) throw new Error(errors.join('\n'));

    if (fs.existsSync(distDir)) fs.renameSync(distDir, backupDir);
    try {
      fs.renameSync(stagingDir, distDir);
    } catch (e) {
      if (fs.existsSync(backupDir) && !fs.existsSync(distDir)) fs.renameSync(backupDir, distDir);
      throw e;
    }
    fs.rmSync(backupDir, { recursive: true, force: true });
    console.log(`[build] NetMorph v${manifest.version} -> dist/`);
  } catch (e) {
    fs.rmSync(stagingDir, { recursive: true, force: true });
    if (fs.existsSync(backupDir) && !fs.existsSync(distDir)) fs.renameSync(backupDir, distDir);
    throw e;
  }
}

function listDirs(dir, out = []) {
  out.push(dir);
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (e) {
    return out;
  }
  for (const entry of entries) {
    if (entry.isDirectory()) listDirs(path.join(dir, entry.name), out);
  }
  return out;
}

function watchRecursive(dir, onChange) {
  const watchers = new Map();
  const watchDir = (target) => {
    if (watchers.has(target)) return;
    try {
      const watcher = fs.watch(target, () => {
        refresh();
        onChange();
      });
      watcher.on('error', () => {
        watcher.close();
        watchers.delete(target);
      });
      watchers.set(target, watcher);
    } catch (e) {
      void e;
    }
  };
  const refresh = () => {
    const dirs = new Set(listDirs(dir));
    for (const target of dirs) watchDir(target);
    for (const [target, watcher] of watchers) {
      if (dirs.has(target)) continue;
      watcher.close();
      watchers.delete(target);
    }
  };
  refresh();
  return () => {
    for (const watcher of watchers.values()) watcher.close();
    watchers.clear();
  };
}

try {
  build();
} catch (e) {
  console.error('[build] failed:', (e && e.message) || String(e));
  if (!WATCH) process.exit(1);
}

if (WATCH) {
  let timer = null;
  const rebuild = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      try {
        build();
        console.log('[watch] rebuilt');
      } catch (e) {
        console.error('[watch] build failed:', (e && e.message) || String(e));
      }
    }, 120);
  };
  watchRecursive(srcDir, rebuild);
  try {
    fs.watch(path.join(root, 'package.json'), rebuild);
  } catch (e) {
    void e;
  }
  console.log('[watch] watching src/ ...');
}
