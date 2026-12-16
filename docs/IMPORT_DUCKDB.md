# Import, DuckDB et Arrow

Le chemin d'une donnée, de la source utilisateur jusqu'à la table Arrow
consommée par le rendu. À lire avant d'ajouter un format, une transformation ou
une opération de données.

```text
fichier, URL ou texte collé
  → validation et détection
  → lecture DuckDB (ou processeur spécialisé)
  → table DuckDB
  → analyse, jointure, filtres, transformations
  → Arrow avec métadonnées GeoArrow
  → rendu Deck.gl ou export
```

DuckDB WASM est une base analytique en mémoire, exécutée dans un Web Worker.
Ses tables ne sont pas la persistance : à la réouverture, elles sont recréées à
partir des fichiers source ([Persistance et archives](PERSISTANCE_ET_ARCHIVES.md)).

## Démarrage du moteur

`duckDBOrchestrator.initialize()` appelle `initDuckDB()`, qui mutualise
l'initialisation entre tous les appelants :

1. sélection du bundle WASM (`eh` ou `mvp`) et création du Worker ;
2. connexion avec `maximumThreads: 1`, limite mémoire, cache d'objets et sans
   répertoire temporaire ;
3. chargement de l'extension `spatial` et préchauffage des CRS ;
4. chargement des macros SQL : classification, analyse, jointure, recherche,
   simplification, densité.

| Réglage                                      | Valeur                                                                   |
| -------------------------------------------- | ------------------------------------------------------------------------ |
| Timeouts d'instanciation et d'initialisation | 180 s                                                                    |
| Limite mémoire                               | `navigator.deviceMemory` × 0,5 Gio, plafonnée à 3 Gio ; 2 Gio si inconnu |
| Répertoire temporaire                        | aucun : au-delà de la limite, la requête échoue en « Out of Memory »     |

DuckDB WASM ne relit pas les blocs qu'il déverse sur disque (« Corrupt
temporary file ») : une table déversée est perdue pour la session, et la
requête suivante qui la lit échoue. Sans répertoire temporaire, dépasser la
limite lève une erreur de mémoire propre et les tables existantes restent
lisibles.

Les extensions sont servies depuis `/duckdb-extensions`, où `pnpm install` les
dépose. `ensureExtension` (`core/extensions.ts`) charge chacune une seule fois
par moteur : `spatial` au démarrage, `json` à la première lecture JSON. Si
`spatial` ne se charge pas au démarrage, un avertissement est affiché, et la
première lecture géographique retente le chargement. En cas d'échec de
l'initialisation, le Worker est terminé pour qu'une nouvelle tentative reparte
de zéro.

## Points d'entrée

| API                                                        | Usage                                               |
| ---------------------------------------------------------- | --------------------------------------------------- |
| `dataPipeline.processUploadedFile()`                       | parcours principal : création de projet et reprise  |
| `dataPipeline.processFile()`                               | lecture DuckDB directe d'un fichier local           |
| `dataPipeline.processPastedData()`                         | texte tabulaire collé                               |
| `dataPipeline.processZipFile()` / `processRemoteZipFile()` | archives ZIP, locales ou distantes                  |
| `dataPipeline.processRemoteFile(url)`                      | téléchargement d'une URL puis pipeline générique    |
| `dataPipeline.processGeoPackageFile()`                     | GeoPackage déposé à la création : un jeu par couche |

`duckDBOrchestrator` est le point d'entrée des opérations de données.
`Duck.query()` est la façade SQL bas niveau : une mutation faite par ce biais
doit invalider elle-même les caches concernés (voir plus bas).

## Formats

`readFileIntoTable` choisit le lecteur d'après l'extension du fichier :
`read_csv` pour les tableaux, `read_xlsx` (extension `excel`) pour les
classeurs `.xlsx`, `read_parquet` pour Parquet et GeoParquet, l'extension
`sqlite` pour GeoPackage, `ST_Read` pour les autres formats
géographiques. GPX passe par son lecteur JavaScript dédié (`gpx-processor.ts`).

