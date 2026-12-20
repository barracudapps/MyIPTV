/// <reference types="vitest" />
import { defineConfig, transformWithEsbuild, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import legacy from "@vitejs/plugin-legacy";
import pkg from "./package.json";
import type { Plugin as PostcssPlugin, Rule } from "postcss";
import { legacyCss } from "./src/lib/legacyCss";

/**
 * Version web/TV : chaque règle qui utilise `:focus-visible` est doublée d'une copie en `:focus`
 * réservée à `html.no-fv` (navigateurs qui ignorent `:focus-visible`, posé par lib/tv.ts).
 */
function focusVisibleFallback(): PostcssPlugin {
  const scoped = (sel: string) => {
    const s = sel.trim().replace(/:focus-visible/g, ":focus");
    return /^html\b/.test(s) ? s.replace(/^html/, "html.no-fv") : `html.no-fv ${s}`;
  };
  return {
    postcssPlugin: "focus-visible-fallback",
    Rule(rule: Rule) {
      if (!rule.selector.includes(":focus-visible") || rule.selector.includes("no-fv")) return;
      const sels = rule.selectors.filter((s) => s.includes(":focus-visible")).map(scoped);
      rule.cloneAfter({ selectors: sels });
    },
  };
}

/**
 * Worker du cœur (version web/TV) : script classique (pas de modules ES sur Chromium 56) dont la
 * syntaxe est abaissée pour Chromium 56 ; le paquet « legacy » de l'interface ne le couvre pas.
 */
function workerForOldTvs(): Plugin {
  return {
    name: "worker-chrome56",
    async renderChunk(code, chunk) {
      const r = await transformWithEsbuild(code, chunk.fileName, { target: "chrome56", minify: true, format: "iife", supported: { "dynamic-import": false } });
      return { code: r.code, map: null };
    },
  };
}

const host = process.env.TAURI_DEV_HOST;

export default defineConfig(({ mode }) => ({
  // Version web/TV : paquet « legacy » (SystemJS + polyfills) pour les TV sans modules ES (Tizen 4 = Chromium 56).
  plugins: mode === "web" ? [react(), legacy({ targets: ["chrome >= 56"], modernPolyfills: true })] : [react()],
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
    // Chaque build n'embarque que son backend : pas de WASM dans l'app native, pas d'API Tauri sur TV.
    __WEB_BACKEND__: JSON.stringify(mode !== "production"),
    __NATIVE_BACKEND__: JSON.stringify(mode !== "web"),
  },
  worker: { format: "iife", plugins: () => (mode === "web" ? [workerForOldTvs()] : []), rollupOptions: { output: { inlineDynamicImports: true } } },
  css: mode === "web" ? { postcss: { plugins: [focusVisibleFallback(), legacyCss()] } } : undefined,
  clearScreen: false,
  test: { environment: "jsdom", include: ["src/**/*.test.ts"] },
  // Les smart TV chargent l'app depuis le système de fichiers : chemins relatifs.
  base: "./",
  // Version web/TV : navigateurs intégrés anciens (Tizen 4 = Chromium 56, Tizen 5 = Chromium 63, webOS 5 = Chromium 68).
  build: { target: mode === "web" ? ["es2017", "chrome63", "safari12"] : ["es2020", "safari14"], chunkSizeWarningLimit: 1500 },
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host ? { protocol: "ws", host, port: 1421 } : undefined,
    watch: { ignored: ["**/src-tauri/**"] },
  },
}));
