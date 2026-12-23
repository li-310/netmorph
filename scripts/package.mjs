import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const distDir = path.join(root, 'dist');
const releaseDir = path.join(root, 'release');

const buildRes = spawnSync(process.execPath, [path.join(root, 'scripts', 'build.mjs')], { stdio: 'inherit' });
if (buildRes.status !== 0) process.exit(buildRes.status || 1);

const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const zipName = `netmorph-v${pkg.version}.zip`;
const zipPath = path.join(releaseDir, zipName);
fs.mkdirSync(releaseDir, { recursive: true });
if (fs.existsSync(zipPath)) fs.rmSync(zipPath);

const zipRes = spawnSync('zip', ['-r', '-q', zipPath, '.'], { cwd: distDir, stdio: 'inherit' });
if (zipRes.error || zipRes.status !== 0) {
  console.error('[package] zip 命令不可用或执行失败，可直接将 dist/ 目录作为扩展加载或手动压缩');
  process.exit(1);
}
console.log(`[package] ${path.relative(root, zipPath)}`);
