// Which lines of a file came from an added module, found by diffing rather than by markers in the code:
// the module's own edit (before -> after) says which lines it added, and a diff from `after` to the file as
// it is now carries that through later edits.
import { diffPatch } from 'node-diff3';

const lines = (s) => (s === '' ? [] : s.split('\n'));
/** Hunks between two line lists: [{ a, an, b, bn }] (offset and length on each side), in order. */
const hunks = (a, b) =>
  diffPatch(a, b)
    .map((h) => ({ a: h.buffer1.offset, an: h.buffer1.length, b: h.buffer2.offset, bn: h.buffer2.length }))
    .sort((x, y) => x.a - y.a || x.b - y.b);

/**
 * Per line of `now`: whether it belongs to the module that turned `before` (null: no such file) into `after`.
 * A line rewritten since belongs to it if the one it replaced did; a line inserted since, if it stands
 * between two of the module's lines. In a file the module created every line is the module's.
 */
export function ownedLines(before, after, now) {
  const cur = lines(now ?? '');
  if (before == null) return cur.map(() => true);
  const mine = lines(after ?? '').map(() => false);
  for (const h of hunks(lines(before), lines(after ?? ''))) mine.fill(true, h.b, h.b + h.bn);
  const out = [];
  let at = 0; // position in `after`
  for (const h of hunks(lines(after ?? ''), cur)) {
    while (at < h.a) out.push(mine[at++]);
    for (let k = 0; k < h.bn; k++)
      out.push(h.an ? mine[h.a + Math.min(h.an - 1, Math.floor((k * h.an) / h.bn))] : !!mine[h.a - 1] && !!mine[h.a]);
    at = h.a + h.an;
  }
  while (at < mine.length) out.push(mine[at++]);
  return out;
}

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The pattern replaceIn takes: exact text, or a regular expression; `word`: only whole identifiers. */
export function pattern(find, { regex = false, word = false } = {}) {
  if (typeof find !== 'string' || !find) throw new Error('find must be a non-empty string');
  const body = regex ? `(?:${find})` : escape(find);
  return new RegExp(word ? `(?<![\\w$])${body}(?![\\w$])` : body, 'gm');
}

/**
 * Replaces matches of `re` (see pattern) in `text` where every line a match touches passes `allow(line
 * index)`. `replace` is literal unless `regex` ($1 and $& then refer to the match).
 * -> { text, hits: [line numbers, 1-based], skipped: [line numbers of matches left alone] }
 */
export function replaceIn(text, re, replace, { allow = () => true, regex = false } = {}) {
  const starts = [0];
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) starts.push(i + 1);
  const lineOf = (pos) => {
    let lo = 0, hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      starts[mid] <= pos ? (lo = mid) : (hi = mid - 1);
    }
    return lo;
  };
  const hits = [], skipped = [];
  let out = '', done = 0;
  for (const m of text.matchAll(re)) {
    if (!m[0]) continue;
    const from = lineOf(m.index), to = lineOf(m.index + m[0].length - 1);
    let ok = true;
    for (let l = from; l <= to; l++) ok &&= allow(l);
    if (!ok) {
      skipped.push(from + 1);
      continue;
    }
    hits.push(from + 1);
    const expand = (_, k) => (k === '$' ? '$' : k === '&' ? m[0] : m[Number(k)] ?? '');
    out += text.slice(done, m.index) + (regex ? replace.replace(/\$(\$|&|\d{1,2})/g, expand) : replace);
    done = m.index + m[0].length;
  }
  return { text: out + text.slice(done), hits, skipped };
}
