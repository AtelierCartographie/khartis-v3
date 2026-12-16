# Discrétisation et couleurs

La chaîne qui transforme une variable en classes, puis en couleurs, motifs et
légende. C'est le domaine le plus chargé en décisions cartographiques : une
borne mal calculée ou une palette mal choisie change la lecture de la carte
sans lever d'erreur.

Le rendu des primitives est décrit dans
[Rendu cartographique](RENDU_CARTOGRAPHIQUE.md), les macros SQL dans
[Import et DuckDB](IMPORT_DUCKDB.md).

## Points d'entrée

Chemins relatifs à `src/lib/features/`.

| Fichier                                        | Rôle                                                            |
| ---------------------------------------------- | --------------------------------------------------------------- |
| `duckdb/macros/breaks.ts`                      | macros de discrétisation et d'arrondi                           |
| `commons/services/classification.service.ts`   | appel des macros, arrondi, effectifs, génération des couleurs   |
| `commons/utils/discretization.utils.ts`        | contrat de nombre de classes et notes affichées                 |
| `commons/components/palette-popover/`          | familles de palettes, aperçu, sélection                         |
| `commons/services/color-suggestion.service.ts` | couleurs proposées par rôle (contour, absence de données, mer…) |
| `commons/services/pattern-palette.service.ts`  | motifs associés aux classes                                     |
| `step-toolbar/tools/color-blindness/`          | simulation des troubles de la vision des couleurs               |
| `visualization-tab/components/discretization/` | panneau, modale et histogramme                                  |

Le calcul des bornes vit dans DuckDB : `calculateBreaks()` appelle une macro et
lit son résultat. Une nouvelle méthode s'ajoute par une macro et une entrée
dans `mapMethodToMacro()`, jamais par une boucle JavaScript.

## Méthodes

| Méthode (`ClassificationMethod`) | Macro          | Contrainte                                                        |
| -------------------------------- | -------------- | ----------------------------------------------------------------- |
| `kmeans` (seuils naturels)       | `kmeans`       | —                                                                 |
| `quantiles`                      | `quantile`     | —                                                                 |
| `equal_interval`                 | `equi_width`   | —                                                                 |
| `q6`                             | `q6`           | 6 classes, bornes aux centiles 5 / 27,5 / 50 / 72,5 / 95          |
| `nested_means`                   | `nested_means` | 2, 4, 8 ou 16 classes                                             |
| `head_tail`                      | `headtail2`    | nombre de classes déterminé par la série                          |
| `manual`                         | —              | bornes saisies par l'utilisateur, jamais recalculées ni arrondies |
| `calendar` (pas calendaire)      | —              | colonne `DATE` ou `TIMESTAMP` seulement, voir ci-dessous          |

`suggestClassificationDefaults()` propose une méthode selon l'asymétrie de la
série : `head_tail` à partir de 3, `quantiles` à partir de 1,5 en valeur
absolue, sinon la méthode courante. Le nombre de classes est plafonné à
max(2, lignes / 3). L'utilisateur reste libre de ce choix.

## Dates : pas calendaire, k-means, quantiles ou bornes manuelles

Une colonne `DATE`, `TIMESTAMP` ou `TIMESTAMPTZ` se classe par pas calendaire,
par k-means, par quantiles ou par bornes manuelles ; une colonne numérique ne se classe jamais
par pas calendaire. `computeClassificationBreaks()` lit le type DuckDB de la
colonne (`isTemporalColumn()`) et impose la méthode, quel que soit l'appelant
(panneau, suggestion, rafraîchissement, exemple). K-means est aussi la méthode
par défaut de tous les préréglages : sur une date, il n'est retenu que si la
classification porte déjà un résultat daté (`calendarStep`), sinon la date
part en pas calendaire.

