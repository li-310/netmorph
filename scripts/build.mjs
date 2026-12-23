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

function validateManifest(manifest) {
  const errors = [];
  if (manifest.manifest_version !== 3) errors.push('manifest_version 必须为 3');
  if (!manifest.name) errors.push('缺少 name');
  if (!manifest.version) errors.push('缺少 version');
  const refs = [];
  if (manifest.action?.default_popup) refs.push(manifest.action.default_popup);
  if (manifest.options_page) refs.push(manifest.options_page);
  if (manifest.background?.service_worker) refs.push(manifest.background.service_worker);
  for (const ref of refs) {
    if (!fs.existsSync(path.join(distDir, ref))) errors.push(`manifest 引用的文件不存在: ${ref}`);
  }
  return errors;
}

function build() {
  const pkg = readJson(path.join(root, 'package.json'));

  fs.rmSync(distDir, { recursive: true, force: true });
  fs.mkdirSync(distDir, { recursive: true });
  fs.cpSync(srcDir, distDir, { recursive: true });

  const manifestPath = path.join(distDir, 'manifest.json');
  const manifest = readJson(manifestPath);
  manifest.version = pkg.version;
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');

  const iconsDir = path.join(distDir, 'icons');
  fs.mkdirSync(iconsDir, { recursive: true });
  for (const size of ICON_SIZES) {
    fs.writeFileSync(path.join(iconsDir, `icon${size}.png`), renderIconPng(size));
  }

  const errors = validateManifest(manifest);
  if (errors.length) {
    for (const e of errors) console.error('  ✗', e);
    process.exit(1);
  }

  console.log(`[build] NetMorph v${manifest.version} -> dist/`);
}

build();

if (WATCH) {
  let timer = null;
  const rebuild = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      try {
        build();
        console.log('[watch] rebuilt');
      } catch (e) {
        console.error('[watch] build failed:', e);
      }
    }, 120);
  };
  fs.watch(srcDir, { recursive: true }, rebuild);
  fs.watch(path.join(root, 'package.json'), rebuild);
  console.log('[watch] watching src/ ...');
}
