import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('Kora development uses but never provisions or controls the shared platform gateway', () => {
  const stack = readFileSync(new URL('../sst.config.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(stack, /gatewayPilot|bedrock:InvokeModel|agentgateway-system/i);
  assert.deepEqual([...stack.matchAll(/arn:aws:iam::916521377677:[^"]+/g)].map(([arn]) => arn),
    ['arn:aws:iam::916521377677:role/roamie-development-gateway-reader']);
  assert.deepEqual([...new Set(stack.match(/https:\/\/agentgateway\.tesserix\.app/g))], ['https://agentgateway.tesserix.app']);
  const runtime = JSON.parse(readFileSync(new URL('../dev-runtime.json', import.meta.url)));
  assert.ok(runtime.services.every(({ service }) => !/gateway/i.test(service)));
});
