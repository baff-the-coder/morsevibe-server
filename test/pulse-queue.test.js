'use strict';
const assert = require('assert');
const { PulseQueue } = require('../devices');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

(async () => {
  const events = [];
  const queue = new PulseQueue((type) => events.push(type));
  queue.add(1, [0, 25, 30, 40, 0]);
  queue.add(2, [0, 20]);
  assert.strictEqual(queue.length, 2);
  assert.strictEqual(queue.playing(), true);
  await sleep(160);
  assert.deepStrictEqual(events, ['PRESS', 'RELEASE', 'PRESS', 'RELEASE', 'PRESS', 'RELEASE']);
  assert.strictEqual(queue.length, 0);
  assert.strictEqual(queue.playing(), false);

  queue.add(3, [0, 200]);
  await sleep(25);
  assert.strictEqual(events[events.length - 1], 'PRESS');
  queue.clear();
  await sleep(220);
  assert.deepStrictEqual(events.slice(-1), ['PRESS']);
  assert.strictEqual(queue.length, 0);
  console.log('Cola PRESS/RELEASE: todas las pruebas pasaron');
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