- **Calcul.** `calculateCalendarBreaks()` lit `epoch_ms(colonne)` dans DuckDB
  (min, max, précision, effectifs). Le choix et l'alignement du pas sont des
  fonctions pures de `commons/utils/calendar-breaks.utils.ts`, en UTC (ce
  n'est que de l'arithmétique sur deux nombres, la lecture des données reste
  dans DuckDB) : jour, semaine
  ISO (lundi), mois, 2 mois, trimestre, semestre, puis 1, 2, 5, 10, 20, 25,
  50, 100… ans. Les seuils tombent sur le premier jour d'une période (années
  multiples du pas, trimestres en janvier, avril, juillet et octobre).
- **Classes.** Elles sont semi-ouvertes, `[début, début suivant[`.
  `roundedMin` est le minimum ramené au début de sa période, `roundedMax` la
  première limite après le maximum (exclue).
- **Choix du pas.** Il n'y a pas de mode automatique : `calendarStep` est le
  pas courant, gardé tant qu'il donne entre 2 et 12 classes. Sans pas, ou
  quand le pas ne convient plus (filtre, nouvelle colonne), le pas retenu est
  le plus fin qui donne au plus le nombre de classes stocké ; recalculer avec
  le nombre obtenu redonne le même pas. Le panneau ne propose que les pas qui
  donnent de 2 à 12 classes, jusqu'au premier qui n'en donne plus que 2.
- **Bornes manuelles.** `calculateCalendarBreakCounts()` compte les classes
  de seuils saisis. La granularité commune des seuils (tous au 1er janvier →
  année, tous au 1er du mois → mois, sinon jour) devient `calendarStep` : elle
  fixe les bornes extérieures et les libellés. `parseCalendarBoundary()` relit
  les saisies (« 1975 », « 04/1975 », « 12/04/1975 », « avr. 1975 »…).
- **Précision.** La même requête lit l'unité la plus grossière commune à
  toutes les dates (`calendarPrecision`) : toutes au 1er janvier → année,
  toutes au 1er du mois → mois (une colonne année-mois importée), sinon jour.
  Aucun pas, aucun accrochage plus fin que cette précision n'est proposé : des
  semaines sur des mois couperaient des classes vides. Elle n'est pas
  persistée, elle se relit à chaque calcul.
- **K-means et quantiles.** `calculateDateDataBreaks()` lance la macro sur
  `epoch_ms(colonne)::DOUBLE`, puis `snapBreaksToCalendar()` ramène chaque
  seuil au repère calendaire le plus proche. L'accrochage part deux crans sous
  le pas qu'aurait le pas calendaire pour ce nombre de classes (une série sur
  70 ans accroche aux 10 ans, une série sur un an aux 2 mois) et descend
  jusqu'au premier pas qui garde tous les seuils distincts : une classe ne se
  perd que si deux seuils tombent le même jour, et la note de fusion l'annonce.
  `calendarStep` reçoit la granularité des seuils, comme en manuel. Après
  accrochage, les quantiles ne sont plus tout à fait égaux en effectifs.
- **Date pivot.** `breakpointValue` porte une date (epoch ms) et rend la palette
  divergente, avec un sens propre à chaque méthode :
  - pas calendaire : les périodes sont comptées depuis la pivot
    (`buildCalendarBreaks(…, anchor)`), qui est donc toujours un seuil ; un mois
    compté depuis le 31 garde le dernier jour des mois courts. Le pas fixe le
    nombre de classes de chaque côté, le curseur de position est inactif ;
  - k-means et quantiles : chaque côté est classé à part, comme pour un
    nombre, avec le nombre de classes du curseur ;
  - manuel : la pivot ne fait que répartir les couleurs, comme pour un nombre
    (une classe qui la contient passe du côté supérieur).
    Les seuils sont libellés à leur propre précision : dans une série en années,
    une pivot au 10 mai s'affiche « 10 mai 1981 » et les classes voisines au jour.
