import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

interface Level1FolderPayload {
  purpose: 'workspace' | 'knowledge';
  folderName: string;
  subfolders: Array<{ name: string; path: string }>;
  files: Array<{ name: string; path: string; size: number; lazy?: boolean }>;
}

function assertLevel1Only(payload: Level1FolderPayload): void {
  for (const sub of payload.subfolders) {
    assert.ok(!sub.path.includes('/'), `Subfolder must be Level 1 only, got: ${sub.path}`);
    assert.equal(sub.path, sub.name, `Subfolder path must equal name at Level 1: ${sub.path}`);
  }
  for (const file of payload.files) {
    assert.ok(!file.path.includes('/'), `Nested path leaked into Level-1 files: ${file.path}`);
    assert.equal(file.path, file.name, `File path must be direct child at Level 1: ${file.path}`);
  }
}

test('Level-1 folder bridge contract rejects nested paths and keeps direct files + Level-1 subfolders', () => {
  const validPayload: Level1FolderPayload = {
    purpose: 'workspace',
    folderName: 'ProjectDocs',
    subfolders: [
      { name: 'specs', path: 'specs' },
      { name: 'notes', path: 'notes' },
    ],
    files: [
      { name: 'README.md', path: 'README.md', size: 1024, lazy: true },
      { name: 'plan.txt', path: 'plan.txt', size: 512, lazy: true },
    ],
  };

  assert.doesNotThrow(() => assertLevel1Only(validPayload));

  const leakedPayload: Level1FolderPayload = {
    ...validPayload,
    files: [...validPayload.files, { name: 'secret.md', path: 'specs/secret.md', size: 256 }],
  };

  assert.throws(() => assertLevel1Only(leakedPayload), /Nested path leaked into Level-1 files/);
});

test('capacitor.config.ts aligns webDir with Vite dist output', () => {
  const capConfigPath = path.resolve(process.cwd(), 'capacitor.config.ts');
  assert.ok(fs.existsSync(capConfigPath), 'capacitor.config.ts must exist');
  const raw = fs.readFileSync(capConfigPath, 'utf8');
  assert.match(raw, /webDir:\s*['"]dist['"]/);
  assert.match(raw, /appId:\s*['"]ai\.kitta\.mobile['"]/);
});

test('Vite build output dist/index.html is present when built', () => {
  const indexHtml = path.resolve(process.cwd(), 'dist', 'index.html');
  assert.ok(fs.existsSync(indexHtml), 'dist/index.html should exist after npm run build');
  const html = fs.readFileSync(indexHtml, 'utf8');
  assert.ok(html.includes('<div'), 'dist/index.html should contain mount markup');
});