// The base64 helpers in live/net/peerLink.js and live/net/roomCrypto.js must not crash on large
// payloads: a keeper's `list` reply is sealed with AES-GCM and base64url-encoded, and the old
// single-spread form (`String.fromCharCode(...bytes)`) threw RangeError above ~125 KB, silently
// dropping owner list replies.   npm test -- --fast
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { b64url, unb64url, newPeerKeys, sealRequest, openRequest, parsePeerLink } from '../live/net/peerLink.js';
import { roomCrypto } from '../live/net/roomCrypto.js';

const roundTrip = (buf) => {
  const bytes = new Uint8Array(buf);
  const back = unb64url(b64url(buf));
  return back.length === bytes.length && back.every((b, i) => b === bytes[i]);
};

test('b64url handles payloads far past the spread-argument limit (~125 KB)', () => {
  for (const size of [60_000, 123_094, 125_000, 130_000, 200_000, 500_000, 1_000_000]) {
    const buf = new Uint8Array(size);
    for (let i = 0; i < size; i++) buf[i] = i & 0xff;
    const s = b64url(buf);
    assert.ok(typeof s === 'string' && s.length > 0, `${size} bytes produced a string`);
    assert.ok(roundTrip(buf), `${size} bytes round-trip exactly`);
  }
});

test('a sealed request and its reply survive large contents through seal/open', async () => {
  const { publicKey, jwk } = await newPeerKeys();
  const privateKey = await crypto.subtle.importKey('jwk', jwk, { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
  const link = parsePeerLink(`alwayson=${publicKey}&token=token0123456789abcdef&signal=ws://127.0.0.1:1/__live/signal`);
  // A large reply shaped like a keeper `list` result: enough entries that the sealed encoding
  // clears the ~125 KB spread-argument crash threshold, while staying under the transport limit.
  const now = Date.now();
  const big = {
    sessions: Array.from({ length: 1000 }, (_, i) => ({
      doc: `automerge:big${i}`,
      name: `Kept ${i}`,
      state: 'asleep',
      synced: false,
      fetching: 0,
      peers: 0,
      lastPeer: now - i,
      lastChange: 0,
      added: now,
      size: i * 1234567,
      by: [],
    })),
    free: 1099511627776,
    minFree: 1073741824,
    sleepAfter: 86400000,
    owner: true,
  };
  const req = await sealRequest(link, 'list');
  assert.ok(req.message.box.length > 0);
  const { request, reply } = await openRequest(privateKey, req.message);
  assert.equal(request.op, 'list');
  const res = await reply({ ok: true, result: big });
  assert.ok(res.box.length > 125_000, `sealed reply (${res.box.length} bytes) exceeds the old crash threshold`);
  assert.ok(res.box.length < 256 * 1024, 'sealed reply stays under the signaling server maxPayload');
  const opened = await req.open(res);
  assert.equal(opened.result.sessions.length, 1000);
  assert.equal(opened.result.sessions[999].name, 'Kept 999');
  assert.equal(opened.result.owner, true);
});

test('roomCrypto seals and opens payloads past the spread-argument limit', async () => {
  // roomCrypto uses the same chunked b64 helper for its room traffic; a large announce-like
  // object must round-trip without hitting the spread limit.
  const { seal, open } = await roomCrypto('roomsecret0123456789');
  const big = { kind: 'announce', body: { sessions: Array.from({ length: 3000 }, (_, i) => ({ doc: `automerge:room${i}`, name: `S ${i}`, n: i })) } };
  const sealed = await seal(big);
  assert.ok(sealed.length > 125_000, `sealed room payload (${sealed.length} bytes) exceeds the old crash threshold`);
  const opened = await open(sealed);
  assert.equal(opened.body.sessions.length, 3000);
  assert.equal(opened.body.sessions[1500].name, 'S 1500');
});
