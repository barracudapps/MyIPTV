/**
 * Plugin PostCSS de la version web/TV (vite.config.ts) : replis pour les navigateurs anciens des
 * téléviseurs, sans toucher au rendu des navigateurs récents.
 *
 * - Tizen 4 (Chromium 56) : ni grille CSS, ni `gap` en flex, ni min()/max()/clamp(), ni `inset`,
 *   `place-*`, propriétés logiques, color-mix(), :focus-within. Une règle qui contient un seul
 *   sélecteur inconnu est ignorée en entier par le navigateur.
 * - Tizen 5 / webOS 5 (Chromium 63 à 68) : grille sans `gap` (seulement `grid-gap`), pas de `gap` en flex.
 *
 * Les replis sont limités par les classes que pose lib/compat.ts sur <html> (`no-grid`,
 * `no-flexgap`, `fw`) ou par `@supports`, et placés juste après la règle d'origine.
 * Ce module n'est importé que par la configuration de build : il n'est pas dans l'application.
 */
import type { AtRule, ChildNode, Container, Declaration, Helpers, Plugin, Root, Rule } from "postcss";

/** Écran de référence des TV (applications en 1920 × 1080). */
const VW = 1920;
const VH = 1080;
const EM = 16;

/** Couleurs du thème exposées en composantes `--x-rgb` par lib/compat.ts. */
const RGB_VARS = new Set(["bg", "surface", "surface-2", "border", "text", "text-dim", "accent", "live", "danger"]);

// ---------------------------------------------------------------------------------------------
// Outils de lecture des valeurs

/** Découpe aux virgules (ou espaces) de premier niveau, hors parenthèses. */
export function splitTop(value: string, sep: "," | " "): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = "";
  for (const c of value) {
    if (c === "(") depth++;
    if (c === ")") depth--;
    if (depth === 0 && (sep === "," ? c === "," : /\s/.test(c))) {
      if (cur.trim()) out.push(cur.trim());
      cur = "";
    } else cur += c;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/** Remplace chaque appel `name(...)` (parenthèses équilibrées) par `fn(args)` ; `null` annule tout. */
function replaceCalls(value: string, names: string[], fn: (name: string, args: string) => string | null): string | null {
  const re = new RegExp(`\\b(${names.join("|")})\\(`, "g");
  let out = "";
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(value))) {
    let depth = 1;
    let i = m.index + m[0].length;
    for (; i < value.length && depth; i++) {
      if (value[i] === "(") depth++;
      else if (value[i] === ")") depth--;
    }
    const inner = value.slice(m.index + m[0].length, i - 1);
    const rep = fn(m[1], inner);
    if (rep == null) return null;
    out += value.slice(last, m.index) + rep;
    last = i;
    re.lastIndex = i;
  }
  return out + value.slice(last);
}

/** Longueur en pixels sur une TV 1920 × 1080, ou `null` (%, calc, var…). */
function px(v: string): number | null {
  const m = /^(-?[\d.]+)(px|vw|vh|em|rem)?$/.exec(v.trim());
  if (!m) return null;
  const n = parseFloat(m[1]);
  switch (m[2]) {
    case "vw":
      return (n * VW) / 100;
    case "vh":
      return (n * VH) / 100;
    case "em":
    case "rem":
      return n * EM;
    default:
      return m[2] === "px" || n === 0 ? n : null;
  }
}

const round = (n: number) => `${Math.round(n * 10) / 10}px`;