| Format                | Comportement                                                                                                                                                                                                                                                                                                                                                                                                               |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| CSV, TSV, texte collé | détection du séparateur, de l'en-tête et du format numérique avant `read_csv` ; un fichier qui n'est pas en UTF-8 est transcodé depuis Windows-1252 avant la relecture, car `ignore_errors` de DuckDB WASM écarte chaque ligne invalide ; les lignes que ce dernier repli écarte encore sont relevées par `store_rejects` et signalées par un avertissement qui nomme le fichier et reste affiché tant que sa table existe |
| Classeur `.xlsx`      | un onglet par jeu de données, lu en texte par `read_xlsx` puis typé colonne par colonne (voir ci-dessous) ; `.xls`, `.xlsm`, `.xlsb`, `.ods` et les fichiers chiffrés sont refusés avec un message qui invite à enregistrer en `.xlsx`                                                                                                                                                                                     |
| GeoJSON               | lecture géospatiale ; un `.json` qui n'est pas du GeoJSON est lu comme tableau                                                                                                                                                                                                                                                                                                                                             |
| Shapefile             | `.shx` et `.dbf` obligatoires, en pratique transportés dans un ZIP                                                                                                                                                                                                                                                                                                                                                         |
| GeoPackage            | lu comme base SQLite par `sqlite_query`, géométrie décodée en SQL et étiquetée de son code EPSG (voir ci-dessous) ; à la création, chaque couche spatiale devient un jeu de données, comme les fichiers d'un ZIP                                                                                                                                                                                                           |
| Parquet, GeoParquet   | `read_parquet`, normalisation spatiale si les métadonnées `geo` sont présentes                                                                                                                                                                                                                                                                                                                                             |
| GPX                   | lecteur JavaScript dédié                                                                                                                                                                                                                                                                                                                                                                                                   |
| KML, KMZ              | lecture géospatiale générique, sans processeur enregistré                                                                                                                                                                                                                                                                                                                                                                  |
| ZIP                   | un ou plusieurs jeux de données par archive                                                                                                                                                                                                                                                                                                                                                                                |

Après lecture, la colonne géométrique s'appelle toujours `geom`. `ST_Read` et
`read_parquet` gardent le nom de la source (`geometry` chez GDAL et
GeoPandas) ; `normalizeGeometryColumnName()` le renomme, parce que les couches
dérivées, la simplification et le rendu du fond lisent `geom`.

`ST_Read` ne lit pas un GeoPackage dans DuckDB WASM : le pilote GDAL diffuse
les entités depuis un thread dès que le fichier n'a pas de table
`gpkg_ogr_contents` (fichiers IGN, ArcGIS, FME…) ou que ses `fid` ne vont pas
de 1 à N (entités supprimées), et le moteur n'a pas de threads. Le lecteur
GeoPackage (`duckdb/io/geopackage-reader.ts`) attache donc le fichier en
lecture seule avec l'extension `sqlite`. Les attributs viennent du parcours de
la table attachée, qui garde les types déclarés ; la géométrie vient de
`sqlite_query`, débarrassée de son en-tête GeoPackage avant `ST_GeomFromWKB`,
et rejoint les attributs par la clé primaire. La colonne est étiquetée du code
EPSG de `gpkg_spatial_ref_sys` : les coordonnées restent dans la projection
d'origine. L'extension refuse un fichier dont elle ne peut lire le `-journal` :
ces annexes sont enregistrées vides.

### Noms de colonnes

Les en-têtes d'un CSV, d'un TSV ou d'un texte collé sont normalisés par
`read_csv` (`normalize_names=true`) : minuscules, sans accents, espaces
remplacés par `_`, ponctuation retirée. « Part des 80 ans et plus (%) » devient
`part_des_80_ans_et_plus`, « Département » devient `departement`. DuckDB
préfixe aussi d'un `_` un mot réservé ou un nom qui commence par un chiffre
(`year`, `2020`) ; `restoreNormalizedColumnNames` retire ce préfixe quand le nom
sans `_` ne double pas une autre colonne.

Cette normalisation est voulue depuis l'arrivée de DuckDB dans l'import : des
noms simples évitent des problèmes dans le code, et c'est une bonne pratique
que d'autres formats imposent d'eux-mêmes en limitant les caractères ou la
longueur des noms (le shapefile, par exemple).

`read_xlsx` n'a pas cette option : un classeur garde le texte de ses en-têtes,
aussi varié que dans un CSV (« Libellé commune », « Date maj »). Un même
tableau n'a donc pas les mêmes noms de colonnes selon qu'il arrive en CSV ou en
`.xlsx`.
Cette différence est conservée : les projets enregistrés désignent leurs
colonnes par ces noms (visualisations, colonne géographique, colonnes GPS,
transformations, filtres) et relisent leurs fichiers à l'ouverture ; changer
la règle d'un format demanderait une migration du schéma de projet.