- **Unités.** Bornes, `min` et `max` sont en millisecondes epoch : c'est
  l'unité que reçoit le rendu, qui décode la date Arrow sans `useDate`.
- **Légende.** La même que pour les nombres (barre horizontale ou verticale,
  liste), avec des seuils formatés à la granularité du pas
  (`formatCalendarBoundary()`) : « 1950 », « avr. 2020 », « 12 avr. 2020 ».
  Les listes de pastilles libellent chaque classe par sa période, fin incluse
  (`formatCalendarClassLabel()`) : « 1950–1969 », « janv.–mars 2021 ».
- **Suggestions.** Une date a un score sémiologique fixe et passe toujours
  derrière les taux. Quand le jeu contient une date assez étalée pour être
  classée, `suggestVisualizations()` lui réserve une suggestion (une place
  libre, sinon la dernière, jamais la première). Elle est classée en couleur
  (aplats, symboles, lignes, textes), jamais en taille.
- **Hors périmètre.** Pas de taille proportionnelle sur une date : il faudrait
  d'abord une durée (ancienneté), qui est une variable de rapport.

La reconnaissance des dates à l'import est décrite dans
[Import DuckDB](IMPORT_DUCKDB.md).

## Nombre de classes

Trois nombres coexistent ; les confondre est l'erreur la plus fréquente du
domaine :

- **demandé** : le réglage de l'utilisateur, normalisé par
  `resolveRequestedClassCount()` (Q6 → 6, moyennes emboîtées → puissance de 2
  la plus proche) ;
- **naturel** (`naturalClassCount`) : celui que la méthode détermine seule —
  aujourd'hui, seulement head/tail ;
- **obtenu** : les classes réellement construites, après élimination des
  bornes dupliquées ou hors intervalle.

Si la série a au plus autant de valeurs distinctes que de classes demandées,
`calculateBreaks()` retombe à max(2, valeurs distinctes − 1), puis à la
puissance de 2 inférieure pour les moyennes emboîtées.

Head/tail est demandé **en entier** à la macro (au moins 12 paliers), puis
tronqué par le service ; sinon son nombre naturel ne serait plus observable et
l'interface ne pourrait pas expliquer pourquoi elle n'en propose que trois.

`resolveDiscretizationNote()` signale à l'utilisateur tout écart :

| Note              | Sens                                                   |
| ----------------- | ------------------------------------------------------ |
| `q6-unavailable`  | Q6 n'a pas pu produire ses 6 classes                   |
| `head-tail-limit` | la série porte moins de 3 paliers naturels             |
| `merged-breaks`   | des bornes ont fusionné : moins de classes que demandé |
| `empty-classes`   | des classes ne contiennent aucune valeur               |

**Invariant :** tout écart entre demandé et obtenu produit une note. Faire
disparaître une note sans supprimer sa cause est une régression, même si la
carte paraît correcte.

## Arrondi

Deux macros, deux rôles : `round_thresholds` arrondit les **bornes de classe**,
`round_bounds` les **bornes d'échelle** affichées.

- **Bornes de classe.** L'arrondi ne doit jamais changer l'affectation d'une
  entité. Les classes étant de la forme `[a, b[`, une borne s'arrondit entre
  ses deux valeurs observées voisines, dans un intervalle ouvert en bas et
  fermé en haut : elle peut tomber sur la valeur du dessus, jamais sur celle
  du dessous, qui passerait dans la classe supérieure. L'intervalle s'arrête
  aussi à mi-chemin des bornes voisines. Une borne égale à une valeur observée
  (quantiles, Q6) s'arrondit donc vers le bas, jusqu'à la valeur précédente
  exclue. Sans arrondi possible, la borne reste
  telle quelle. Si les bornes arrondies sont moins nombreuses que les bornes
  d'origine, `roundBreaks()` rejette l'arrondi, garde les bornes brutes et
  journalise un avertissement.
