// Peer links: how this page reaches an always-on peer (scripts/peers.mjs) to have sessions kept online.
//
//   alwayson=<public key>&token=<who you are>&signal=<url-encoded ws(s):// URL>
//
// Requests travel over the signaling server, on a topic named after the peer's public key. Each is
// encrypted to that key (ECDH with a fresh key pair, HKDF, AES-GCM), so neither the server nor others
// who hold a link to the same peer can read the join links in it, and only the peer can answer. The
// token says whose request it is; the peer's owner hands them out and can revoke each one.
//
//   request   { v: 1, id, eph, box }   box: { token, at, op, args }
//   response  { v: 1, re: id, box }    box: { ok: true, result } or { ok: false, code, message }
//
// No page APIs: the peer runs this file in Node.
import { validSignalURL } from './link.js';

const enc = new TextEncoder();
const dec = new TextDecoder();
const EC = { name: 'ECDH', namedCurve: 'P-256' };

export const b64url = (buf) => {
  const bytes = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
export const unb64url = (s) => Uint8Array.from(atob(String(s).replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

/** @typedef {{ key: string, token: string, signal: string }} PeerLink */

/** A peer link (with or without a leading "#"): its parts, or null. */
export function parsePeerLink(text) {
  let s = String(text ?? '').trim();
  const hash = s.indexOf('#');
  if (hash >= 0) s = s.slice(hash + 1);
  const p = new URLSearchParams(s);
  const key = p.get('alwayson');
  const token = p.get('token');
  const signal = p.get('signal');
  if (!/^[A-Za-z0-9_-]{87}$/.test(key || '') || !/^[A-Za-z0-9_-]{16,}$/.test(token || '') || !validSignalURL(signal)) return null;
  return { key, token, signal };
}

export const makePeerLink = ({ key, token, signal }) => `alwayson=${key}&token=${token}&signal=${encodeURIComponent(signal)}`;

/** The topic an always-on peer listens on. */
export const peerTopic = async (key) => 'redaw-peer-' + hex(await crypto.subtle.digest('SHA-256', enc.encode(`redaw/always-on/${key}`)));

/** The key for one direction of one request, from our private key and the other side's public one. */
async function boxKey(privateKey, theirKey, id, direction) {
  const pub = await crypto.subtle.importKey('raw', unb64url(theirKey), EC, false, []);
  const secret = await crypto.subtle.deriveBits({ name: 'ECDH', public: pub }, privateKey, 256);
  const base = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: enc.encode('redaw/always-on'), info: enc.encode(`${direction}/${id}`) },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}
async function seal(key, obj) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  return `${b64url(iv)}.${b64url(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify(obj))))}`;
}
async function unseal(key, box) {
  const [iv, ct] = String(box).split('.');
  return JSON.parse(dec.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64url(iv) }, key, unb64url(ct))));
}

/** A request to the peer behind `link`: { message, id, open(response) → its content }. */
export async function sealRequest(link, op, args = {}) {
  const id = b64url(crypto.getRandomValues(new Uint8Array(12)));
  const pair = await crypto.subtle.generateKey(EC, false, ['deriveBits']);
  const eph = b64url(await crypto.subtle.exportKey('raw', pair.publicKey));
  const box = await seal(await boxKey(pair.privateKey, link.key, id, 'request'), { token: link.token, at: Date.now(), op, args });
  return {
    id,
    message: { v: 1, id, eph, box },
    open: async (response) => unseal(await boxKey(pair.privateKey, link.key, id, 'response'), response.box),
  };
}

/** The peer's side: { request, reply(content) → message }. Throws when it isn't addressed to us. */
export async function openRequest(privateKey, message) {
  const { id, eph, box } = message;
  if (typeof id !== 'string' || id.length > 64) throw new Error('bad request id');
  const request = await unseal(await boxKey(privateKey, eph, id, 'request'), box);
  return { request, reply: async (content) => ({ v: 1, re: id, box: await seal(await boxKey(privateKey, eph, id, 'response'), content) }) };
}

/** A new key pair for a peer: { publicKey: string, jwk } (jwk is the private key, to store). */
export async function newPeerKeys() {
  const pair = await crypto.subtle.generateKey(EC, true, ['deriveBits']);
  return { publicKey: b64url(await crypto.subtle.exportKey('raw', pair.publicKey)), jwk: await crypto.subtle.exportKey('jwk', pair.privateKey) };
}
export const importPeerKey = (jwk) => crypto.subtle.importKey('jwk', jwk, EC, false, ['deriveBits']);
