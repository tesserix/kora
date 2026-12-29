import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('Kora development does not provision or control the shared platform gateway', () => {
  const stack = readFileSync(new URL('../sst.config.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(stack, /agentgateway|gatewayPilot|bedrock:InvokeModel/i);
  const runtime = JSON.parse(readFileSync(new URL('../dev-runtime.json', import.meta.url)));
  assert.ok(runtime.services.every(({ service }) => !/gateway/i.test(service)));
});