- **Bornes d'échelle.** `roundedMin` et `roundedMax` (dans `BreaksResult`, puis
  `ClassificationConfig`) servent à l'affichage de la légende, jamais à
  l'affectation. `roundBounds()` garde le minimum arrondi tant qu'il reste sous
  la première borne de classe (et le maximum au-dessus de la dernière) ; sinon,
  il garde la valeur brute. L'arrondi peut donc resserrer légèrement l'échelle,
  sans empiéter sur une classe.

## Point de rupture et palettes divergentes

`detectDivergingBreakpoint()` propose zéro comme pivot seulement si la série
contient des valeurs négatives et positives. Tout autre pivot (moyenne, seuil
réglementaire) est choisi par l'utilisateur.

Avec un pivot, les bornes sont calculées en deux passes, sous le pivot et
au-dessus, puis réunies. `breakpointLowerClassCount` retient le nombre de
classes sous le pivot, pour que légende et palette se répartissent comme la
carte.

`computeDivergingSplit()` répartit la palette selon la position réelle des
bornes : les classes dont la borne haute est inférieure ou égale au pivot sont
du côté inférieur, les autres du côté supérieur, éventuellement de façon
asymétrique. Une palette divergente n'a pas de classe centrale : le pivot est
une borne, et la transition entre les deux teintes tombe sur lui. Seul un pivot
fini rend la palette divergente (`isDivergingBreakpoint()`) ; sinon elle reste
séquentielle.

## Palettes

Les couleurs sont produites par `@ateliercartographie/ok-palette`, en OKLCH,
pour des paliers perceptuellement réguliers. `generateColorsForBreaks()`
appelle `sequential()` ou `divergentSequential()`, puis `resolvePalette()` pour
la sortie WebGL.

Chaque couleur est contrainte au gamut sRGB (option `gamut` d'ok-palette, `srgb`
par défaut) : la chroma est plafonnée classe par classe au maximum affichable
pour sa clarté et sa teinte, qui restent inchangées. Le navigateur n'a donc
plus rien à écrêter, et l'écart perceptuel entre classes survit à l'affichage.
Les gamuts CMJN (`cmyk-coated`, `cmyk-uncoated`) existent dans la bibliothèque
mais ne sont pas exposés dans Khartis.

Quatre types (`PALETTE_TYPE`) : `sequential`, `diverging`, `qualitative` et
`pattern`. Le type suit la nature de la variable : une palette qualitative sur
une variable ordonnée détruit l'ordre que la carte doit montrer.

Les familles sont déclarées dans `palette-popover/palette.constants.ts` :
monochromes, bicolores, sépia, niveaux de gris, vif, pastel, et une famille
`colorblind` pour chacun des trois types de couleur. Les jeux adaptés aux
troubles de la vision viennent de Bang Wong (_Nature Methods_ 8, 441, 2011) et
Paul Tol (SRON EPS-TN-09-002), dans `colorblind-palette.constants.ts`. Le noir
de Wong est écarté : il écraserait les autres catégories.

`color-suggestion.service.ts` ne produit pas de palette mais des couleurs
rapides par rôle (contour, absence de données, texte, limite, territoire, mer…),
calculées au besoin par rapport à une couleur de référence : un contour doit
contraster avec son remplissage, un fond rester neutre.

## Motifs

Les trames viennent de `@ateliercartographie/motif.js`. Elles forment un type
de palette (`pattern`) et marquent aussi l'absence de données. Sur la carte,
elles passent par une texture (`map/layers/pattern-texture.ts`) ; dans les
aperçus et la légende, par des `defs` SVG.

La taille d'un motif est la part de la tuile qu'il couvre : c'est elle qui
ordonne une palette de motifs (`sequentialPatterns`), comme la clarté ordonne
une palette de couleurs.