/** min()/max()/clamp() évalués pour une TV ; le texte d'origine d'une borne est gardé (em). */
export function evalMath(value: string): string | null {
  if (!/\b(min|max|clamp)\(/.test(value)) return value;
  return replaceCalls(value, ["min", "max", "clamp"], (name, inner) => {
    const args = splitTop(inner, ",").map((a) => evalMath(a));
    if (args.some((a) => a == null)) return null;
    const vals = (args as string[]).map((a) => ({ text: a, n: px(a) }));
    if (name === "clamp") {
      if (vals.length !== 3) return null;
      const [lo, mid, hi] = vals;
      if (mid.n == null) return lo.text;
      if (lo.n != null && mid.n < lo.n) return lo.text;
      if (hi.n != null && mid.n > hi.n) return hi.text;
      return round(mid.n);
    }
    const known = vals.filter((v) => v.n != null);
    if (!known.length) return vals[0].text;
    const pick = known.reduce((a, b) => ((name === "min" ? b.n! < a.n! : b.n! > a.n!) ? b : a));
    return /em$/.test(pick.text) ? pick.text : round(pick.n!);
  });
}

function hexRgb(hex: string): string | null {
  let h = hex.replace("#", "");
  if (h.length === 3) h = [...h].map((c) => c + c).join("");
  if (!/^[0-9a-f]{6}$/i.test(h)) return null;
  const n = parseInt(h, 16);
  return `${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}`;
}

/**
 * color-mix(in srgb, A p%, B) -> rgba(A, p) : exact avec `transparent`, approché sinon
 * (la couleur A en transparence par-dessus le fond, souvent B lui-même).
 */
export function replaceColorMix(value: string): string | null {
  return replaceCalls(value, ["color-mix"], (_, inner) => {
    const [space, a, b] = splitTop(inner, ",");
    if (!/srgb/.test(space ?? "") || !a) return null;
    const [ca, pa] = splitTop(a, " ");
    const pb = b ? splitTop(b, " ")[1] : undefined;
    let p = pa ? parseFloat(pa) / 100 : pb ? 1 - parseFloat(pb) / 100 : 0.5;
    p = Math.round(p * 1000) / 1000;
    const v = /^var\(--([\w-]+)\)$/.exec(ca);
    if (v && RGB_VARS.has(v[1])) return `rgba(var(--${v[1]}-rgb), ${p})`;
    const rgb = ca.startsWith("#") ? hexRgb(ca) : null;
    return rgb ? `rgba(${rgb}, ${p})` : null;
  });
}

// ---------------------------------------------------------------------------------------------
// Sélecteurs

const UNSUPPORTED = /:(has|is|where|focus-visible)\(|:focus-visible|::?placeholder-shown/;

/** Sélecteurs compris par Chromium 56 : :focus-within devient la classe `.fw` (lib/compat.ts). */
function legacySelectors(rule: Rule): string[] {
  return rule.selectors.filter((s) => !UNSUPPORTED.test(s)).map((s) => s.replace(/:focus-within/g, ".fw"));
}

function scoped(sels: string[], cls: string, suffix = ""): string[] {
  return sels.map((s) => {
    const t = s.trim();
    // `html[...]`, `:root` : la classe s'accroche à html.
    if (/^html\b/.test(t)) return t.replace(/^html/, `html.${cls}`) + suffix;
    if (/^:root\b/.test(t)) return t.replace(/^:root/, `html.${cls}`) + suffix;
    return `html.${cls} ${t}${suffix}`;
  });
}

/** Classes et attributs du dernier élément composé (`.vod-grid` pour `[data-showcase] .vod-grid`). */
function lastTokens(sel: string): string[] {
  const parts = sel.trim().split(/\s*[\s>+~]\s*/);
  return parts[parts.length - 1].match(/[.#][\w-]+|\[[^\]]+\]|^[a-z][\w-]*/g) ?? [];
}

/** Une règle connue (`.vod-grid`) s'applique-t-elle à ce sélecteur (`.vod-grid.compact`) ? */
function lookup<T>(known: Map<string, T>, sels: string[]): T | undefined {
  for (const s of sels) {
    const toks = lastTokens(s);
    for (const [key, v] of known) {
      const kt = key.split(" ");
      if (kt.length && kt.every((k) => toks.includes(k))) return v;
    }
  }
  return undefined;
}

// ---------------------------------------------------------------------------------------------
// Déclarations

const LOGICAL: Record<string, [string, string]> = {
  "padding-block": ["padding-top", "padding-bottom"],
  "padding-inline": ["padding-left", "padding-right"],
  "margin-block": ["margin-top", "margin-bottom"],
  "margin-inline": ["margin-left", "margin-right"],
};

/** Réécritures équivalentes, sans risque pour les navigateurs récents. */
function rewriteDecl(d: Declaration) {
  const imp = d.important;
  if (d.prop === "inset") {
    const v = splitTop(d.value, " ");
    const [t, r = t, b = t, l = r] = v;
    for (const [prop, value] of [["top", t], ["right", r], ["bottom", b], ["left", l]]) d.cloneBefore({ prop, value, important: imp });
    d.remove();
    return;
  }
  if (LOGICAL[d.prop]) {
    const [s, e = s] = splitTop(d.value, " ");
    d.cloneBefore({ prop: LOGICAL[d.prop][0], value: s, important: imp });
    d.cloneBefore({ prop: LOGICAL[d.prop][1], value: e, important: imp });
    d.remove();
    return;
  }
  const place = /^place-(items|content|self)$/.exec(d.prop);
  if (place) {
    const [a, j = a] = splitTop(d.value, " ");
    d.cloneBefore({ prop: `align-${place[1]}`, value: a, important: imp });
    d.cloneBefore({ prop: `justify-${place[1]}`, value: j, important: imp });
    d.remove();
    return;
  }
  // min()/max()/clamp() sans var() : la valeur évaluée précède l'originale (ignorée si inconnue).
  if (/\b(min|max|clamp)\(/.test(d.value) && !/var\(/.test(d.value)) {
    const v = evalMath(d.value);
    if (v && v !== d.value) d.cloneBefore({ value: v });
  }
}

function declMap(rule: Rule): Map<string, string> {
  const m = new Map<string, string>();
  rule.each((n) => {
    if (n.type === "decl") m.set(n.prop, n.value);
  });
  return m;
}

function gaps(m: Map<string, string>): { row: string; col: string } | null {
  const g = m.get("gap") ?? m.get("grid-gap");
  let [row, col] = g ? splitTop(g, " ") : [];
  col = col ?? row;
  row = m.get("row-gap") ?? m.get("grid-row-gap") ?? row;
  col = m.get("column-gap") ?? m.get("grid-column-gap") ?? col;
  if (!row && !col) return null;
  const fix = (v?: string) => (v ? (evalMath(v) ?? v) : "0px");
  return { row: fix(row), col: fix(col) };
}

/** Règles générées : [sélecteurs, déclarations]. */
type Out = [string[], Record<string, string>][];

let make: Helpers["rule"];

function emit(after: ChildNode, out: Out, wrap?: (r: Rule) => ChildNode): ChildNode {
  let cur = after;
  for (const [selectors, decls] of out) {
    if (!selectors.length || !Object.keys(decls).length) continue;
    const r = make({ selectors });
    for (const [prop, value] of Object.entries(decls)) r.append({ prop, value });
    const node = wrap ? wrap(r) : r;
    cur.after(node);
    cur = node;
  }
  return cur;
}

// ---------------------------------------------------------------------------------------------
// Grille -> flex (Chromium < 57)

const ALIGN: Record<string, string> = { start: "flex-start", end: "flex-end", "flex-start": "flex-start", "flex-end": "flex-end", center: "center", stretch: "stretch", baseline: "baseline" };

function gridFallback(m: Map<string, string>, sels: string[]): Out {
  const out: Out = [];
  const box = scoped(sels, "no-grid");
  const kids = (sfx: string) => scoped(sels, "no-grid", ` > *${sfx}`);
  const display = m.get("display");
  const g = gaps(m) ?? { row: "0px", col: "0px" };
  const cols = m.get("grid-template-columns");
  const strip = m.get("grid-auto-flow")?.includes("column") || m.has("grid-auto-columns");
  const container: Record<string, string> = {};
  if (display === "grid") container.display = "flex";
  if (display === "inline-grid") container.display = "inline-flex";
  const autoFill = cols && /^repeat\(\s*auto-(fill|fit)\s*,\s*minmax\((.+),\s*1fr\)\s*\)$/.exec(cols);
  const repeatN = cols && /^repeat\(\s*(\d+)\s*,\s*1fr\s*\)$/.exec(cols);
  if (strip) {
    container["flex-direction"] = "row";
    container["flex-wrap"] = "nowrap";
    const w = m.get("grid-auto-columns");
    const width = w ? evalMath(w) : null;
    if (width) out.push([kids(""), { flex: `0 0 ${width}`, width, "min-width": "0" }]);
    out.push([kids(" + *"), { "margin-left": g.col }]);
  } else if (autoFill) {
    const w = evalMath(autoFill[2].trim()) ?? autoFill[2].trim();
    Object.assign(container, { "flex-direction": "row", "flex-wrap": "wrap", "align-content": "flex-start" });
    out.push([kids(""), { flex: `0 0 ${w}`, width: w, "min-width": "0", "margin-right": g.col, "margin-bottom": g.row }]);
  } else if (repeatN) {
    const n = +repeatN[1];
    Object.assign(container, { "flex-direction": "row", "flex-wrap": "wrap" });
    out.push([kids(""), { flex: "0 0 auto", width: `calc((100% - ${n - 1} * ${g.col}) / ${n})`, "margin-right": g.col, "margin-bottom": g.row }]);
    out.push([kids(`:nth-child(${n}n)`), { "margin-right": "0" }]);
  } else if (cols) {
    // Pistes explicites (« 90px 1fr 48px », « auto 1fr », « minmax(280px, 42%) 1fr ») : une ligne par groupe d'enfants.
    const tracks = splitTop(cols, " ");
    const k = tracks.length;
    let fixedPx = 0;
    let fixedPct = 0;
    let fr = 0;
    const kinds = tracks.map((t) => {
      const mm = /^minmax\((.+)\)$/.exec(t);
      const tt = mm ? splitTop(mm[1], ",")[1] : t;
      if (/fr$/.test(tt)) {
        fr += parseFloat(tt);
        return { fr: parseFloat(tt) };
      }
      if (tt === "auto" || tt === "min-content" || tt === "max-content") {
        const pct = k === 2 ? 35 : 0;
        fixedPct += pct;
        return pct ? { pct } : { auto: true };
      }
      if (/%$/.test(tt)) {
        fixedPct += parseFloat(tt);
        return { pct: parseFloat(tt) };
      }
      const p = px(evalMath(tt) ?? tt);
      fixedPx += p ?? 0;
      return { px: p ?? 0 };
    });
    Object.assign(container, { "flex-direction": "row", "flex-wrap": "wrap" });
    kinds.forEach((kd, i) => {
      let basis = "auto";
      if ("px" in kd) basis = `${kd.px}px`;
      if ("pct" in kd) basis = `${kd.pct}%`;
      if ("fr" in kd) basis = `calc((100% - ${fixedPct}% - ${fixedPx}px - ${k - 1} * ${g.col}) * ${(kd.fr ?? 1) / (fr || 1)})`;
      const d: Record<string, string> = { flex: `0 0 ${basis}`, "min-width": "0" };
      if (basis !== "auto") d["max-width"] = basis;
      d["margin-left"] = i ? g.col : "0";
      out.push([kids(`:nth-child(${k}n+${i + 1})`), d]);
    });
    out.push([kids(`:nth-child(n+${k + 1})`), { "margin-top": g.row }]);
  } else if (display === "grid" || display === "inline-grid") {
    // Grille d'une colonne : pile verticale.
    container["flex-direction"] = "column";
    const ji = m.get("justify-items");
    container["align-items"] = ALIGN[ji ?? ""] ?? "stretch";
    const ac = m.get("align-content");
    if (ac && ALIGN[ac]) container["justify-content"] = ALIGN[ac];
    else if (m.get("align-items") === "center") container["justify-content"] = "center";
    out.push([kids(""), { "flex-shrink": "0" }]);
    out.push([kids(" + *"), { "margin-top": g.row }]);
  }
  if (Object.keys(container).length) out.unshift([box, container]);
  return out;
}

// ---------------------------------------------------------------------------------------------
// gap des conteneurs flex (Chromium < 84)

type Flow = { dir: string; wrap: boolean };

function flowOf(m: Map<string, string>, base?: Flow): Flow {
  const flow = m.get("flex-flow") ?? "";
  const dir = m.get("flex-direction") ?? (/(row|column)(-reverse)?/.exec(flow)?.[0] || base?.dir || "row");
  const wrapV = m.get("flex-wrap") ?? (/wrap/.exec(flow)?.[0] || "");
  const wrap = wrapV ? wrapV === "wrap" || wrapV === "wrap-reverse" : (base?.wrap ?? false);
  return { dir, wrap };
}

const SIDE: Record<string, string> = { row: "margin-left", "row-reverse": "margin-right", column: "margin-top", "column-reverse": "margin-bottom" };

function flexGapFallback(sels: string[], flow: Flow, g: { row: string; col: string }, reset: boolean): Out {
  const kids = (sfx: string) => scoped(sels, "no-flexgap", ` > *${sfx}`);
  if (flow.wrap) return [[kids(""), { "margin-right": g.col, "margin-bottom": g.row }]];
  const side = SIDE[flow.dir] ?? "margin-left";
  const value = flow.dir.startsWith("row") ? g.col : g.row;
  const out: Out = [];
  if (reset) {
    const other = Object.values(SIDE).filter((s) => s !== side);
    out.push([kids(" + *"), Object.fromEntries(other.map((s) => [s, "0"]))]);
  }
  out.push([kids(" + *"), { [side]: value }]);
  return out;
}

// ---------------------------------------------------------------------------------------------

function rulesOf(root: Root): Rule[] {
  const rules: Rule[] = [];
  root.walkRules((r) => {
    // Pas dans les @keyframes ni dans nos propres replis.
    const parent = r.parent as Container | undefined;
    if (parent?.type === "atrule" && /keyframes/.test((parent as AtRule).name)) return;
    rules.push(r);
  });
  return rules;
}

export function legacyCss(): Plugin {
  return {
    postcssPlugin: "myiptv-legacy-css",
    OnceExit(root, { atRule, rule }) {
      make = rule;
      const rules = rulesOf(root);
      // 1. Réécritures équivalentes.
      for (const r of rules) r.walkDecls(rewriteDecl);

      // 2. Inventaire : éléments en grille et conteneurs flex avec gap (par dernier élément composé).
      const isGrid = new Map<string, Rule>();
      const flexGap = new Map<string, { flow: Flow; gap: { row: string; col: string } }>();
      for (const r of rules) {
        const m = declMap(r);
        const display = m.get("display");
        for (const s of r.selectors) {
          const key = lastTokens(s).join(" ");
          if (!key) continue;
          if (display === "grid" || display === "inline-grid") isGrid.set(key, r);
          const g = gaps(m);
          if ((display === "flex" || display === "inline-flex") && g) flexGap.set(key, { flow: flowOf(m), gap: g });
        }
      }

      const autoMargins: [string[], Record<string, string>][] = [];
      for (const r of rules) {
        const m = declMap(r);
        const sels = legacySelectors(r);
        let last: ChildNode = r;

        // 3. Sélecteurs inconnus de Chromium 56 : copie avec les seuls sélecteurs compris.
        if (sels.length && sels.join() !== r.selectors.join()) {
          const c = r.clone();
          c.selectors = sels;
          last.after(c);
          last = c;
        }

        // 4. color-mix().
        const mixed: Record<string, string> = {};
        r.each((n) => {
          if (n.type === "decl" && n.value.includes("color-mix(")) {
            const v = replaceColorMix(n.value);
            if (v) mixed[n.prop] = v + (n.important ? " !important" : "");
          }
        });
        if (Object.keys(mixed).length && sels.length) {
          last = emit(last, [[sels, mixed]], (rule) => {
            const at = atRule({ name: "supports", params: "not (color: color-mix(in srgb, red, red))" });
            at.append(rule);
            return at;
          });
        }

        const display = m.get("display");
        const gridBase = display ? undefined : lookup(isGrid, r.selectors);
        const gridLike = display === "grid" || display === "inline-grid" || !!gridBase;
        const g = gaps(m);

        // 5. Grille.
        if (gridLike && sels.length && (display || m.has("grid-template-columns") || m.has("grid-auto-columns") || m.has("grid-auto-flow") || g)) {
          // Chromium 57 à 65 : `grid-gap` seulement.
          if (m.has("gap") && !m.has("grid-gap")) {
            r.each((n) => {
              if (n.type === "decl" && n.prop === "gap") n.cloneBefore({ prop: "grid-gap" });
            });
          }
          let mm = m;
          if (gridBase && gridBase !== r) {
            // Variante qui change l'écart : reprendre la disposition de la règle de base.
            mm = new Map([...declMap(gridBase), ...m]);
            mm.delete("display");
          }
          last = emit(last, gridFallback(mm, sels));
        }

        // 6. gap des conteneurs flex.
        if (!gridLike && sels.length) {
          const known = lookup(flexGap, r.selectors);
          if ((display === "flex" || display === "inline-flex") && g) {
            last = emit(last, flexGapFallback(sels, flowOf(m), g, false));
          } else if (known && (g || m.has("flex-direction") || m.has("flex-flow") || m.has("flex-wrap"))) {
            // Variante (`[data-nav="top"] .nav-items { flex-direction: row }`) : marges recalculées.
            last = emit(last, flexGapFallback(sels, flowOf(m, known.flow), g ?? known.gap, true));
          }
        }

        // Marges automatiques (`margin-left: auto` pour pousser à droite) : réaffirmées après les replis.
        const auto: Record<string, string> = {};
        for (const side of ["margin-left", "margin-top", "margin-right", "margin-bottom"]) if (m.get(side) === "auto") auto[side] = "auto";
        const mg = m.get("margin");
        if (mg && /\bauto\b/.test(mg)) {
          const [t, rr = t, b = t, l = rr] = splitTop(mg, " ");
          Object.assign(auto, Object.fromEntries([["margin-top", t], ["margin-right", rr], ["margin-bottom", b], ["margin-left", l]].filter(([, v]) => v === "auto")));
        }
        if (Object.keys(auto).length && sels.length && !(r.parent?.type === "atrule")) autoMargins.push([sels, auto]);
      }
      for (const [sels, decls] of autoMargins) {
        const r = root.last as ChildNode;
        emit(r, [[scoped(sels, "no-flexgap.no-flexgap"), decls]]);
      }
    },
  };
}
