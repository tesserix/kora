import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

test('Android internal testing builds on GitHub and submits only this signed bundle', () => {
  const workflow = readFileSync(new URL('../../.github/workflows/android-internal.yml', import.meta.url), 'utf8');
  const config = JSON.parse(readFileSync(new URL('../../apps/mobile/eas.json', import.meta.url)));
  assert.equal(config.submit.production.android.track, 'internal');
  assert.equal(config.build.production.android.buildType, 'app-bundle');
  assert.match(workflow, /github.ref == 'refs\/heads\/main' && \(github.repository == 'tesserix\/roamie' \|\| github.repository == 'tesserix\/kora'\)/);
  assert.match(workflow, /needs: verify/);
  assert.match(workflow, /runs-on: ubuntu-24.04/);
  assert.match(workflow, /build --platform android --profile production --local --non-interactive --output "\$aab"/);
  assert.match(workflow, /submit --platform android --profile production --path "\$aab" --non-interactive --wait/);
  assert.doesNotMatch(workflow, /--latest|--auto-submit|upload-artifact/);
});

test('the two store test tracks can ship concurrently with separate release locks', () => {
  const lock = file => readFileSync(new URL('../../.github/workflows/' + file, import.meta.url), 'utf8').match(/group: (.+)/)[1];
  assert.notEqual(lock('android-internal.yml'), lock('testflight.yml'));
});
