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
agent-browser --session ma-verif wait --fn "window.__khartis"
agent-browser --session ma-verif eval "window.__khartis.whenIdle()"
```

L'API s'installe juste après le chargement de la page : `wait --fn` attend
qu'elle existe avant le premier appel. `eval` attend la promesse qu'on lui
renvoie et affiche sa valeur, mais refuse `await` au premier niveau : pour
enchaîner plusieurs appels, les écrire dans une fonction `async` (voir les
recettes).

`src/hooks.client.ts` installe l'API dans le hook `init`, derrière
`import.meta.env.DEV`. SvelteKit attend ce hook avant de charger le layout
racine : le journal d'erreurs surveille la console avant que Deck.gl et
luma.gl en gardent leur propre référence, et voit donc leurs erreurs. Le code
qui atteint les stores ne se charge qu'au premier appel, une fois l'app
démarrée : l'API ne change pas l'ordre dans lequel les modules de l'app
s'exécutent.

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
`{ idle: false, waitingOn: [...], ms }` au lieu d'attendre sans fin. Un délai
qui n'est pas un nombre de millisecondes positif ou nul est refusé : `NaN`
n'expirerait jamais.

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

Un état compact (environ 3 Ko pour un exemple) :

- `project` : identifiant, nom, version du schéma, `dirty` ;
- `ui` : étape, outil ouvert, modale de création, jeu et visualisation
  sélectionnés ;
- `render` : le moteur que `resolveMapRenderEngine` choisit (`engine`) et
  celui qui tourne (`activeEngine`), le style de fond, le fond de référence,
  la projection telle que l'outil Projection la nomme (`projection.name`, et
  `projection.id`, l'identifiant que `setProjection` prend, `null` quand le
  fond du catalogue impose la sienne), et les couches que Deck.gl a reçues sur
  la carte principale (`layers` : identifiant, classe Deck.gl, visibilité) ;
- `layers` : les lignes du panneau Calques, de l'avant vers l'arrière
  (identifiant, nom, `viz-primitive` ou `basemap-aux`, visibilité, et
  `movable` à `false` pour un groupe du fond tuilé, que le panneau ne laisse
  pas glisser) ;
- `datasets` : nom, table, lignes selon les métadonnées (`rows`) et selon la
  table filtrée (`tableRows`), colonnes telles que le tableau de données les
  montre (sans `__id` ni la géométrie que Khartis ajoute), géométrie, et pour
  un jeu joint le fond, la colonne et les statistiques de `computeJoinStats`.
  `join` vaut `null` tant qu'aucune jointure n'est finalisée, par exemple sur
  une colonne dont aucune valeur ne correspond au fond ;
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
attendues, avant que l'app n'agisse ou n'affiche une notification.

Les actions s'exécutent l'une après l'autre : le panneau d'import et le projet
courant sont partagés, donc une action lancée avant la fin de la précédente
l'attend. Deux `pasteData` lancés ensemble créent bien deux projets.

| Appel                                         | Effet                                                   | Ce que l'interface appelle aussi                                                                                     |
| --------------------------------------------- | ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `loadProject(url \| File)`                    | ouvre un projet `.kh`                                   | `fetchProjectArchive` (lien `?kh=`), `importProject`, puis l'affichage d'« Ouvrir un projet »                        |
| `importFile(url \| File)`                     | crée un projet à partir d'un fichier ou d'un lien       | le panneau d'import (`loadOnlineFile`, `processFiles`), puis `createProjectFromPreparedFiles` (« Créer »)            |
| `pasteData(csv)`                              | crée un projet à partir d'un tableau collé (CSV ou TSV) | `processPastedData`, puis « Créer »                                                                                  |
| `joinToBasemap(datasetId, basemapId, column)` | joint un jeu à un fond du catalogue sur une colonne     | `openDatasetTab`, la colonne de l'étape Géolocalisation, puis `selectBasemapForJoin` (un clic sur une carte de fond) |
| `setBasemapStyle(style)`                      | change le style de fond, donc le moteur de rendu        | `applyBasemapStyle` : interrupteur, onglet de zone et carte de style du fond de référence, s'ils sont proposés       |
| `createViz(type, datasetId)`                  | crée une visualisation et calcule ses classes           | `createVisualization`, `recomputeVisualizationClasses`                                                               |
| `updateViz(id, patch)`                        | règle une visualisation                                 | `updateClassification`, `updateModes`, `updateSymbols`, `updateVisualization`, puis le recalcul des classes          |
| `goToStep(step)`                              | affiche une étape, pour cliquer ensuite                 | `openStep`, comme la barre d'étapes                                                                                  |
| `setProjection(projection)`                   | change la projection                                    | l'outil Projection : « Autres projections » sous Deck.gl, les cartes Web Mercator et globe sous MapLibre             |
| `setLayerVisibility(id, visible)`             | affiche ou masque une ligne du panneau Calques          | `toggleLayerVisibility`, l'œil de la ligne                                                                           |
| `moveLayer(id, index)`                        | déplace une ligne du panneau Calques                    | `reorderLayers`, le glisser-déposer du panneau                                                                       |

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
  `france-niveaux-de-gris`, `france-satellite`. L'étape Habillage ne propose
  le fond de référence qu'à un projet sans fond du catalogue, ou une fois un
  fond tuilé actif : un fond du catalogue garde ses propres couches. Comme
  elle, `setBasemapStyle` refuse un style tuilé sur un projet au fond du
  catalogue (cinq des huit exemples) ; il n'y a pas de bascule de moteur à
  vérifier là où l'utilisateur ne peut pas la faire.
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
  panneau ; `classes`, le nombre que le moteur a gardé, est refusé seul, de
  même qu'une méthode inconnue ou un nombre qui n'est pas entier. Le moteur
  peut garder moins de classes que demandé (pas plus que de valeurs) : le
  nombre retenu se lit dans `state().visualizations[].classes`.
- **Étape.** `data`, `visualizations` ou `styling`.
- **Projection.** Sous Deck.gl, une projection du catalogue « Autres
  projections », filtrée comme l'outil la filtre pour la carte affichée
  (`equal-earth`, `natural-earth`, `robinson`… ; un refus donne la liste).
  Sous MapLibre, `mercator`, ou `globe` dans la zone monde seulement, comme
  les cartes de l'outil. Les suggestions classées et les projections
  composites (encarts) restent dans l'interface.
- **Calques.** Les identifiants viennent de `state().layers`. `moveLayer`
  compte les positions depuis l'avant (0) et refuse un groupe du fond tuilé,
  qui n'a pas de poignée dans le panneau.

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

## WebMCP

Quand le navigateur propose WebMCP (`document.modelContext`, brouillon du
groupe communautaire Web Machine Learning du W3C), l'API y déclare aussi ses
appels comme outils, avec leur description et le schéma de leurs paramètres.
Le Chrome qu'agent-browser lance l'active par défaut ; Chrome l'offre sinon
derrière le drapeau `chrome://flags/#enable-webmcp-testing`.

