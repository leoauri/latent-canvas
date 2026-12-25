// The signaling client's reconnecting, with fake sockets.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { connectSignaling } from '../live/net/signaling.js';

for (const events of [['error'], ['error', 'close'], ['close']]) {
  test(`reconnects once after a failed attempt that fires ${events.join(' and ')}`, (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
    const sockets = [];
    const RealWebSocket = globalThis.WebSocket;
    t.after(() => (globalThis.WebSocket = RealWebSocket));
    globalThis.WebSocket = class {
      static OPEN = 1;
      readyState = 0;
      sent = [];
      constructor() { sockets.push(this); }
      send(m) { this.sent.push(JSON.parse(m)); }
      close() {}
      fire(name) { this[`on${name}`]?.({}); }
    };
    let opened = 0;
    const sig = connectSignaling('ws://x', 'topic', { onOpen: () => opened++, onMessage() {} });
    for (let i = 0; i < 3; i++) {
      assert.equal(sockets.length, i + 1);
      for (const e of events) sockets[i].fire(e);
      t.mock.timers.tick(30000);
    }
    assert.equal(sockets.length, 4);
    sockets[3].readyState = 1;
    sockets[3].fire('open');
    assert.equal(opened, 1);
    assert.deepEqual(sockets[3].sent, [{ type: 'subscribe', topics: ['topic'] }]);
    sig.close();
    sockets[3].fire('close');
    t.mock.timers.tick(60000);
    assert.equal(sockets.length, 4);
  });
}