Avec un pivot, `resolveClassPatterns()` reçoit la répartition et produit une
rampe par côté, qui grandit en s'éloignant du pivot. La taille porte l'ordre,
la couleur porte seulement le côté : chaque côté prend une teinte fixe
(`PatternPaletteConfig.divergingColors`, sinon `DEFAULT_DIVERGING_COLORS`),
que le contraste ne change pas. Quatre formes sont proposées, et l'angle choisi
par l'utilisateur reste réglable, le côté inférieur gardant l'écart qui oppose
les deux côtés :

| Forme       | Sous le pivot              | Au-dessus    |
| ----------- | -------------------------- | ------------ |
| Ligne       | ligne à α + 90°            | ligne à α    |
| Quadrillage | quadrillage à α            | ligne à α    |
| Triangle    | triangle à α + 180°        | triangle à α |
| Plus        | plus à α + 45° (une croix) | plus à α     |

Une croix est un plus tourné de 45° ; les autres formes retombent sur la ligne.
La taille plafonne à 43 % pour le triangle et le plus
(`DIVERGING_PATTERN_MAX_SIZE`) : au-delà, la forme touche ses voisines, la part
peinte ne vaut plus la taille et la rampe perd son ordre.

## Simulation des troubles de la vision

`color-blindness.filter.ts` fournit des matrices `feColorMatrix` pour huit
profils : protanopie, deutéranopie, tritanopie et leurs formes atténuées,
achromatopsie et achromatomalie. C'est un filtre d'affichage pour relire une
carte avant publication : il s'applique à toute la page (carte, légende,
annotations, collection de cartes) et ne change ni la classification ni
l'export, qui retire le filtre le temps de la capture. Le
profil choisi est enregistré dans les réglages d'interface du projet.

## Persistance

`ClassificationConfig` (`commons/stores/visualization.types.ts`) est enregistré
dans le projet et l'archive `.kh` : méthode, nombre de classes, bornes et
effectifs, bornes d'échelle, couleurs résolues, identifiant de palette,
inversion, libellés, pivot et répartition, motif, déclinaison catégorielle,
pas calendaire ou granularité des bornes manuelles (`calendarStep`, champ
optionnel sans montée de schéma).

Les couleurs sont **stockées résolues** : une carte rouverte garde les couleurs
avec lesquelles elle a été faite, même si une famille de palettes évolue.
Modifier cette structure est un changement de format : voir
[Compatibilité du format projet](PROJECT_FORMAT_COMPATIBILITY.md).

## Étendre et tester

- Nouvelle méthode : une macro dans `breaks.ts`, une entrée dans
  `mapMethodToMacro()` et, si elle a une contrainte, dans
  `resolveRequestedClassCount()`. Si son nombre de classes dépend de la série,
  elle renseigne `naturalClassCount` et produit une note.
- Arrondi : tester une série où l'arrondi fusionnerait des bornes ; le résultat
  attendu est le rejet de l'arrondi, pas une classe en moins.
- Palette : vérifier à l'écran, à l'export, puis en simulation.
- Tests : macros dans `tests/duckdb/macros-breaks.test.ts` ; contrat de classes
  dans `tests/pipeline/discretization-utils.test.ts` et
  `tests/pipeline/classification.service.test.ts`.

## Diagnostic

| Symptôme                                        | Piste                                                                           |
| ----------------------------------------------- | ------------------------------------------------------------------------------- |
| Moins de classes que demandé, sans explication  | la note a-t-elle été produite et affichée ? (`resolveDiscretizationNote()`)     |
| Q6 ne donne pas 6 classes                       | série trop peu variée ou concentrée ; `isQ6ContractHonoured()` doit le signaler |
| Légende et carte n'ont pas les mêmes bornes     | `roundedMin` / `roundedMax` utilisés pour affecter au lieu d'afficher           |
| Palette divergente décalée par rapport au pivot | `computeDivergingSplit()` et `breakpointLowerClassCount`                        |
| Bornes peu lisibles après un changement mineur  | l'arrondi a sans doute été rejeté : chercher l'avertissement dans le journal    |
