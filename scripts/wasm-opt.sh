#!/bin/sh
# Optimisation facultative du cœur WebAssembly par wasm-opt (binaryen) : -6 % de taille, analyse
# un peu plus rapide. -O3 plutôt que -Os : ce dernier gagne à peine plus et ralentit l'analyse des
# grandes listes sur les téléviseurs. Sans binaryen, le fichier est laissé tel quel.
command -v wasm-opt >/dev/null || { echo "wasm-opt absent : cœur WebAssembly non optimisé." >&2; exit 0; }
wasm-opt "$1" -O3 --enable-bulk-memory --enable-sign-ext --enable-nontrapping-float-to-int \
  --enable-mutable-globals --enable-reference-types --enable-multivalue -o "$1.opt" && mv "$1.opt" "$1"
