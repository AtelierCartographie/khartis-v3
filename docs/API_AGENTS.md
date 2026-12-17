# API de pilotage pour agents

En développement, Khartis pose sur `window.__khartis` une API qui sert aux
agents de code (Claude Code, Codex…) à vérifier une modification dans le vrai
navigateur. L'agent prépare l'état par du code, sait quand l'app est au repos,
lit l'état en JSON, et réserve les clics et les captures à la partie qu'il
vérifie.

Elle ne remplace ni les tests (`pnpm test:unit`, `test:pipeline`,
`test:duckdb`) ni la vérification en direct : elle la rend moins chère.

## Ce que l'API n'est pas

- **Pas une API publique.** Elle n'existe qu'avec `pnpm dev`, et la garde de
  build fait échouer `pnpm build` s'il la contient (voir plus bas).
- **Pas un contrat.** Sa forme change dès qu'elle se révèle mauvaise ; elle
  n'entre pas dans [la compatibilité du format projet](PROJECT_FORMAT_COMPATIBILITY.md).
- **Pas un autre chemin.** Chaque action passe par ce que l'interface appelle ;
  ce qui manquait a été sorti des composants vers des fonctions que
  l'interface appelle aussi.

## Démarrer

```bash
pnpm dev
agent-browser --session ma-verif open http://localhost:5176/
agent-browser --session ma-verif eval "await window.__khartis.whenIdle()"
```

`src/hooks.client.ts` installe l'API au démarrage, derrière
`import.meta.env.DEV`. Le code qui atteint les stores ne se charge qu'au
premier appel, une fois l'app démarrée : l'API ne change pas l'ordre dans
lequel les modules de l'app s'exécutent.

N'appeler que l'objet posé par l'app. Un `import()` lancé depuis la console
charge une seconde instance des modules, avec ses propres stores vides.

### Fraîcheur de l'instance

`window.__khartis.moduleVersion` augmente à chaque fois qu'un rechargement à
chaud remplace un module que l'API atteint ; `loadedAt` donne l'heure de
l'installation. Un rechargement à chaud peut laisser coexister deux instances
d'un store, l'ancienne et la nouvelle : si `moduleVersion` a changé pendant
une vérification, recharger la page et refaire la mise en place plutôt que de
signaler une régression.

## Observer

### `whenIdle({ timeoutMs, quietMs })`

Attend que toutes les conditions soient vraies en même temps, puis renvoie
`{ idle: true, ms }`. Passé `timeoutMs` (20 s par défaut), renvoie
`{ idle: false, waitingOn: [...], ms }` au lieu d'attendre sans fin.

| Condition  | Vraie quand                                                                                                    | Source                                                               |
| ---------- | -------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `project`  | le projet est restauré                                                                                         | `projectStore`, `dataOrchestratorService.isProjectRestoreInProgress` |
| `save`     | aucun changement n'attend sa sauvegarde, aucune n'est en cours                                                 | `persistenceRegistry.isDirty`, `isSaving`                            |
| `duckdb`   | aucune requête depuis `quietMs` (500 ms par défaut) et aucune table construite en arrière-plan                 | `readQueryActivity()`, `hasPendingTableBuilds()`                     |
| `workers`  | aucune géométrie en cours d'analyse dans le worker GeoArrow                                                    | `hasPendingWorkerParse()`                                            |
| `layers`   | ni couches en préparation, ni fond de référence en chargement, ni indicateur de chargement                     | `mapLoadingStore`, `loadingStore`, `densityLoadingStore`             |
| `maplibre` | la carte MapLibre est chargée, ses tuiles aussi, et l'événement `idle` suit un nouveau rendu                   | `map.loaded()`, `areTilesLoaded()`, `once('idle')`                   |
| `deck`     | Deck.gl est initialisé, n'attend aucun rendu, et ses couches sont chargées ; deux frames suivent un `redraw()` | `mapInstanceStore.deckInstance`, comme `redrawDeckForExport()`       |
| `frames`   | le navigateur donne des frames                                                                                 | `requestAnimationFrame`                                              |

`maplibre` et `deck` portent sur le moteur que le fond appelle
(`resolveMapRenderEngine`), qui doit exister : changer de moteur détruit
l'un avant de charger l'autre, et pendant ce temps aucune instance ne paraît
occupée.

`frames` revient aussitôt, sans attendre `timeoutMs` : une page masquée (onglet
en arrière-plan, pane fermé) ne reçoit aucune frame. Le problème vient alors
du navigateur, pas de l'app : afficher la page ou passer en headless.

