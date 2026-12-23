import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createZipFromDir } from '../scripts/zip.mjs';

test('纯 Node ZIP 打包不依赖系统命令且结果可复现', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'netmorph-zip-'));
  const srcDir = path.join(root, 'src');
  const outDir = path.join(root, 'out');
  try {
    fs.mkdirSync(path.join(srcDir, 'nested'), { recursive: true });
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(srcDir, 'a.txt'), 'hello');
    fs.writeFileSync(path.join(srcDir, 'nested', 'b.txt'), 'world');
    const zip1 = path.join(outDir, 'one.zip');
    const zip2 = path.join(outDir, 'two.zip');
    const result = createZipFromDir(srcDir, zip1);
    createZipFromDir(srcDir, zip2);
    const one = fs.readFileSync(zip1);
    const two = fs.readFileSync(zip2);
    assert.equal(result.files, 2);
    assert.equal(one[0], 0x50);
    assert.equal(one[1], 0x4b);
    assert.deepEqual(one, two);
    assert.equal(one.includes(Buffer.from('nested/b.txt')), true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