### Classeurs Excel

L'extension `excel` ne sait ni lister les onglets ni trouver la table d'une
feuille : elle lit une plage, prend l'en-tête sur la première ligne et type
chaque colonne d'après la première ligne de données. Les classeurs publiés
(Insee, Drees, ONU, OMS, Eurostat…) mettent un titre au-dessus du tableau, des
notes au-dessous, des marqueurs (`..`, `n.d.`, `—`) dans les colonnes de
nombres et des codes à zéro initial : une lecture directe y rend des données
fausses sans erreur. Le lecteur procède donc en quatre temps.

1. `xlsx-workbook.ts` lit `xl/workbook.xml` et ses relations avec `fflate`,
   sans décompresser les feuilles : noms, visibilité, système de dates 1904, et
   taille de chaque feuille. L'onglet ouvert par défaut est le plus gros onglet
   visible. Un conteneur OLE (`.xls` ou fichier chiffré) est refusé dès ses
   premiers octets.
2. `queryXlsxPreview` lit les 50 premières lignes en texte, dépivotées en
   cellules non vides. La plage s'arrête à la colonne `ZZ` et ne s'étend à
   `XFD` que si une cellule touche ce bord : les 16 384 colonnes coûtent près
   d'une seconde. La dernière ligne vient d'un comptage sans plage, car
   `<dimension>` est souvent faux (`A1`, ou `A1:JN1048576`).
