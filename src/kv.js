// idb-keyval as vfs.js uses it; on a page that shows an exported session (viewed.js), in memory.
import * as idb from 'idb-keyval';
import { viewURL } from './viewed.js';

const memory = {
  createStore: () => new Map(),
  get: async (k, store) => store.get(k),
  set: async (k, v, store) => void store.set(k, v),
  del: async (k, store) => void store.delete(k),
  entries: async (store) => [...store],
  clear: async (store) => store.clear(),
};
export const { createStore, get, set, del, entries, clear } = viewURL ? memory : idb;
