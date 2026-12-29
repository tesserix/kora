import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);

test('Xcode plist adapter round-trips native sign-in metadata', () => {
  const plist = createRequire(require.resolve('xcode'))('simple-plist');
  const value = { CFBundleURLTypes: [{ CFBundleURLSchemes: ['kora'] }] };
  assert.deepEqual(plist.parse(plist.stringify(value)), value);
});

test('Jest DOM adapter parses HTML with its installed parser', () => {
  const { JSDOM } = createRequire(require.resolve('jest-environment-jsdom'))('jsdom');
  const dom = new JSDOM('<button>Sign in</button>');
  assert.equal(dom.window.document.querySelector('button').textContent, 'Sign in');
  dom.window.close();
});

test('Kora iOS builds retain the Sign in with Apple capability', () => {
  const { expo } = require('../app.json');
  assert.deepEqual(expo.ios.entitlements?.['com.apple.developer.applesignin'], ['Default']);
});

test('production-backed preview builds include Apple login', () => {
  const { build } = require('../eas.json');
  assert.equal(build.preview.env.EXPO_PUBLIC_GOOGLE_PREVIEW, 'false');
  assert.notEqual(build.production.env.EXPO_PUBLIC_GOOGLE_PREVIEW, 'true');
});

// The iOS 27 SDK kills apps at launch unless they use the scene lifecycle.
test('iOS builds adopt the UIKit scene lifecycle', () => {
  const { expo } = require('../app.json');
  const [, options] = expo.plugins.find(plugin => plugin[0] === 'expo-build-properties');
  assert.equal(options.ios?.enableSceneSupport, true);
});
