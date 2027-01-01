# Changelog

Format inspiré de [Keep a Changelog](https://keepachangelog.com/fr/1.1.0/), versionnage [SemVer](https://semver.org/lang/fr/).

## [Non publié]

## [0.11.3] - 2027-01-01

### Corrigé
- Application de bureau et Android : un film ou une chaîne dont le serveur répond par une erreur (par exemple la page « 403 Forbidden ») n'ouvre plus l'écran « Cette chaîne diffuse son direct sur son propre site ». L'erreur réelle est montrée avec son code HTTP (refus, identifiants, contenu retiré, serveur indisponible), et la copie suivante est essayée s'il y en a une. Un film, un épisode ou une adresse de flux ne sont jamais traités comme le site d'une chaîne.

## [0.11.2] - 2027-01-01

### Corrigé
- Grille des films et séries (régression de la 0.11.0, vue sur macOS) : chaque affiche garde la taille de sa carte, quelle que soit la taille de son image ; plus d'affiches énormes qui recouvrent leurs voisines ni de vignettes minuscules, et le repli (pictogramme et titre) reste dans sa carte.

## [0.11.1] - 2027-01-01

### Corrigé
- Application de bureau et Android : une actualisation en échec montre toujours les derniers contenus connus, mais la source affiche désormais l'erreur et la date de ces contenus. Sans cela, un compte Xtream refusé depuis des jours semblait fonctionner (mesuré chez le propriétaire : contenus du 21/12/2026 affichés sans message).
- Les messages d'erreur réseau ne contiennent plus l'adresse demandée (celle d'un compte Xtream contient l'identifiant et le mot de passe).
- Version web et TV : un refus du serveur (401, 403, identifiants) n'est plus retenté automatiquement ; seules les pannes du réseau et du serveur le sont. « Recharger cette source » reste disponible.
- TV : quand la connexion native est refusée elle aussi (HTTP 403), le message indique que le blocage ne vient pas du navigateur et vise probablement l'adresse IP de la connexion.

## [0.11.0] - 2027-01-01

### Corrigé
- TV Samsung : les comptes Xtream dont le serveur refuse le navigateur de la TV se chargent de nouveau. Mesuré sur la TV du propriétaire : toutes les requêtes recevaient la page « 403 Forbidden » de nginx, alors que l'application sur Mac passait depuis le même réseau. Après un refus, la TV relit ce serveur par sa connexion native (service de téléchargement du système), avec le User-Agent de la source et sans l'en-tête Origin du navigateur ; listes, fiches et guide compris.
- TV : les affiches des films et séries et les logos des chaînes s'affichent (Chromium 56 ne connaît pas `isIntersecting` : aucune image différée ne se chargeait, la grille ne se prolongeait pas au défilement).
- Affiche absente, en cours de chargement ou en échec : pictogramme et titre à la place (aussi sur les navigateurs sans `aspect-ratio`) ; initiales des chaînes pendant le chargement de leur logo.
- Un refus du serveur (401, 403) n'est plus relancé deux fois : seuls les pannes du réseau et les erreurs 5xx ont de nouveaux essais.
- Message clair sur la source en échec : refus du serveur, identifiants refusés ou abonnement expiré, serveur injoignable ou indisponible, réponse vide, avec le code HTTP (au lieu de « injoignable ou identifiants refusés »).
- Un échec ne se fige plus : la date de dernière lecture n'est écrite qu'après une lecture réussie, et un catalogue en échec est retenté après 2, 10, 30 puis 60 minutes (une requête à chaque fois).

### Ajouté
- Sources Xtream : réglage avancé « User-Agent » (vide : `VLC/3.0.21 LibVLC/3.0.21`, celui de l'application de bureau), utilisé par l'application de bureau et Android et par la connexion native de la TV. Une version web dans un navigateur ne peut pas changer son User-Agent.
- Bouton « Recharger cette source » sur les sources Xtream et les sources en erreur ; les sources en échec sont retentées seules après 1, 5, 15 puis 60 minutes.

## [0.10.1] - 2026-12-21

### Corrigé
- Version web et TV : une relance peu après la précédente ne laisse plus sans les films du compte Xtream. Au démarrage, le catalogue est toujours relu (quatre à six requêtes) ; déjà en mémoire, il n'est actualisé qu'une fois par jour.

### Ajouté
- TV : Réglages › Lecture › « Langues des chaînes en direct », pour charger les directs Xtream d'autres langues que celles des profils (trop de chaînes peut ralentir la TV).

## [0.10.0] - 2026-12-21

### Ajouté
- Version web et TV : tous les films et séries d'un compte Xtream, même avec des centaines de milliers de titres (190 000 films chez le propriétaire, 155 000 après regroupement des copies). Les listes sont lues en arrière-plan et gardées en version compacte ; le compteur grandit jusqu'au vrai total, la grille charge les pages au fil du défilement, et recherche, filtres et fiches couvrent tout le catalogue.

### Amélioré
- Grille des films et séries virtualisée : seules les vignettes visibles sont affichées, même tout au bout d'un très long catalogue.
- Serveurs Xtream ménagés : quatre à six requêtes par lecture (lecture en flux, jamais le catalogue entier en mémoire), au plus une lecture toutes les 30 minutes et une actualisation par jour, deux nouveaux essais espacés puis arrêt en cas d'erreur.
- TV : directs Xtream limités aux catégories dans les langues des profils (ou sans langue repérée), pour garder l'interface fluide ; films et séries ne sont pas limités.
- TV : guide lu une seule fois à la fois et après les catalogues de films ; noms des chaînes préparés hors de l'interface ; écritures du cache une à une.

### Corrigé
- TV : l'application ne plante plus pendant le premier chargement d'une grande configuration.
- Session Jellyfin expirée : message « reconnectez-vous » au lieu de « Le serveur a répondu 401 ».

## [0.9.0] - 2026-12-20

### Amélioré
- TV Samsung 2018 avec plus d'un millier de sources : la télécommande répond tout de suite, même pendant le chargement des listes et du guide. Une touche s'affiche en 20 à 70 ms le plus souvent, et rarement au-delà de 0,8 s (plus de 10 s auparavant). Le travail lourd (téléchargements, analyse des listes, des catalogues et du guide, cache) se fait désormais à part, sans jamais occuper l'écran.
- Guide des programmes lu en 1 à 2 minutes en arrière-plan au lieu de plus de 7 minutes, et rempli guide par guide au premier chargement. Sur TV, seules les heures utiles (de 2 h avant à 24 h après) sont gardées. Quand il reste de la place, le guide est gardé sur l'appareil et réaffiché dès le lancement ; il n'est relu que si un guide a changé.
- Ordre de chargement : films et séries d'abord, puis les chaînes, et le guide en tout dernier. Au lancement suivant, chaînes et films reviennent depuis le cache en une quinzaine de secondes sur TV.
- Cache compressé (quatre à six fois plus petit) pour tenir dans les quelques Mo permis aux applications d'une TV. Les sous-listes iptv-org qui ne font que répéter l'index sont actualisées chaque semaine sur TV.

### Corrigé
- Tous les films Internet Archive s'affichent aussi sur TV (3 000 au lieu de 800).
- Sur TV, le clavier virtuel ne s'ouvre plus tout seul : un champ de saisie atteint aux flèches ne s'ouvre qu'avec OK, et Retour, « Terminé » ou les flèches haut et bas en sortent. Recherche, réglages, profils, sources et partage.
- TV : plus de neige saisonnière animée, qui ralentissait chaque touche.

### Ajouté
- Réglages › Stockage : place occupée par le cache, et « Vider le cache » avec confirmation. La configuration, les sources, les profils, les favoris et la progression de lecture ne sont jamais effacés.

## [0.8.1] - 2026-12-20

### Corrigé
- TV Samsung 2018 avec plus d'un millier de sources (catalogue iptv-org complet par catégorie, pays, langue, région et ville) : l'application ne répondait plus pendant plus de 10 minutes après chaque lancement. Elle répond désormais à la télécommande une dizaine de secondes après le lancement, sans blocage de plus de 3 s (jusqu'à 14 s auparavant, en continu) ; le tout premier lancement après la mise à jour, qui met les listes en cache, demande moins d'une minute. Vos sources ne changent pas.

### Amélioré
- Version web et TV : les chaînes analysées sont gardées sur l'appareil et s'affichent dès le lancement ; les listes sont actualisées ensuite en arrière-plan (toutes les 12 h, les catalogues de films, radios et podcasts chaque semaine), quelques-unes à la fois, en pause pendant que l'on navigue, et une liste inchangée n'est pas réanalysée.
- Sous-listes iptv-org (catégories, pays, langues, régions, villes) : leurs chaînes, identiques à celles de l'index, ne sont plus analysées ni gardées en double ; chaque source affiche toujours son nombre de chaînes et les favoris restent reconnus. Bureau et Android en profitent aussi.
- Grandes listes et guides des programmes lus par petits morceaux sur TV, sans geler l'écran (un guide de pays bloquait 10 à 25 s) ; catalogues Internet Archive limités aux 800 contenus les plus téléchargés par collection sur les TV sans WebAssembly.
- Téléviseurs plus réactifs : pas d'aperçu vidéo au focus par défaut (un seul décodeur, processeur modeste ; réactivable dans Réglages › Lecture), ni de neige saisonnière ou d'animation de la mascotte.

## [0.8.0] - 2026-12-19

### Modifié
- Reprise entre appareils : la réception (« Reprendre ici ») est activée par défaut sur le bureau et Android, y compris sur les installations 0.7.0 où elle n'avait pas été coupée volontairement.

### Ajouté
- Télécommande sur téléphone pour les téléviseurs et la version web : QR code affiché au premier lancement sur la TV et par la touche jaune ; la page du téléphone (GitHub Pages) passe par un relais public sans compte, chiffrée de bout en bout avec la clé du QR code. Le bureau et Android gardent leur télécommande sur le réseau local.
- Téléviseurs : touches de couleur (rouge Guide, vert Favoris, jaune Télécommande sur téléphone, bleu Recherche) rappelées en bas de l'écran ; touche Info et premier OK en plein écran pour afficher les commandes du lecteur ; Retour sur l'écran d'accueil quitte l'application après un second appui.

### Amélioré
- Téléviseurs : interface agrandie pour une lecture à 3 m (rendu 1280 px agrandi ×1,5), marges de sécurité sur les bords, anneau de focus blanc et coloré visible sur tous les fonds.
- Navigation à la télécommande : cibles alignées privilégiées, bas des listes atteignable, focus retrouvé au retour sur chaque écran et placé à l'ouverture d'un écran ou d'une boîte de dialogue, clavier virtuel Samsung refermé par « Terminé » sans piéger le focus.

### Corrigé
- TV Samsung 2018 (Tizen 4, Chromium 56) : grilles, espacements, affiches, couleurs et proportions de la mise en page, ignorés par ce navigateur, sont reproduits ; plus d'écran vide dû aux fonctions manquantes (ResizeObserver, AbortController).
- Paquets TV de l'intégration continue : repli JavaScript du cœur (wasm2js) désormais inclus.
- TV Samsung : impossible d'entrer dans un profil à la télécommande (rien de sélectionné au démarrage, flèches non reconnues) ; le code parental se saisit au pavé ou aux touches chiffrées sans clavier à l'écran.

## [0.7.0] - 2026-12-19

### Ajouté
- « Continuer sur… » : la chaîne, le film ou l'épisode reprend sur un autre appareil MyIPTV du réseau, à la même position, et « Reprendre ici » récupère ce qui joue ailleurs. Appareils trouvés automatiquement (bureau, Android) ou ajoutés par adresse (téléviseurs) ; messages chiffrés par un code du foyer, partagé avec la configuration ; contrôle parental de l'appareil qui reprend (Réglages › Réseau).
- Aperçu au survol ou au focus de la télécommande : la chaîne se lance en petit et sans le son après un instant, ou la bande-annonce officielle d'un film quand TMDB est configuré ; une seule à la fois, coupée dès qu'on quitte la tuile, désactivable (Réglages › Lecture).
- Statistiques (Réglages › Statistiques), calculées sur l'appareil sans rien envoyer : temps de visionnage par jour, chaînes, contenus et catégories les plus regardés par profil, santé des sources (démarrages, temps moyen, échecs, bascules, chaînes jamais démarrées), place occupée ; contrôle parental respecté.
- Retour à la dernière chaîne regardée (bouton, touche P, PRE-CH des télécommandes Samsung) et minuterie de mise en veille (15 min à 2 h).

### Amélioré
- Chargement progressif : les chaînes s'affichent pendant le téléchargement des grandes listes (premières chaînes en 0,4 s au lieu de 3,5 s pour 50 000 chaînes à 3 Mo/s), source par source, et les directs Xtream avant les catalogues de films et séries.
- Démarrage plus léger : code principal de 469 à 381 Ko (158 à 128 Ko compressé), dictionnaire anglais, fiche et dispositions alternatives chargés à la demande.
- Économie d'énergie : plus de mesure du lecteur à chaque image, horloges et rafraîchissements suspendus quand l'application est cachée.
- APK Android 25 % plus léger (sans x86 32 bits) ; cœur web optimisé par wasm-opt quand il est disponible.

## [0.6.0] - 2026-12-19

### Ajouté
- Catégorie « Adultes » unique : toutes les chaînes et tous les contenus pour adultes y sont rassemblés, ouverts par le code parental ; avant sa saisie ils n'apparaissent nulle part (recherche, favoris, historique, enregistrements), et jamais dans les vitrines, recommandations, le guide, les mosaïques ou la multivue, ni pour un profil enfant.
- Mises à jour sur Android (installé hors store) : la dernière version publiée sur GitHub est proposée au démarrage (désactivable), téléchargée puis installée après vérification du nom et de la signature du paquet.
- Téléviseurs et navigateur : annonce d'une nouvelle version avec la marche à suivre (Samsung Tizen, LG webOS).

### Amélioré
- Détection des contenus pour adultes : mots entiers en plusieurs langues et écritures (russe, chinois, japonais, coréen, arabe…), marques connues, indicateurs des listes M3U (`adult`, `censored`, `nsfw`), classifications Jellyfin « XXX »/« AO » et genres Xtream ; fin des faux positifs comme « Adult Swim », les chaînes HOT ou les radios « Adult Contemporary ».

### Corrigé
- Mises à jour du bureau : les versions sont désormais publiées automatiquement (la 0.5.1 était restée en brouillon, invisible pour les applications installées).
- Compilation Android de l'intégration continue ; l'APK signé est joint à chaque version.

## [0.5.1] - 2026-11-16

### Corrigé
- Publication des versions : la compilation des applications (macOS, Windows, Linux, Android) aboutit de nouveau et crée la release.

## [0.5.0] - 2026-11-16

### Ajouté
- Diffusion vers un autre écran du réseau : Chromecast et Google TV, téléviseurs DLNA, AirPlay et diffusion du navigateur quand ils sont disponibles.
- Thèmes vitrine façon plateformes de streaming (Rouge cinéma, Nuit étoilée, Bleu océan) : bannière à la une, rangées par genre, grandes affiches.
- Dispositions de l'écran Direct : Immersif (plein écran et bande de chaînes), Programme TV (guide en écran principal), Magazine (scène et rangées par catégorie), réglables dans l'éditeur de thème.
- Catalogue : plateformes gratuites financées par la publicité (LG Channels, Xumo Play, The Roku Channel, DistroTV, TCL TV+) et serveur de démonstration officiel de Jellyfin (films libres et du domaine public) en un clic.
- Historique : retrait d'un élément (croix sur l'affiche ou la chaîne), effacement d'une section, des chaînes récentes ou de tout l'historique, avec confirmation.
- Sauvegarde de toute la configuration (sources, comptes, profils, favoris, historique, thèmes, réglages) dans un fichier `.myiptv`, chiffré par mot de passe au choix, et restauration par fusion.
- Mises à jour automatiques des applications de bureau : recherche au démarrage (désactivable), téléchargement et redémarrage en un clic, paquets signés.
- Rappels de programmes : « Me rappeler » dans le guide, notification système et alerte « Regarder » 2 minutes avant, liste des rappels dans Enregistrements.
- Multivue : 2 ou 4 directs en mosaïque, son sur la tuile choisie, passage en grand d'un clic, bascule vers une autre copie en cas d'échec.
- Sous-titres externes : ouverture d'un fichier .srt ou .vtt pendant la lecture (encodage Windows-1252 reconnu), avec décalage réglable par demi-seconde.
- Guide automatique : guides gratuits par pays (epgshare01) ajoutés pour les chaînes sans programme, identifiants rapprochés malgré les écritures différentes (`France2.fr@SD`, `France.2.fr`) ; visuel des programmes quand le guide en fournit.
- Collections personnelles (« Soirées d'hiver », « Pour les enfants »…) depuis la fiche d'un contenu, en rangées dans chaque section ; retrait d'un contenu de « Ma liste » en un clic.
- Recommandations calculées sur l'appareil à partir de l'historique et de « Ma liste » : « Recommandé pour vous » et « Parce que vous avez regardé… ».
- Télécommande sur téléphone : QR code dans Réglages › Télécommande, page web avec flèches et OK, lecture, chaînes, volume, accès direct aux écrans et recherche au clavier du téléphone (réseau local, adresse à code secret).
- Interface en anglais (Réglages › Langues › Langue de l'interface), détectée au premier lancement selon la langue du système.
- Accessibilité (Réglages › Apparence) : texte agrandi jusqu'à 160 % et contraste élevé, valables quel que soit le thème.
- Android TV : bannière dans le lanceur, application proposée aux appareils sans écran tactile.
- Mode Hacker : images par seconde, images perdues, tampon, débit, codecs, processeur et mémoire par-dessus le lecteur (Ctrl+Maj+H).

## [0.4.0] - 2026-11-12

### Ajouté
- Bibliothèque (films, séries, émissions, musique, radio, podcasts, livres audio) dans la version web et TV, avec les mêmes analyseurs que l'application de bureau.
- Synchronisation Trakt par profil : connexion par code, lecture signalée, contenus vus et reprises importés.
- Séries présentes sur plusieurs sources : fiche et épisodes lus depuis une source qui répond, avec bascule automatique d'un épisode en échec.

### Amélioré
- Images chargées seulement après 100 ms d'affichage et libérées loin de l'écran ; caches du guide et des fiches plafonnés.

### Corrigé
- Films pour adultes d'Internet Archive affichés alors que le contenu adulte est désactivé.
- Version originale de certains films d'Internet Archive choisie au lieu de la version H.264 lisible partout.

## [0.3.0] - 2026-11-12

### Ajouté
- Chaînes, films, séries et radios présents plusieurs fois (sources, qualités) regroupés sous une seule entrée ; au lancement, toutes les copies sont testées en parallèle et la plus pertinente est lue (répond, rapide, meilleure qualité), avec bascule automatique si elle échoue et onglet « Sources » dans le lecteur.
- Partage en réseau local : sources, comptes, profils, thèmes et réglages copiés vers un autre appareil avec une adresse et un code (transfert chiffré, valable 10 minutes).
- Ajout de plusieurs liens ou fichiers M3U d'un coup, avec une seule vérification et une seule double confirmation pour tout le lot.
- Glisser-déposer des listes M3U (fichiers ou liens) sur la fenêtre d'ajout ou la page Sources.
- Indicateur d'activité : chargements, guides, vérifications, partages et enregistrements en cours, avec progression.
- Durée de pause du direct réglable, aussi depuis le lecteur.
- Télécommande : touches lecture, pause, avance et retour rapides, stop, CH+/CH−, Retour sur Android TV, Tizen et webOS.
- Thèmes : dix nouveaux thèmes, Studio et Studio clair (menu en icônes), Maison (thème de luxe avec ses propres animations).
- Animations des écrans, fenêtres, menus et panneaux, désactivables.
- Choix entre plusieurs mascottes.
- Lecteurs officiels YouTube et Dailymotion pour les directs diffusés sur ces plateformes.
- Explication quand une chaîne recherchée est absente (chaînes payantes, filtres actifs).
- Intégration continue et paquets pour toutes les plateformes, projet Android.

### Amélioré
- Ajouter une source ne recharge que cette source ; les sources se chargent quelques-unes à la fois.
- Démarrage plus léger : lecteurs vidéo et écrans secondaires chargés à la demande, chaque plateforme n'embarque que son moteur (code principal de 983 à 316 Ko).
- Analyse des grandes listes environ 15 % plus rapide dans la version web et TV.
- Films et épisodes dans un grand lecteur.

### Corrigé
- Sources en double supprimées au démarrage et refusées à l'ajout (même liste, compte ou fichier, quelle que soit l'écriture).
- Réglages qui ne s'enregistraient plus après l'import d'un gros fichier M3U (contenu désormais rangé dans IndexedDB).
- Chargements multiples et bloqués avec un grand nombre de sources.
- Couleur « Éléments » des thèmes jamais appliquée.
- Guides disparus de leur serveur signalés en erreur à chaque chargement.
- Erreurs de lecture obsolètes qui relançaient la lecture.

## [0.2.0] - 2026-11-12

### Ajouté
- Bibliothèque : films, séries, émissions, musique, radio, podcasts et livres audio, avec fiches (bande-annonce, notes IMDb/TMDB, casting cliquable, filmographie), historique, reprise de lecture, notes personnelles et « Ma liste ».
- Sources légales gratuites intégrées par défaut : iptv-org, Free-TV, Internet Archive (domaine public et Creative Commons uniquement), Radio Browser, Apple Podcasts, LibriVox.
- Serveurs multimédias personnels Jellyfin et Emby.
- Langues favorites ordonnées par profil : tri, filtre rapide, drapeaux sur les vignettes, choix automatique de l'audio et des sous-titres.
- Recherche globale par critère (titre, acteur, réalisation, genre, année, catégorie, résumé, chaîne, programme TV), résultats groupés par section.
- Filtre et tri par pays.
- Lecteur : pistes audio, sous-titres, qualité, format d'image, réglages d'image, modes de son, vitesse, mini-lecteur flottant au-dessus de toutes les fenêtres.
- Lecture des MKV, AVI et sons AC3/DTS par conversion à la volée (ffmpeg).
- Enregistrements programmés depuis le guide ou le lecteur.
- Replay : badge sur les chaînes concernées, filtre, navigation jour par jour dans les émissions passées.
- Sélecteur de saison avec progression.
- Contenus pour adultes masqués par défaut, activables par l'administrateur ; code parental par défaut « 0000 », modifiable ou supprimable.
- Mascotte Zapi et options ludiques (sons, confettis, succès, décorations de saison…), toutes réglables.
- Mode test administrateur : liste légale d'exemple et liste suspecte simulée.

### Corrigé
- Détection du format réel des flux (« FormatUnsupported » sur des flux mal annoncés).
- Séries masquées par le filtre de langue par défaut.
- Durée et taille des enregistrements HLS.
- Découpage des segments MPEG-TS du timeshift et horodatage des premiers segments.
- Titres mal découpés (caractères accentués, années, noms de fichiers).

## [0.1.0] - 2026-11-12

### Ajouté
- Cœur Rust partagé (natif et WebAssembly) : M3U, XMLTV, Xtream Codes, replay, classifications d'âge, analyse de risque des sources.
- Application de bureau Tauri : proxy local, timeshift sur disque (HLS et MPEG-TS), cache hors ligne des sources et guides.
- Interface : direct, guide, favoris, recherche, mini-lecteur, sources (catalogue gratuit iptv-org), profils, thèmes et écrans personnalisés, contrôle parental, navigation à la télécommande.