`save` couvre les 750 ms de la sauvegarde automatique. Recharger avant la fin
de l'écriture perd le dernier changement ; `whenIdle()` avant un rechargement
évite une fausse régression de persistance.

Sans réseau, les tuiles d'un fond tuilé ne finissent jamais : `whenIdle()`
renvoie alors `waitingOn: ['maplibre']` au bout de `timeoutMs`.

### `state({ stores })`

Un état compact (environ 1 Ko pour un exemple) :

- `project` : identifiant, nom, version du schéma, `dirty` ;
- `ui` : étape, outil ouvert, modale de création, jeu et visualisation
  sélectionnés ;
- `render` : le moteur que `resolveMapRenderEngine` choisit (`engine`) et
  celui qui tourne (`activeEngine`), le style de fond, le fond de référence ;
- `datasets` : nom, table, lignes selon les métadonnées (`rows`) et selon la
  table filtrée (`tableRows`), colonnes, géométrie, et pour un jeu joint le
  fond, la colonne et les statistiques de `computeJoinStats` ;
- `visualizations` : type, état, mode de chaque figuré actif avec ses
  colonnes, et pour chaque figuré en classes la méthode, les bornes et les
  effectifs que le moteur a calculés (`classes`).

`state({ stores: true })` ajoute ce que les sérialiseurs de la sauvegarde
produisent (`persistenceRegistry.serializeAll()`, environ 14 Ko pour un
exemple) ; `state({ stores: ['visualization', 'legend'] })` n'en garde que
certains. Comparer ces stores avant et après un rechargement vérifie la
persistance.

`state()` renvoie des noms de colonnes et des comptes, jamais de valeurs de
lignes. Les stores sérialisés, en revanche, contiennent des valeurs (textes de
la page, entités ignorées d'une jointure) : on travaille sur les jeux de
`tests-datasets/` et les exemples, pas sur des données d'utilisateurs.

### `errors()`

Les erreurs et avertissements depuis le chargement de la page :

| `source`       | Ce qui est relevé                                                          |
| -------------- | -------------------------------------------------------------------------- |
| `console`      | `console.error` et `console.warn` : le logger de Khartis, Svelte, Deck.gl… |
| `notification` | les notifications d'erreur et d'avertissement montrées à l'utilisateur     |
| `window`       | les erreurs non rattrapées                                                 |
| `promise`      | les rejets de promesse non gérés                                           |

Chaque entrée a un `id` croissant : filtrer sur l'`id` relevé avant une action
donne ce qu'elle a produit. Des entrées identiques et consécutives n'en font
qu'une, avec `repeat`. Le journal vit dans la page : un rechargement le vide,
y compris quand l'app recharge d'elle-même après un échec de restauration
(`?restoreFallback=`).

### `perf()`

Les durées des phases que Khartis mesure (`PERF_PHASE` : import, analyse des
colonnes, sauvegarde, restauration, jointure…), lues dans la timeline du
navigateur : `[{ phase, at, ms }]`, `at` comptant depuis le chargement.

## Préparer et agir

Une action attend que l'app soit au repos, agit, puis attend de nouveau le
repos : elle ne court pas contre le travail de l'app (la restauration du
dernier projet après un chargement) et l'agent n'a pas à appeler
`whenIdle()` lui-même. Elle renvoie le rapport de `whenIdle()`, plus
`moduleVersion` et ce qu'elle a créé (`projectId`, `datasetIds`,
`visualizationId`). Une entrée invalide rejette la promesse avec les valeurs
attendues.

| Appel                                         | Effet                                                   | Ce que l'interface appelle aussi                                                                                     |
| --------------------------------------------- | ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `loadProject(url \| File)`                    | ouvre un projet `.kh`                                   | `fetchProjectArchive` (lien `?kh=`), `importProject`, puis l'affichage d'« Ouvrir un projet »                        |
| `importFile(url \| File)`                     | crée un projet à partir d'un fichier ou d'un lien       | le panneau d'import (`loadOnlineFile`, `processFiles`), puis `createProjectFromPreparedFiles` (« Créer »)            |
| `pasteData(csv)`                              | crée un projet à partir d'un tableau collé (CSV ou TSV) | `processPastedData`, puis « Créer »                                                                                  |
| `joinToBasemap(datasetId, basemapId, column)` | joint un jeu à un fond du catalogue sur une colonne     | `openDatasetTab`, la colonne de l'étape Géolocalisation, puis `selectBasemapForJoin` (un clic sur une carte de fond) |
| `setBasemapStyle(style)`                      | change le style de fond, donc le moteur de rendu        | `applyBasemapStyle` : interrupteur, onglet de zone et carte de style du fond de référence                            |
| `createViz(type, datasetId)`                  | crée une visualisation et calcule ses classes           | `createVisualization`, `recomputeVisualizationClasses`                                                               |
| `updateViz(id, patch)`                        | règle une visualisation                                 | `updateClassification`, `updateModes`, `updateSymbols`, `updateVisualization`, puis le recalcul des classes          |
| `goToStep(step)`                              | affiche une étape, pour cliquer ensuite                 | `openStep`, comme la barre d'étapes                                                                                  |

