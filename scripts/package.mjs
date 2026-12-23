import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createZipFromDir } from './zip.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const distDir = path.join(root, 'dist');
const releaseDir = path.join(root, 'release');

function run(label, args) {
  const res = spawnSync(process.execPath, args, { cwd: root, stdio: 'inherit' });
  if (res.error || res.status !== 0) {
    console.error(`[package] ${label} failed`);
    process.exit(res.status || 1);
  }
}

run('lint', [path.join(root, 'scripts', 'lint.mjs')]);
run('test', ['--test']);
run('build', [path.join(root, 'scripts', 'build.mjs')]);

const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const zipName = `netmorph-v${pkg.version}.zip`;
const zipPath = path.join(releaseDir, zipName);
fs.mkdirSync(releaseDir, { recursive: true });
if (fs.existsSync(zipPath)) fs.rmSync(zipPath);

const result = createZipFromDir(distDir, zipPath);
const hash = crypto.createHash('sha256').update(fs.readFileSync(zipPath)).digest('hex');
console.log(`[package] ${path.relative(root, zipPath)} (${result.files} files, ${result.bytes} bytes)`);
console.log(`[package] sha256 ${hash}`);
