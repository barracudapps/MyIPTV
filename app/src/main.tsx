import { installCompat } from "./lib/compat";
import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./styles/app.css";
import { installLogBridge } from "./lib/log";
import { installTvRemote } from "./lib/tv";
import { loadUiLanguage } from "./lib/t";

// Avant tout rendu : polyfills et marques CSS des navigateurs anciens des TV.
installCompat();
installLogBridge();
installTvRemote();

// Dictionnaire de la langue chargé avant le premier affichage (sans lui : texte français).
void loadUiLanguage()
  .catch(() => undefined)
  .then(() =>
    ReactDOM.createRoot(document.getElementById("root")!).render(
      <React.StrictMode>
        <App />
      </React.StrictMode>,
    ),
  );
