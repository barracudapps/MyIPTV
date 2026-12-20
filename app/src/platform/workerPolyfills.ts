/**
 * Compléments pour le Worker sur Chromium 56 (TV Samsung 2018) : le paquet « legacy » de
 * l'interface a ses polyfills, pas le Worker. Seul le strict nécessaire, sans core-js (ses
 * remplacements de RegExp ralentissent toutes les expressions régulières sur TV).
 */
/* eslint-disable no-extend-native */
type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const P = Promise.prototype as Any;
if (!P.finally)
  P.finally = function (this: Promise<unknown>, f: () => void) {
    return this.then(
      (v) => Promise.resolve(f()).then(() => v),
      (e) => Promise.resolve(f()).then(() => Promise.reject(e)),
    );
  };
const O = Object as Any;
if (!O.fromEntries)
  O.fromEntries = (it: Iterable<[PropertyKey, unknown]>) => {
    const o: Any = {};
    for (const [k, v] of it) o[k] = v;
    return o;
  };
const A = Array.prototype as Any;
if (!A.flat)
  A.flat = function (this: unknown[], depth = 1): unknown[] {
    const out: unknown[] = [];
    for (const x of this) if (Array.isArray(x) && depth > 0) for (const y of (x as Any).flat(depth - 1)) out.push(y);
    else out.push(x);
    return out;
  };
if (!A.flatMap)
  A.flatMap = function (this: unknown[], f: (x: unknown, i: number, a: unknown[]) => unknown) {
    return (this.map(f) as Any).flat(1);
  };
const S = String.prototype as Any;
const pad = (s: string, n: number, f: string, start: boolean) => {
  if (s.length >= n || !f) return s;
  let p = "";
  while (p.length < n - s.length) p += f;
  p = p.slice(0, n - s.length);
  return start ? p + s : s + p;
};
if (!S.padStart)
  S.padStart = function (this: string, n: number, f = " ") {
    return pad(String(this), n, String(f), true);
  };
if (!S.padEnd)
  S.padEnd = function (this: string, n: number, f = " ") {
    return pad(String(this), n, String(f), false);
  };
if (!S.trimStart) S.trimStart = S.trimLeft;
if (!S.trimEnd) S.trimEnd = S.trimRight;
export {};
