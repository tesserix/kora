import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deployment } from '../config.mjs';

test('only the development stage can be deployed', () => {
  for (const stage of ['', 'production', 'dev']) assert.throws(() => deployment(stage, {}));
  assert.equal(deployment('development', {}).account, '737498657979');
});

test('foundation does not need app secrets or an unconfirmed domain', () => {
  assert.equal(deployment('development', {}).phase, 'foundation');
});

test('application requires a delegated domain, immutable owned image and real recipient allowlist', () => {
  const env = {
    ROAMIE_DEPLOY_PHASE: 'application',
    ROAMIE_SHARED_RDS_ID: 'development-shared-postgres',
    ROAMIE_DEV_DOMAIN: 'dev-kora-api.tesserix.app',
    ROAMIE_DEV_ZONE_ID: 'Z123456',
    ROAMIE_API_IMAGE: `737498657979.dkr.ecr.ap-south-1.amazonaws.com/kora-development-api@sha256:${'a'.repeat(64)}`,
    DEV_RECIPIENTS: '["team@example.invalid"]',
    RESEND_FROM: 'Kora <test@example.invalid>',
  };
  assert.equal(deployment('development', env).domain, 'dev-kora-api.tesserix.app');
  for (const key of ['ROAMIE_SHARED_RDS_ID', 'ROAMIE_DEV_DOMAIN', 'ROAMIE_DEV_ZONE_ID', 'ROAMIE_API_IMAGE', 'DEV_RECIPIENTS']) {
    assert.throws(() => deployment('development', { ...env, [key]: '' }), key);
  }
  assert.throws(() => deployment('development', { ...env, ROAMIE_SHARED_RDS_ID: 'helivanta-development' }));
  for (const image of ['evil/image:latest', env.ROAMIE_API_IMAGE.replace('737498657979', '838547582458')]) {
    assert.throws(() => deployment('development', { ...env, ROAMIE_API_IMAGE: image }));
  }
  for (const domain of ['dev-roamie-api.tesserix.app', 'roamie-api.tesserix.app', 'dev.roamie-api.tesserix.app', 'dev.helivanta.app', 'dev-kora-api.tesserix.app/path']) {
    assert.throws(() => deployment('development', { ...env, ROAMIE_DEV_DOMAIN: domain }));
  }
  assert.throws(() => deployment('development', { ...env, DEV_RECIPIENTS: '[]' }));
});

test('database preparation requires an existing RDS and immutable image, without starting the app', () => {
  const env = {
    ROAMIE_DEPLOY_PHASE: 'database',
    ROAMIE_SHARED_RDS_ID: 'development-shared-postgres',
    ROAMIE_API_IMAGE: `737498657979.dkr.ecr.ap-south-1.amazonaws.com/kora-development-api@sha256:${'b'.repeat(64)}`,
  };
  assert.equal(deployment('development', env).phase, 'database');
  assert.equal(deployment('development', env).platformPrefix, '/platform/development-next');
  assert.throws(() => deployment('development', { ...env, ROAMIE_SHARED_RDS_ID: '' }));
});

test('retained source databases cannot receive the parallel deployment', () => {
  for (const identifier of ['mark8ly-development-dbinstance-ddaaokfm', 'development-dbinstance']) {
    assert.throws(() => deployment('development', { ROAMIE_DEPLOY_PHASE: 'database', ROAMIE_SHARED_RDS_ID: identifier }), /ROAMIE_SHARED_RDS_ID/);
  }
});
