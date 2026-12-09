import assert from 'node:assert/strict';
import { test } from 'node:test';
import { describeLoginDevice } from './login-device.ts';

test('device hints distinguish browser versions and platforms without inventing a machine identity', () => {
  const desktop = describeLoginDevice('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/142.0.0.0 Safari/537.36 Edg/142.0.1.2');
  assert.equal(desktop.platform, 'Windows 10 / 11');
  assert.equal(desktop.browser, 'Edge 142.0.1.2');
  assert.equal(desktop.form, 'computer');
  const phone = describeLoginDevice('Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 Version/18.6 Mobile/15E148 Safari/604.1');
  assert.equal(phone.platform, 'iPhone · iOS 18.6');
  assert.equal(phone.browser, 'Safari 18.6');
  assert.equal(phone.form, 'phone');
  assert.deepEqual(describeLoginDevice(''), {platform:undefined,browser:undefined,form:'device',model:undefined});
  assert.equal(describeLoginDevice('Mozilla/5.0 (Linux; Android 15; K) Chrome/142.0.0.0 Mobile Safari/537.36').model, undefined);
});