| Outil                  | Appel                | Lecture seule |
| ---------------------- | -------------------- | ------------- |
| `when_idle`            | `whenIdle`           | oui           |
| `read_state`           | `state`              | oui           |
| `read_errors`          | `errors`             | oui           |
| `read_perf`            | `perf`               | oui           |
| `load_project`         | `loadProject`        | non           |
| `import_file`          | `importFile`         | non           |
| `paste_data`           | `pasteData`          | non           |
| `join_to_basemap`      | `joinToBasemap`      | non           |
| `set_basemap_style`    | `setBasemapStyle`    | non           |
| `create_visualization` | `createViz`          | non           |
| `update_visualization` | `updateViz`          | non           |
| `go_to_step`           | `goToStep`           | non           |
| `set_projection`       | `setProjection`      | non           |
| `set_layer_visibility` | `setLayerVisibility` | non           |
| `move_layer`           | `moveLayer`          | non           |

```bash
agent-browser --session ma-verif webmcp list --json
agent-browser --session ma-verif webmcp invoke load_project --params '{"url":"/examples/participation-europeennes-2019-2024.kh"}'
agent-browser --session ma-verif webmcp invoke read_state --params '{"stores":["visualization"]}'
```

Chaque outil appelle la méthode de `window.__khartis` du même nom : les deux
surfaces ne peuvent pas diverger. Un outil renvoie `{ ok: true, data }`, ou
`{ ok: false, error }` avec le message de l'API (les valeurs admises d'un style
ou d'un type, par exemple) au lieu d'une erreur opaque. Les paramètres sont des
objets JSON : un fichier local passe par `window.__khartis` (un `File`), pas
par WebMCP. Chrome ne vérifie pas les paramètres au regard du schéma : un
paramètre manquant, d'un autre type ou en trop arrive tel quel, et c'est l'API
qui le refuse.

