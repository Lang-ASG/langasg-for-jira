import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { parse, stringify } from 'yaml';

const { validateManifest }: { validateManifest(file: string): Promise<void> } =
  require('../scripts/validate.cjs');

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'langasg-manifest-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const dir of ['src', 'assets', 'skills']) {
    cpSync(dir, join(root, dir), { recursive: true });
  }
  // npm test runs before the first Vite build on a clean checkout.
  mkdirSync(join(root, 'ui/dist'), { recursive: true });
  writeFileSync(join(root, 'ui/dist/index.html'), '<!doctype html>');
  const file = join(root, 'manifest.yml');
  const manifest = parse(readFileSync('manifest.yml', 'utf8'));
  const check = () => {
    writeFileSync(file, stringify(manifest));
    return validateManifest(file);
  };
  return { manifest, check };
}

test('offline Forge checks accept LangASG and exact Rovo discovery limits', async t => {
  const { manifest, check } = fixture(t);
  await check();
  manifest.app.rovo = {
    tag: 'abcdefgh', description: 'a'.repeat(100), keywords: ['b'.repeat(30), 'c'.repeat(20)],
  };
  await check();
});

test('Rovo discovery rejects missing, malformed and oversized metadata', async t => {
  const { manifest, check } = fixture(t);
  const rovo = manifest.app.rovo;
  delete manifest.app.rovo;
  await assert.rejects(check, /app\.rovo is required/);
  for (const invalid of [
    null, {}, { ...rovo, tag: 'abcdefghi' }, { ...rovo, tag: ' ' },
    { ...rovo, description: 'a'.repeat(101) }, { ...rovo, keywrods: ['extra'] },
    { ...rovo, keywords: [] }, { ...rovo, keywords: ['jira', 7] },
    { ...rovo, keywords: ['a'.repeat(25), 'b'.repeat(26)] },
  ]) {
    manifest.app.rovo = invalid;
    await assert.rejects(check, /rovo/);
  }
});

test('offline Rovo compatibility preserves Forge schema and handler checks', async t => {
  const { manifest, check } = fixture(t);
  manifest.app.unrecognized = true;
  await assert.rejects(check, /additional property 'unrecognized'/);
  delete manifest.app.unrecognized;
  manifest.modules.function[0].handler = 'missingFile.handler';
  await assert.rejects(check, /missingFile/);
});
