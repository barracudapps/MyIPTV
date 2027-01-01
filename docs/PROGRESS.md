# MyIPTV 0.10.2 - progression (brief ~/Documents/_tools/ops/briefs/myiptv_0.10.2_brief.md)

Règles : aucune requête vers le vrai serveur Xtream ; au plus 2 lancements observés sur la TV (compteur ci-dessous) ;
ne rien afficher ni committer de l'URL/identifiants.

Précision propriétaire : le problème est surtout sur la TV (Mac et IPTV Smarters OK, même réseau). Images absentes surtout TV.

## Lancements TV observés : 2/2 (n°2 : 0.11.0 installée, 2027-01-01 ~19:35)

## Étapes
- [x] Clone ~/Documents/_build/MyIPTV-dev, lecture du code Xtream web (webCore.ts ingestXtreamNow/xtreamFetch)
- [x] Observation TV (lancement 1)
- [x] Faux serveur Xtream local + reproduction (app/src/test/xtreamFake.test.ts, lazyImages.test.ts)
- [x] Correctifs Xtream (UA, réessai, bouton recharger, message d'erreur) : commits e8b373b, 36e359c (non poussés)
- [x] Images (polyfill isIntersecting, repli sous l'affiche, initiales des logos)
- [x] Tests Rust/JS/i18n (45 JS, 41 core)
- [ ] Release v0.11.0 taguée 2027-01-01 (CI en cours) ; install TV (lancement 2) à faire

## Observation TV n°1 (2027-01-01 18:50, lancement debug, 5 min, outil scratchpad myiptv/tvobs.mjs)
- UA TV : `Mozilla/5.0 (SMART-TV; LINUX; Tizen 4.0) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 TV Safari/537.36`, page `file:` (Origin: null).
- **Toutes** les requêtes player_api.php (get_live_categories, get_vod_categories, get_live_streams) : **HTTP 403**,
  `server: nginx`, `text/html`, 146 octets (page 403 par défaut de nginx, pas une réponse JSON Xtream). 11 requêtes en 42 s
  (3 chargements de la source : 1 + 2 réessais du store). Le Mac (reqwest, pas d'UA ni d'Origin) et IPTV Smarters passent :
  refus par signature de requête du navigateur TV (UA et/ou Origin null), pas par compte ni IP.
- Message montré : « Serveur Xtream injoignable ou identifiants refusés » (faux : c'est un 403 ; les catégories en échec sont avalées en "[]").
- `IntersectionObserverEntry.isIntersecting` **absent** (Chromium 56, seulement intersectionRatio) : LazyImg ne charge jamais
  d'image (16 .lazy-img, 0 img). Même défaut : défilement infini VodView, LiveExperiences.
- IndexedDB : usage 8,6 Mo > quota 7,25 Mo (cache saturé).

## Observation TV n°2 (0.11.0 installée, 2027-01-01 19:30)
- Images : 8/8 chargées (isIntersecting présent grâce au polyfill), avant 0.
- Xtream : le navigateur reçoit toujours 403 (2 requêtes), bascule native déclenchée, mais la connexion native échoue
  aussi après ~21 s (message tronqué dans le journal). Sonde (shim sur tizen.download.start, sans requête ajoutée)
  posée pour lire le message du prochain essai programmé par l'app (2 min puis 10 min).
- Sonde : les 2 téléchargements natifs (UA `VLC/3.0.21 LibVLC/3.0.21`, sans Origin) → `UnknownError: Error with HTTP status: 403`.
  => le User-Agent n'est PAS la cause. Config TV = config Mac (empreintes FNV serveur+identifiants identiques).
- Mac : cache desktop de la source Xtream (~/Library/Caches/app.myiptv.player/sources, 189 Mo) écrit le 2026-12-21 15:17
  (fetched_at), jamais réécrit depuis alors que les autres sources l'ont été aujourd'hui : le Mac affiche le cache du
  21/12 sans erreur (commands.rs « Hors ligne : on garde la dernière version connue »). Cause la plus probable : blocage
  de l'adresse IP du foyer par le fournisseur depuis le 21/12.
- À faire 0.11.1 : pas de réessai automatique sur un refus (403/401), erreur visible quand le bureau montre un cache
  périmé, message 403 qui parle du blocage de l'adresse.
- 0.11.1 taguée et installée sur la TV (sans lancement) : cache périmé signalé sur bureau, pas de réessai auto sur refus.
- Reste : vérifier les releases 0.11.0/0.11.1 publiées (latest.json + APK), nettoyage des caches.
- 0.11.2 : régression grille des affiches (macOS) corrigée (.vod-card/.vod-poster width 100 %), vérifiée dans Chrome
  sur faux serveur (1440x900 films/séries/direct, 1280x720 avec règles sans aspect-ratio). Installée sur la TV sans lancement.
- Propriétaire : Smarters sur téléphone KO en Wi-Fi maison, OK en 4G → blocage de l'IP du foyer confirmé.