Les outils sont déclarés tous ensemble ou pas du tout, comme Chrome le
conseille, et retirés puis déclarés de nouveau à chaque rechargement à chaud.
C'est une ébauche de ce que pourrait être une API WebMCP publique de Khartis,
pas cette API : celle-ci demanderait l'accord de l'utilisateur, un indicateur
d'agent connecté, des outils qui ne transmettent aucune valeur des données et
des messages traduits.

## Garde de build

Le plugin `verify-no-agent-api` de `vite.config.ts` relit `build/` une fois le
site écrit et fait échouer le build si un fichier contient
`khartis-agent-api`, la marque de l'API. Pour le vérifier, remplacer
`import.meta.env.DEV` par `import.meta.env.DEV || true` dans
`src/hooks.client.ts`, lancer `pnpm build` : il échoue en nommant le fichier
fautif. Remettre la condition, puis supprimer `build/`.

## Recettes

Les trois scénarios de la note de conception, préparés par l'API. Chacun se
lance dans une session agent-browser neuve, sur `pnpm dev`.

### Classification

Un CSV de communes, joint au fond des communes, en choroplèthe, puis un
changement de méthode (environ 9 secondes pour les 34 953 communes) :

```bash
agent-browser --session classif open http://localhost:5176/
agent-browser --session classif wait --fn "window.__khartis"
agent-browser --session classif eval --stdin <<'JS'
(async () => {
  const api = window.__khartis;
  await api.importFile('/tests-datasets/csv/naissances-par-commune-departement-et-region-2018.csv');
  const [dataset] = (await api.state()).datasets;
  await api.joinToBasemap(dataset.id, 'france-commune-2025-high', 'code_insee_commune');
  const { visualizationId } = await api.createViz('choropleth', dataset.id);
  await api.updateViz(visualizationId, { classification: { method: 'quantiles', numClasses: 5 } });
  const state = await api.state();
  return JSON.stringify({
    join: state.datasets[0].join.stats,
    classes: state.visualizations.find((viz) => viz.id === visualizationId).classes
  });
})()
JS
```

Les bornes (`breaks`) et les effectifs par classe (`counts`) se vérifient en
JSON ; la légende, sur une capture de `.page-container`. La choroplèthe classe
la première colonne numérique du jeu, ici `code_region_2016`, comme le fait
l'app ; « Réglage » ci-dessus montre comment en changer.

### Moteur de rendu

Un exemple à symboles proportionnels placé par coordonnées, donc sans fond du
catalogue, dessiné par les deux moteurs :

```bash
agent-browser --session moteur open http://localhost:5176/
agent-browser --session moteur wait --fn "window.__khartis"
agent-browser --session moteur eval "window.__khartis.loadProject('/examples/etablissements-scolaires-brest-2026.kh')"
agent-browser --session moteur screenshot .page-container /tmp/khartis-maplibre.png
agent-browser --session moteur eval "window.__khartis.setBasemapStyle('blank-white')"
agent-browser --session moteur eval "window.__khartis.state().then((state) => state.render)"
agent-browser --session moteur screenshot .page-container /tmp/khartis-deck.png
```

`render.activeEngine` passe de `maplibre-interleaved` à `deck-orthographic`, et
`setBasemapStyle('france-couleurs')` ramène MapLibre. Une couche absente d'un
seul moteur se lit dans `state().render.layers` : la même couche de points y
figure sous les deux moteurs, suffixée `-mercator` sous MapLibre. Les captures
servent à juger le dessin lui-même.

### Persistance

Un réglage, un rechargement, puis la comparaison des stores enregistrés. Le
journal `sessionStorage` survit au rechargement :