3. `detectXlsxTable` (fonction pure) trouve l'en-tête : la ligne de texte la
   plus remplie parmi les lignes denses qui précèdent la première ligne de
   valeurs (une année plausible n'est pas une valeur). Une ligne d'unités ou de
   codes de variables sous l'en-tête est sautée. Un nom répété sous un en-tête
   de groupe prend ce groupe en préfixe.
4. `buildXlsxTable` lit la plage en texte, vide les marqueurs de valeur absente
   et les erreurs Excel, retire les notes qui suivent la dernière ligne pleine
   (après une ligne vide, ou seules en première colonne), puis type chaque
   colonne d'après toutes ses valeurs : un zéro initial garde le texte, une
   colonne de dates Excel devient `DATE` ou `TIMESTAMP` depuis le numéro de
   série. Les marqueurs propres aux tableaux statistiques
   (`XLSX_NUMERIC_MISSING_MARKERS`) ne comptent comme absents que dans une
   colonne dont toutes les autres valeurs sont des nombres.

Les tests de seuil des colonnes passent par `list_contains` et un `UNPIVOT`
groupé : une liste `IN (…)` répétée sur 300 colonnes coûte plus de 10 s au
planificateur. Le choix de l'onglet et de la ligne d'en-tête
(`spreadsheetOptions`) est enregistré sur le fichier source et sur le jeu de
données, et l'outil « Options du classeur » de l'étape Données relit le fichier
avec un autre choix. Les noms de colonnes gardent le texte de l'en-tête (voir
[Noms de colonnes](#noms-de-colonnes)).

Limites connues : un code enregistré comme nombre avec un format `00000` perd
son zéro, car le lecteur ne voit pas les styles ; une formule sans valeur en
cache est vide ; un en-tête réparti sur plusieurs lignes (annexes OMS) ne
donne de nom qu'à la colonne qui porte le libellé.

Le validateur de l'interface contrôle extensions, tailles, groupes Shapefile et
schéma d'URL (`http`/`https`). Appelé directement, le processeur distant
télécharge la réponse entière avec un timeout, sans ces contrôles : toute
nouvelle entrée réseau définit ses propres limites.

## Reconnaissance des dates

Le renifleur de `read_csv` type une colonne en `DATE` ou `TIMESTAMP` dans les
cas simples, mais il l'abandonne en `VARCHAR` dès qu'une seule valeur est
invalide (« 2021-02-30 », « 0000-00-00 », « inconnu »). Il ne reconnaît ni
l'année-mois (« 2020-01 », « 01/2020 ») ni la date-heure à la française, et
il perd même `jj/mm/aaaa` sur certains fichiers.

Après chaque import CSV, géographique ou JSON, `promoteImportedTextDates()`
(`duckdb/io/text-dates.ts`) reprend les colonnes restées `VARCHAR` :

- un échantillon de 1 000 valeurs non vides désigne le premier format de
  `TEXT_DATE_FORMATS` qui les lit toutes (le jour avant le mois pour
  « 01/02/2020 ») ;
- une passe sur la colonne entière vérifie qu'aucune valeur n'échappe à ce
  format ;
- la colonne est alors convertie en `DATE`, ou en `TIMESTAMP` si le format
  porte une heure, et une année-mois devient le 1er du mois.

Une colonne dont une seule valeur sort du format reste du texte : la
reconnaissance ne vide jamais une cellule. L'année seule reste un nombre.

Le forçage manuel « → date » (`changeColumnType`) prend le format qui lit le
plus de valeurs, puis l'année seule (1er janvier), et signale les valeurs
qu'il a dû vider. Le jeu `tests-datasets/csv/dates-departements-formats.csv`
couvre ces cas.

## Tables et identifiant de ligne

Un import produit une table nommée et un `DuckDBDataset`. Analyse de colonnes,
détection géographique, jointure, filtres, géolocalisation GPS, calculs et
classifications travaillent ensuite sur cette table.

Toute opération qui reconstruit une table conserve la colonne `__id` : elle
relie lignes, corrections, filtres et interactions de rendu.

Les macros SQL portent la logique métier (classification, normalisation et
similarité de jointure, simplification, densité). On les appelle par le service
qui porte leur contrat, jamais directement depuis un composant.

## Arrow et GeoArrow

Une table spatiale est exportée de DuckDB en Arrow, puis annotée :

- la métadonnée de schéma `geo` décrit la colonne géométrique, son encodage et
  son CRS ;
- l'encodage normal est `geoarrow.wkb`, avec un repli GeoJSON textuel ;
- le CRS est conservé s'il est connu, WGS 84 sinon ;
- la `bbox` `[-180, -90, 180, 90]` est une valeur fixe, pas l'emprise réelle du
  jeu de données.

Une reprojection de données tente `ST_Transform` dans DuckDB, puis `proj4` si
les deux CRS sont pris en charge. Elle est distincte de la projection de rendu
([Fonds et projections](FONDS_PROJECTIONS.md)).

## Caches et mutations

| Niveau                 | Contenu                                                        | Invalidation                                         |
| ---------------------- | -------------------------------------------------------------- | ---------------------------------------------------- |
| Métadonnées DuckDB     | description, nombre de lignes, analyse de colonnes             | `Duck.mutate()` ou `markTableMutated()`              |
| Table Arrow du dataset | référence Arrow conservée dans l'état du dataset               | recréation ou mutation de la table ou de ses filtres |
| Jointure               | tables Arrow jointes, cache de similarité, gradings (LRU de 4) | mutation, correction de jointure                     |
| Rendu                  | caches indexés par identité de table et de projection          | nouvelle référence Arrow ou nouvelle projection      |

Toute instruction qui modifie une table non temporaire passe par
`Duck.mutate(tables, sql)`, qui appelle `markTableMutated` pour chaque table
nommée, même si l'instruction échoue en cours de route. Chaque cache dérivé
s'abonne à `registerTableMutationCallback` : analyse, recherche, tableau,
GPS, densité, construction en arrière-plan, et l'orchestrateur pour la table
Arrow du dataset, les tables jointes et la similarité de jointure. Aucun
appelant n'invalide à la main. Une finalisation de jointure passe
`preserveJoinSimilarity`, puisqu'elle laisse les valeurs source intactes.

Le grading de jointure (joint / à vérifier / non unique / non reconnu) est
matérialisé dans des tables dérivées, **clés sur le cache de similarité** qui
les a produites : invalider ce cache fait tomber les gradings. Des appels
concurrents partagent un même calcul.
`getJoinTerritoryStatuses` relit ce grading avec la table finalisée pour donner
un statut à chaque entité du fond (joint, à vérifier, répété, sans donnée) :
c'est la carte de contrôle de l'étape Données. Comme le panneau de jointure,
elle ne lit que les lignes que les filtres du tableau laissent passer ; la
finalisation, elle, couvre toute la table.

Une correction manuelle (une valeur non reconnue associée à une entité, une
suggestion remplacée) ne réécrit pas la colonne source : `applyJoinCorrections`
la garde par colonne et le cache de similarité la lit comme une correspondance
exacte vers l'entité choisie, à la place des correspondances calculées. Grading,
finalisation et statuts la suivent donc, et le tableau garde ses valeurs
d'origine. Le projet enregistre ces corrections dans `joinCorrections` (valeur
d'origine → valeur du fond), réappliquées à l'ouverture.

La jointure à un fond et la jointure d'enrichissement (un tableau joint à un
fichier géographique) passent par ce même moteur (`join-ops.ts`). Elles ne
diffèrent que par leur **cible** (`JoinTarget`) : la table `basemap_attributes`
pour le catalogue, ou une table de même forme construite à partir de la colonne
choisie du fichier géographique (`prepareTableJoinTarget`), reconstruite à
chaque changement de colonne. L'enrichissement ne réécrit jamais le tableau
source : corrections et exclusions s'appliquent à la construction de la table
enrichie (`createEnrichedTable`).

Après une DDL qui ajoute des colonnes, une lecture Arrow en streaming peut
renvoyer ces colonnes à `NULL`. Jointures, GPS et lecture directe se font donc
sans streaming (`skipStreaming`) ; ne pas « optimiser » ce choix sans test de schéma
et de rendu.

## Phase fuzzy de la jointure

Les valeurs sans correspondance exacte sont comparées en Jaro-Winkler aux noms
distincts des fonds candidats : le coût est le produit des deux. Il est borné
par un budget en paires (`MAX_FUZZY_AUTO_PAIRS`) plutôt que par un nombre de
candidats, ce qui garde une durée stable quand le catalogue grandit.
`FUZZY_PAIRS_PER_MS` estime la durée affichée ; ce n'est qu'un ordre de
grandeur.

- Le **classement des fonds** est toujours calculé, sur un échantillon borné
  (`MAX_FUZZY_RANKING_SAMPLE`) : Khartis désigne le bon fond même quand aucune
  valeur n'est écrite exactement.
- Les **suggestions par valeur** sont tout-ou-rien : au-delà du budget, elles
  sont proposées à la demande, avec l'estimation de durée.
- Cette passe à la demande **ne s'annule pas** : DuckDB WASM est mono-thread et
  `cancelPendingQuery` ne rejette qu'à la fin du calcul. Ne pas proposer de
  bouton Annuler sur ce chemin.

Une entité « à vérifier » est **jointe** : la finalisation applique le
rapprochement retenu et la catégorie ne bloque jamais la validation. Elle existe
par transparence et ne reçoit donc que des rapprochements de haute confiance :

- pas de phase fuzzy sur une colonne de codes (macro `is_code_column`) : un
  code sans correspondance exacte est « non reconnu » ;
- une cible déjà jointe exactement n'est plus proposée ; une valeur sans
  candidat disponible est « non reconnue ».

## Limites

| Limite             | Valeur                                                                       |
| ------------------ | ---------------------------------------------------------------------------- |
| Taille par fichier | voir [Persistance et archives](PERSISTANCE_ET_ARCHIVES.md#quotas-et-tailles) |
| Lignes importées   | avertissement à 250 000, maximum 1 000 000 (`IMPORT_ROW_LIMITS`)             |
| Parquet            | volume estimé avant lecture (`assertParquetVolumeBeforeRead`)                |
| ZIP de données     | 500 Mio décompressés au total                                                |

Le plafond ZIP est vérifié avant décompression, mais sur les tailles
**déclarées** par l'archive, après lecture du fichier entier en mémoire. Une
archive non fiable reste potentiellement coûteuse.

Les expressions SQL saisies dans les opérations de colonnes sont validées par
une frontière dédiée ; ce n'est pas une permission d'exécuter du SQL libre
depuis un composant.

## Ajouter un format

1. Choisir le chemin : lecteur DuckDB générique ou processeur enregistré.
2. Ajouter détection, limites de taille et validation de contenu à l'entrée.
3. Produire une table avec son nom, `__id` et les métadonnées attendues par
   `DuckDBDataset`.
4. Pour un format spatial, normaliser géométrie et CRS, puis vérifier le
   contrat GeoArrow.
5. Invalider les caches après toute mutation.
6. S'assurer que le fichier source est conservé comme asset, sans quoi ni la
   reprise ni l'export `.kh` ne fonctionnent.
7. Tester lecture, erreurs, reprise et rendu, avec un jeu de données dans
   `tests-datasets/`.

## Tests de référence

- `tests/pipeline/remote-processor.test.ts`, `tests/pipeline/validators.test.ts`
- `tests/duckdb/` (dont `xlsx-reader.test.ts` sur `tests-datasets/xlsx/`)
- `src/lib/features/duckdb/duck.svelte.test.ts`
- `src/lib/features/duckdb/orchestrator/orchestrator-joined-arrow-cache.svelte.test.ts`
