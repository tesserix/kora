import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { verifyAppleAccess } from './apple-access.mjs';

const app = { id: '123456', attributes: { bundleId: 'app.tesserix.kora' } };

test('accepts only the configured Apple ID and Kora bundle together', async () => {
  await verifyAppleAccess(app.id, async () => app);
  await assert.rejects(verifyAppleAccess('123457', async () => app), /does not match/);
  await assert.rejects(verifyAppleAccess(app.id, async () => ({
    ...app, attributes: { bundleId: 'com.example.other' },
  })), /does not match/);
  await assert.rejects(verifyAppleAccess('', async () => app), /numeric/);
});

test('distinguishes an invisible record from connection errors without printing credentials', async () => {
  await assert.rejects(verifyAppleAccess(app.id, async () => null), /Removed Apps/);
  await assert.rejects(verifyAppleAccess(app.id, async () => {
    throw new Error('sensitive provider response');
  }), error => /connection/.test(error.message) && !error.message.includes('sensitive'));
});

test('read-only Apple check runs on protected main before the build', () => {
  const workflow = readFileSync(new URL('../../.github/workflows/testflight.yml', import.meta.url), 'utf8');
  const preflight = workflow.split('\n  verify:')[0];
  assert.match(preflight, /if: github.ref == 'refs\/heads\/main' && \(github.repository == 'tesserix\/roamie' \|\| github.repository == 'tesserix\/kora'\)/);
  assert.match(preflight, /environment: testflight/);
  assert.match(preflight, /eas-cli@28\.5\.0 .*apple-access.mjs/);
  assert.match(workflow, /verify:\s+needs: preflight/);
});
