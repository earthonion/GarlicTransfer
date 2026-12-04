const test = require('node:test');
const assert = require('node:assert/strict');
const { authorizeDevice } = require('../electron/device_auth.cjs');

function response(status, body) {
  return { status, ok: status >= 200 && status < 300, text: async () => JSON.stringify(body) };
}

test('device authorization polls and returns per-installation credentials', async () => {
  const requests = [];
  const pending = [];
  let polls = 0;
  const result = await authorizeDevice({
    serverUrl: 'https://garlicsaves.test/',
    name: 'Test workstation',
    fetchImpl: async (url, options) => {
      requests.push({ url, options });
      if (url.endsWith('/device/code')) return response(201, {
        device_code: 'private-device-code', user_code: 'ABCD-2345',
        verification_uri: 'https://garlicsaves.test/device?code=ABCD-2345', interval: 3,
      });
      polls += 1;
      if (polls === 1) return response(202, { status: 'authorization_pending' });
      return response(200, {
        status: 'authorized', worker_key: 'per-installation-key',
        installation_id: 'installation-id', username: 'test-user',
      });
    },
    sleep: async () => {},
    onPending: async detail => pending.push(detail),
  });
  assert.deepEqual(result, {
    workerKey: 'per-installation-key', installationId: 'installation-id', authorizedUser: 'test-user',
  });
  assert.equal(pending[0].userCode, 'ABCD-2345');
  assert.equal(requests.length, 3);
  assert.equal(JSON.parse(requests[0].options.body).name, 'Test workstation');
  assert.equal(JSON.parse(requests[1].options.body).device_code, 'private-device-code');
});

test('device authorization rejects unsafe browser URLs and server errors', async () => {
  let opened = false;
  await assert.rejects(authorizeDevice({
    serverUrl: 'https://garlicsaves.test',
    fetchImpl: async () => response(201, {
      device_code: 'private-device-code', user_code: 'ABCD-2345',
      verification_uri: 'file:///tmp/unsafe', interval: 3,
    }),
    openExternal: async () => { opened = true; },
  }), /unsafe authorization URL/);
  assert.equal(opened, false);
  await assert.rejects(authorizeDevice({
    serverUrl: 'https://garlicsaves.test',
    fetchImpl: async () => response(403, { error: 'denied' }),
  }), /denied/);
});

test('a default-browser launch failure keeps the same code polling until manual approval', async () => {
  const events = [];
  let polls = 0;
  const browserError = new Error('Failed to open: \ufffd\u04b2\ufffd\u04a6\ufffd\u00f3\ufffd\ufffd (0x800401F5)');
  const result = await authorizeDevice({
    serverUrl: 'https://garlicsaves.test',
    fetchImpl: async url => {
      if (url.endsWith('/device/code')) return response(201, {
        device_code: 'private-code', user_code: 'TEST-1234',
        verification_uri: 'https://garlicsaves.test/device?code=TEST-1234', expires_in: 600,
      });
      polls++;
      return polls === 1 ? response(202, { status: 'authorization_pending' }) : response(200, {
        status: 'authorized', worker_key: 'installation-key', installation_id: 'installation-id', username: 'test-user',
      });
    },
    sleep: async () => {},
    onPending: async detail => events.push({ type: 'pending', detail }),
    openExternal: async uri => {
      assert.equal(uri, 'https://garlicsaves.test/device?code=TEST-1234');
      throw browserError;
    },
    onBrowserOpenFailed: async (detail, error) => {
      assert.equal(error, browserError);
      events.push({ type: 'browser-open-failed', detail });
    },
  });
  assert.equal(polls, 2);
  assert.equal(result.workerKey, 'installation-key');
  assert.deepEqual(events.map(event => event.type), ['pending', 'browser-open-failed']);
  assert.deepEqual(events[1].detail, events[0].detail);
  assert.equal(events[1].detail.userCode, 'TEST-1234');
});

test('opening the browser normally still polls without a fallback warning', async () => {
  const opened = [];
  await authorizeDevice({
    serverUrl: 'https://garlicsaves.test',
    fetchImpl: async url => url.endsWith('/device/code') ? response(201, {
      device_code: 'private-code', user_code: 'TEST', verification_uri: 'https://garlicsaves.test/device',
    }) : response(200, { status: 'authorized', worker_key: 'key', installation_id: 'id' }),
    sleep: async () => {},
    openExternal: async uri => opened.push(uri),
    onBrowserOpenFailed: () => assert.fail('The browser opened successfully'),
  });
  assert.deepEqual(opened, ['https://garlicsaves.test/device']);
});