- **Liens.** Un chemin relatif se lit depuis la page : `/examples/<nom>.kh`
  (les exemples de « Essayer avec un exemple ») et
  `/tests-datasets/<format>/<fichier>` (servi par `pnpm dev` seulement).
- **Import.** `importFile` et `pasteData` vident d'abord le panneau d'import,
  puis créent un nouveau projet comme la modale d'accueil. L'étape Données
  géolocalise et joint ensuite le jeu comme pour un utilisateur ; l'action
  attend la fin de cette jointure.
- **Jointure.** `joinToBasemap` refait les gestes de l'étape Données :
  l'onglet du jeu, la colonne qui nomme les entités, puis la carte du fond.
  Chaque geste attend le repos avant le suivant, car l'étape y réagit à
  l'écran comme pour un utilisateur. `basemapId` est l'identifiant d'un fond
  du catalogue (`france-commune-2025-high`, `monde-countries-2024-medium`… ;
  la liste est dans `static/basemaps/all-basemaps-metadata.json`). La
  qualification se lit ensuite dans `state().datasets[].join.stats`.
- **Fond.** `blank-white` (fond blanc, moteur Deck.gl orthographique) ou un
  style tuilé, qui passe à MapLibre : `monde-couleurs`,
  `monde-niveaux-de-gris`, `monde-satellite`, `france-couleurs`,
  `france-niveaux-de-gris`, `france-satellite`. Le panneau n'affiche
  l'interrupteur, avec un fond du catalogue, que si le fond tuilé est déjà
  actif ; l'association existe pourtant dans l'interface (activer le fond
  tuilé, puis choisir le fond du catalogue), et l'API y mène directement.
- **Visualisation.** `type` vaut `choropleth`, `proportional`, `categorical`
  ou `bivariate`. Le panneau Visualisations calcule les classes de ce qu'il
  montre : l'API les calcule aussitôt, quelle que soit l'étape affichée.
- **Réglage.** `patch` reprend la forme de la configuration de la
  visualisation, que `state({ stores: ['visualization'] })` donne en entier.
  `classification`, `modes` et `symbols` passent par leurs méthodes du store ;
  tout autre champ va à `updateVisualization`, qui le remplace en entier :
  pour changer la colonne d'une choroplèthe, passer
  `{ polygon: { ...polygon, valueColumn: 'naissances' } }`, pas
  `{ polygon: { valueColumn: 'naissances' } }`. Les classes sont ensuite
  recalculées avec le moteur, comme le panneau le fait pour la visualisation
  qu'il montre. Le nombre de classes demandé est `numClasses`, comme dans le
  panneau ; `classes`, le nombre que le moteur a gardé, est refusé seul.
- **Étape.** `data`, `visualizations` ou `styling`.

```bash
agent-browser --session ma-verif eval --stdin <<'EOF'
(async () => {
  const api = window.__khartis;
  await api.loadProject('/examples/participation-europeennes-2019-2024.kh');
  const [viz] = (await api.state()).visualizations;
  const report = await api.updateViz(viz.id, {
    classification: { method: 'quantiles', numClasses: 4 }
  });
  return JSON.stringify({ report, classes: (await api.state()).visualizations[0].classes });
})()
EOF
```

## Garde de build

Le plugin `verify-no-agent-api` de `vite.config.ts` relit `build/` une fois le
site écrit et fait échouer le build si un fichier contient
`khartis-agent-api`, la marque de l'API. Pour le vérifier, remplacer
`import.meta.env.DEV` par `import.meta.env.DEV || true` dans
`src/hooks.client.ts`, lancer `pnpm build` : il échoue en nommant le fichier
fautif. Remettre la condition, puis supprimer `build/`.
