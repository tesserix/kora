import assert from 'node:assert/strict';
import test from 'node:test';
import { submissionConfig, finishedIosBuild } from './testflight.mjs';

test('TestFlight requires main and the real numeric App Store Connect ID', () => {
  const config = { build: { production: { distribution: 'store', autoIncrement: true } } };
  assert.throws(() => submissionConfig(config, '', 'refs/heads/main'), /App Store Connect/);
  assert.throws(() => submissionConfig(config, '1234567890', 'refs/heads/feature'), /main/);
  assert.deepEqual(submissionConfig(config, '1234567890', 'refs/heads/main').submit.production.ios, { ascAppId: '1234567890' });
});

test('submission uses only the exact completed iOS build from this run', () => {
  const build = { id: '123e4567-e89b-42d3-a456-426614174000', platform: 'IOS', status: 'FINISHED' };
  assert.equal(finishedIosBuild([build]), build.id);
  for (const value of [[], [build, build], [{ ...build, status: 'ERRORED' }], [{ ...build, platform: 'ANDROID' }]]) {
    assert.throws(() => finishedIosBuild(value), /completed iOS build/);
  }
});

test('TestFlight uses Apple and Google with store signing and leaves release unchanged', () => {
  const production = { distribution: 'store', autoIncrement: true, env: { EXPO_PUBLIC_AUTH_ENABLED: 'true' } };
  const result = submissionConfig({ build: { production } }, '1234567890', 'refs/heads/main');
  assert.deepEqual(result.build.testflight, {
    extends: 'production', env: { EXPO_PUBLIC_GOOGLE_PREVIEW: 'false' },
  });
  assert.equal(result.build.production.env.EXPO_PUBLIC_GOOGLE_PREVIEW, undefined);
});

test('TestFlight uses the GitHub Xcode 27 runner and checks the signed IPA before submission', async () => {
  const { readFileSync } = await import('node:fs');
  const workflow = readFileSync(new URL('../../.github/workflows/testflight.yml', import.meta.url), 'utf8');
  assert.match(workflow, /github.ref == 'refs\/heads\/main' && \(github.repository == 'tesserix\/roamie' \|\| github.repository == 'tesserix\/kora'\)/);
  assert.match(workflow, /runs-on: xcode-27/);
  const [beforeBuild, afterBuild] = workflow.split('npx --yes eas-cli@28.5.0 build');
  assert.match(beforeBuild, /xcrun --sdk iphoneos --show-sdk-version/);
  assert.match(beforeBuild, /\$sdk == 27\.\*/);
  const verification = afterBuild.split('npx --yes eas-cli@28.5.0 submit')[0];
  assert.match(verification, /plutil -extract DTSDKName raw/);
  assert.match(verification, /\$archive_sdk == "iphoneos\$sdk"/);
  assert.match(workflow, /build --platform ios --profile testflight --local --non-interactive --output "\$ipa"/);
  assert.match(workflow, /submit --platform ios --profile production --path "\$ipa" --non-interactive --wait/);
  assert.doesNotMatch(workflow, /upload-artifact|--latest|--auto-submit|--submit-for-review/);
});

test('the release rejects an IPA without the scene lifecycle', async () => {
  const { readFileSync } = await import('node:fs');
  const workflow = readFileSync(new URL('../../.github/workflows/testflight.yml', import.meta.url), 'utf8');
  const check = workflow.indexOf('UIApplicationSceneManifest');
  assert.ok(check > -1 && check < workflow.indexOf('eas-cli@28.5.0 submit'));
});

test('the camera patch uses one pinned revision through verification and signing', async () => {
  const { readFileSync } = await import('node:fs');
  const workflow = readFileSync(new URL('../../.github/workflows/testflight.yml', import.meta.url), 'utf8');
  const verify = readFileSync(new URL('../../.github/workflows/mobile-verify.yml', import.meta.url), 'utf8');
  assert.ok(workflow.includes("inputs.camera_patch && 'db3f4836016292eb8dd4ef7aba0e2367268464b0' || github.sha"));
  assert.equal(workflow.split('needs.preflight.outputs.revision').length, 4);
  assert.ok(workflow.includes('test "$(git rev-parse HEAD)" = "$VERIFIED_REVISION"'));
  assert.ok(verify.includes('test "$(git rev-parse HEAD)" = "$EXPECTED_REVISION"'));
  assert.ok(verify.includes('inputs.revision || github.sha'));
});