```bash
agent-browser --session persist open http://localhost:5176/
agent-browser --session persist wait --fn "window.__khartis"
agent-browser --session persist eval --stdin <<'JS'
(async () => {
  const api = window.__khartis;
  await api.loadProject('/examples/participation-europeennes-2019-2024.kh');
  const [viz] = (await api.state()).visualizations;
  await api.updateViz(viz.id, {
    dataFilters: [{ id: 'f1', column: 'taux_variation', operator: 'gte', value: '0' }]
  });
  const { stores } = await api.state({ stores: true });
  sessionStorage.setItem('before', JSON.stringify(stores));
})()
JS
agent-browser --session persist reload
agent-browser --session persist wait --fn "window.__khartis"
agent-browser --session persist eval --stdin <<'JS'
(async () => {
  const api = window.__khartis;
  await api.whenIdle();
  const before = JSON.parse(sessionStorage.getItem('before'));
  const { stores: after } = await api.state({ stores: true });
  const differences = [];
  const compare = (a, b, path) => {
    if (JSON.stringify(a) === JSON.stringify(b)) return;
    if (a && b && typeof a === 'object' && typeof b === 'object') {
      for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
        compare(a[key], b[key], `${path}.${key}`);
      }
      return;
    }
    differences.push({ path, before: a, after: b });
  };
  compare(before, after, 'stores');
  return JSON.stringify(differences.slice(0, 10));
})()
JS
```

Sans défaut, la liste est vide : tous les stores reviennent à l'identique.
Avec un défaut planté qui oublie les filtres de visualisation à la
restauration, elle désigne `stores.visualization.visualizations.0.dataFilters.0`.

## Tester l'API elle-même

Après une modification de `src/lib/features/agent-api/` ou d'une fonction
qu'elle appelle :

1. `pnpm check`, `pnpm lint`.
2. Sur `pnpm dev`, dans une session agent-browser : `window.__khartis.kind`
   vaut `khartis-agent-api` et `moduleVersion` vaut 1 après un chargement.
3. Chaque recette ci-dessus aboutit, sans nouvelle entrée dans `errors()`.
4. Sur l'exemple de Brest, `setBasemapStyle('blank-white')` puis
   `setBasemapStyle('france-couleurs')` ne répondent qu'une fois
   `state().render.activeEngine` sur le moteur attendu, et une capture prise
   aussitôt montre la carte complète. Sur un exemple au fond du catalogue, un
   style tuilé est refusé.
5. Modifier un fichier de `agent-api/` : `moduleVersion` augmente sans que la
   page se recharge.
6. La garde de build, comme décrit ci-dessus.

Pour mesurer le gain, la note de conception propose de comparer la méthode
actuelle (tout par l'interface) et cette méthode sur les trois recettes, avec
un défaut planté dans chacune, en sessions neuves, deux fois chacune : tokens,
durée, appels d'outils, captures, et défaut trouvé ou non.

## Limites connues

- **Un journal par page.** `errors()` repart de zéro à chaque chargement,
  y compris quand l'app se recharge elle-même après un échec de restauration.
- **Une fusion de premier niveau.** Hors `classification`, `modes` et
  `symbols`, un champ passé à `updateViz` remplace celui de la visualisation.
- **Pas d'export.** La note de conception prévoit `exportMap(format)` pour
  une version suivante, selon le résultat de la mesure du gain décrite plus
  haut ; d'ici là, les exports se vérifient par l'interface.
- **Les couches de premier niveau.** `state().render.layers` liste les couches
  que Deck.gl reçoit, pas leurs sous-couches ni les couches propres au style
  MapLibre (tuiles, étiquettes du fond) : ce qui en dépend se juge sur une
  capture.
- **WebGL 2.** Sans lui, le moteur orthographique dessine un canevas de repli
  sans instance Deck.gl, et `whenIdle()` attend `deck` jusqu'à `timeoutMs`.

## Questions ouvertes

Reprises de la note de conception, avec ce que la mise en œuvre a appris :

- Exposer l'API sur la préprod, derrière un drapeau ? La garde de build devra
  alors distinguer les deux builds.
- Un lanceur de scénarios qui produit un rapport JSON ? Les recettes tiennent
  déjà en quelques appels ; `AGENTS.md` exclut une suite de bout en bout
  committée.
- Où ranger les projets de référence propres aux tests :
  `tests-datasets/projects/` ou un dossier dédié ?
- Faut-il un schéma de projet stable pour ces fichiers, sachant qu'une montée
  de schéma les migrera comme les autres ?
