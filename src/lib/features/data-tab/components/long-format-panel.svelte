<script lang="ts">
  import { untrack } from 'svelte';
  import {
    InlineNotification,
    Select,
    SelectItem,
    TextInput
  } from 'carbon-components-svelte';
  import { Checkmark, TrashCan } from 'carbon-icons-svelte';
  import Button from '$lib/features/commons/components/button-native.svelte';
  import ExpandableSection from '$lib/features/commons/components/expandable-section.svelte';
  import { datasetsStore } from '$lib/features/commons/stores/datasets.store.svelte';
  import { visualizationStore } from '$lib/features/commons/stores/visualization.store.svelte';
  import { detectGeoColumns } from '$lib/features/commons/services/geo-detection.service';
  import {
    type CarbonValueEvent,
    readCarbonStringValue
  } from '$lib/features/commons/utils/carbon-events.utils';
  import { formatValue } from '$lib/features/commons/utils/format.utils';
  import { LogCategory, logger } from '$lib/features/commons/utils/logger';
  import { sqlNamePart } from '$lib/features/commons/utils/sql.utils';
  import type {
    LongFormatEntityNames,
    LongFormatModality,
    LongFormatSelection,
    LongFormatSlicePreview
  } from '$lib/features/duckdb';
  import { duckDBOrchestrator } from '$lib/features/duckdb/orchestrator/orchestrator.svelte';
  import * as m from '$lib/paraglide/messages';
  import {
    detectMetadataColumns,
    type LongFormatColumnRole,
    toLongFormatRoles
  } from '../services/long-format-roles';
  import {
    type LongFormatAddition,
    longFormatStore
  } from '../stores/long-format.store.svelte';

  interface Props {
    datasetId: string;
    tableName: string;
    onTableChanged: () => Promise<void> | void;
  }

  let { datasetId, tableName, onTableChanged }: Props = $props();

  const NULL_KEY = '__kh_null__';
  const ALL_KEY = '__kh_all__';
  const NEW_COLUMN_PREFIX = '__kh_new_';
  const PREVIEW_ROWS = 3;
  const MAX_SHOWN_NEW = 5;
  const NO_METADATA = '__kh_none__';
  const MAX_SERIES_VARIABLES = 60;
  const SAMPLE_ROWS = 5;
  const TOTAL_CODES = ['_T', '_Z', 'TOTAL', 'T', 'ALL', 'TOT'];

  const ROLE_ORDER: LongFormatColumnRole[] = [
    'entity',
    'entityLabel',
    'level',
    'dimension',
    'value',
    'constant',
    'attribute'
  ];

  const ROLE_TEXT: Record<
    LongFormatColumnRole,
    { label: () => string; help: () => string }
  > = {
    entity: {
      label: m.long_format_role_entity,
      help: m.long_format_role_entity_help
    },
    entityLabel: {
      label: m.long_format_role_entity_label,
      help: m.long_format_role_entity_label_help
    },
    level: {
      label: m.long_format_role_level,
      help: m.long_format_role_level_help
    },
    dimension: {
      label: m.long_format_role_dimension,
      help: m.long_format_role_dimension_help
    },
    value: {
      label: m.long_format_role_value,
      help: m.long_format_role_value_help
    },
    constant: {
      label: m.long_format_role_constant,
      help: m.long_format_role_constant_help
    },
    attribute: {
      label: m.long_format_role_attribute,
      help: m.long_format_role_attribute_help
    }
  };

  const lf = $derived(longFormatStore.get(datasetId));
  const roles = $derived(lf ? toLongFormatRoles(lf.roles) : null);
  const labels = $derived(lf?.labels ?? { variables: {}, modalities: {} });
  const isReshaped = $derived(lf?.status === 'reshaped');

  const orderedColumns = $derived(
    lf
      ? Object.keys(lf.roles).sort(
          (a, b) =>
            ROLE_ORDER.indexOf(lf.roles[a]) - ROLE_ORDER.indexOf(lf.roles[b])
        )
      : []
  );
  const presentRoles = $derived(
    ROLE_ORDER.filter((role) => Object.values(lf?.roles ?? {}).includes(role))
  );
  const labelColumn = $derived(
    orderedColumns.find((column) => lf?.roles[column] === 'entityLabel') ?? null
  );

  const existingColumns = $derived(
    new Set(
      (
        datasetsStore.datasets.find((d) => d.id === datasetId)?.columns ?? []
      ).map((c) => c.name)
    )
  );

  function variableLabel(column: string): string {
    return labels.variables[column] ?? column;
  }

  // INSEE Melodi labels files do not describe GEO_OBJECT codes.
  const INSEE_LEVEL_LABELS: Record<string, () => string> = {
    COM: m.long_format_level_com,
    ARM: m.long_format_level_arm,
    ARR: m.long_format_level_arr,
    DEP: m.long_format_level_dep,
    REG: m.long_format_level_reg,
    EPCI: m.long_format_level_epci,
    UU2020: m.long_format_level_uu2020,
    BV2022: m.long_format_level_bv2022,
    AAV2020: m.long_format_level_aav2020,
    ZE2020: m.long_format_level_ze2020,
    FRANCE: m.long_format_level_france
  };

  function modalityLabel(column: string, code: string | null): string {
    if (code === null) return m.long_format_missing_modality();
    const label = labels.modalities[column]?.[code];
    if (label) return label;
    if (column === roles?.level && Object.hasOwn(INSEE_LEVEL_LABELS, code)) {
      return INSEE_LEVEL_LABELS[code]();
    }
    return code;
  }

  function modalityOption(column: string, code: string | null): string {
    const label = modalityLabel(column, code);
    return code !== null && label !== code ? `${label} (${code})` : label;
  }

  let isProfiling = $state(false);
  let profileToken = 0;
  let isWorking = $state(false);
  let errorMessage = $state<string | null>(null);

  // ── Step 1: understand the table ──────────────────────────────────────

  $effect(() => {
    const current = lf;
    const currentRoles = roles;
    if (
      !current ||
      current.status !== 'detected' ||
      current.profile ||
      !currentRoles
    )
      return;
    let cancelled = false;
    const token = ++profileToken;
    isProfiling = true;
    duckDBOrchestrator
      .profileLongTable(tableName, currentRoles)
      .then((profile) => {
        if (!cancelled) longFormatStore.setProfile(datasetId, profile);
      })
      .catch((error: unknown) => {
        logger.warn('Long table profile failed', LogCategory.DATA, { error });
        if (!cancelled) errorMessage = m.long_format_profile_error();
      })
      .finally(() => {
        // Storing the profile reruns this effect, which cancels this run
        // before it settles: only a newer run may keep the spinner.
        if (token === profileToken) isProfiling = false;
      });
    return () => {
      cancelled = true;
    };
  });

  let sampleRows = $state<Record<string, unknown>[]>([]);

  $effect(() => {
    const currentRoles = roles;
    const level = lf?.level ?? null;
    const ready = lf?.status === 'detected' && lf.profile !== null;
    if (!currentRoles || !ready) return;
    let cancelled = false;
    duckDBOrchestrator
      .sampleLongFormatEntity(tableName, currentRoles, level, SAMPLE_ROWS)
      .then((rows) => {
        if (!cancelled) sampleRows = rows;
      })
      .catch((error: unknown) => {
        logger.warn('Long table sample failed', LogCategory.DATA, { error });
      });
    return () => {
      cancelled = true;
    };
  });

  const sampleEntity = $derived(
    roles && sampleRows.length > 0
      ? String(sampleRows[0][roles.entity] ?? '')
      : ''
  );

  function cellText(column: string, value: unknown): string {
    if (value === null || value === undefined) return '';
    const role = lf?.roles[column];
    if (role === 'value') return formatValue(value);
    if (role === 'dimension' || role === 'level') {
      return modalityLabel(column, String(value));
    }
    return String(value);
  }

  function handleRoleChange(column: string, event: CarbonValueEvent) {
    const role = readCarbonStringValue(event) as LongFormatColumnRole;
    if (lf?.roles[column] === role) return;
    errorMessage = null;
    longFormatStore.setRole(datasetId, column, role);
  }

  function handleLevelChange(event: CarbonValueEvent) {
    longFormatStore.setLevel(datasetId, readCarbonStringValue(event) || null);
  }

  const selectedLevel = $derived(
    lf?.profile?.levels.find((level) => level.value === lf.level) ?? null
  );

  // Labels files already in the project, such as INSEE's `_metadata.csv`.
  const metadataCandidates = $derived(
    datasetsStore.datasets
      .filter((dataset) => dataset.id !== datasetId && dataset.tableName)
      .map((dataset) => ({
        dataset,
        columns: detectMetadataColumns(dataset.columns.map((c) => c.name))
      }))
      .filter((candidate) => candidate.columns !== null)
  );

  async function applyMetadata(metadataDatasetId: string | null) {
    const candidate = metadataCandidates.find(
      (c) => c.dataset.id === metadataDatasetId
    );
    if (!candidate?.columns || !lf) {
      longFormatStore.setMetadata(datasetId, null, null, null);
      return;
    }
    const metadata = {
      tableName: candidate.dataset.tableName,
      ...candidate.columns
    };
    const codedColumns = Object.keys(lf.roles).filter(
      (column) => lf.roles[column] !== 'entity'
    );
    try {
      const read = await duckDBOrchestrator.readLongFormatLabels(
        metadata,
        codedColumns
      );
      longFormatStore.setMetadata(datasetId, metadataDatasetId, metadata, read);
    } catch (error) {
      logger.warn('Labels file could not be read', LogCategory.DATA, {
        error
      });
      errorMessage = m.long_format_metadata_error();
    }
  }

  // Offer the first labels file found, once.
  let metadataOffered = false;
  $effect(() => {
    const first = metadataCandidates[0];
    if (!first || metadataOffered || !lf || lf.metadataDatasetId) return;
    metadataOffered = true;
    untrack(() => void applyMetadata(first.dataset.id));
  });

  async function handleReshape() {
    if (!lf || !roles) return;
    isWorking = true;
    errorMessage = null;
    const sourceTableName = `${sqlNamePart(tableName)}__long_source`;
    const names: LongFormatEntityNames | null = labelColumn
      ? { kind: 'column', column: labelColumn }
      : lf.metadata
        ? {
            kind: 'metadata',
            metadata: lf.metadata,
            columnName: m.long_format_entity_name_column()
          }
        : null;
    try {
      await duckDBOrchestrator.createLongFormatEntityTable(
        tableName,
        sourceTableName,
        roles,
        lf.level,
        names
      );
      longFormatStore.setReshaped(datasetId, sourceTableName);
      datasetsStore.recordTransformation(
        datasetId,
        m.long_format_history_reshaped({ level: lf.level ?? '' })
      );
      await onTableChanged();
      const geoDetection = await detectGeoColumns(tableName);
      datasetsStore.updateDataset(datasetId, { geoDetection });
    } catch (error) {
      logger.error('Entity table creation failed', LogCategory.DATA, error);
      errorMessage = m.long_format_reshape_error();
    } finally {
      isWorking = false;
    }
  }

  // ── Step 2: compose the table ─────────────────────────────────────────

  interface Candidate {
    selection: LongFormatSelection;
    /** Answer of the series criterion; null for a single column. */
    answer: string | null;
    valid: boolean;
    /** Name of the column that already holds this figure. */
    presentAs: string | null;
  }

  let selection = $state<LongFormatSelection>({});
  let seriesDimension = $state<string | null>(null);
  let modalities = $state<Record<string, LongFormatModality[]>>({});
  let preview = $state<LongFormatSlicePreview | null>(null);
  let candidates = $state<Candidate[]>([]);
  let previewRows = $state<Record<string, unknown>[]>([]);
  let variableName = $state('');
  let nameEdited = $state(false);
  let lastAdded = $state<string | null>(null);
  let refreshToken = 0;

  function isTotal(code: string | null): boolean {
    return code !== null && TOTAL_CODES.includes(code.toUpperCase());
  }

  function pickDefault(options: LongFormatModality[]): string | null {
    const total = options.find((option) => isTotal(option.value));
    return (total ?? options[0])?.value ?? null;
  }

  function defaultName(current: LongFormatSelection, omit?: string): string {
    if (!roles) return '';
    const parts = roles.dimensions
      .filter((dimension) => dimension !== omit)
      .filter((dimension) => (modalities[dimension]?.length ?? 0) > 1)
      .filter((dimension) => !isTotal(current[dimension] ?? null))
      .map((dimension) => modalityLabel(dimension, current[dimension] ?? null));
    return parts.length > 0 ? parts.join(' · ') : variableLabel(roles.value);
  }

  function selectionKey(current: LongFormatSelection): string {
    return JSON.stringify(
      (roles?.dimensions ?? []).map((dimension) => current[dimension] ?? null)
    );
  }

  /** Additions whose columns are still in the table. */
  const additions = $derived(
    (lf?.additions ?? [])
      .map((addition) => ({
        ...addition,
        variables: addition.variables.filter((v) => existingColumns.has(v.name))
      }))
      .filter((addition) => addition.variables.length > 0)
  );
  const addedVariables = $derived(additions.flatMap((a) => a.variables));

  function candidateName(candidate: Candidate): string {
    if (candidate.presentAs) return candidate.presentAs;
    if (!seriesDimension) return variableName.trim() || defaultName(selection);
    return [
      modalityLabel(seriesDimension, candidate.answer),
      defaultName(candidate.selection, seriesDimension)
    ].join(' · ');
  }

  const newCandidates = $derived(
    candidates.filter((candidate) => candidate.valid && !candidate.presentAs)
  );
  const skippedCount = $derived(
    candidates.filter((candidate) => !candidate.valid).length
  );
  const presentCount = $derived(
    candidates.filter((candidate) => candidate.presentAs).length
  );

  async function refreshFrom(startIndex: number) {
    if (!lf?.sourceTableName || !roles) return;
    const token = ++refreshToken;
    const source = lf.sourceTableName;
    const series = seriesDimension;
    const next: LongFormatSelection = { ...selection };
    const nextModalities: Record<string, LongFormatModality[]> = {
      ...modalities
    };
    for (let index = startIndex; index < roles.dimensions.length; index++) {
      const dimension = roles.dimensions[index];
      const prior = Object.fromEntries(
        roles.dimensions
          .slice(0, index)
          .filter((d) => d !== series)
          .map((d) => [d, next[d] ?? null])
      );
      const options = await duckDBOrchestrator.listLongFormatModalities(
        source,
        roles,
        null,
        prior,
        dimension
      );
      if (token !== refreshToken) return;
      nextModalities[dimension] = options;
      if (dimension === series) continue;
      if (
        !(dimension in next) ||
        !options.some((o) => o.value === next[dimension])
      ) {
        next[dimension] = pickDefault(options);
      }
    }
    if (series) delete next[series];

    const present = new Map(
      addedVariables.map((v) => [selectionKey(v.selection), v.name])
    );
    const answers: (string | null)[] = series
      ? (nextModalities[series] ?? [])
          .slice(0, MAX_SERIES_VARIABLES)
          .map((o) => o.value)
      : [null];
    const nextCandidates: Candidate[] = [];
    let nextPreview: LongFormatSlicePreview | null = null;
    for (const answer of answers) {
      const sliced = series ? { ...next, [series]: answer } : { ...next };
      const check = await duckDBOrchestrator.previewLongFormatSlice(
        source,
        roles,
        null,
        sliced
      );
      if (token !== refreshToken) return;
      nextPreview ??= check;
      nextCandidates.push({
        selection: sliced,
        answer,
        valid: check.rows > 0 && check.rows === check.entities,
        presentAs: present.get(selectionKey(sliced)) ?? null
      });
    }

    const toPreview = nextCandidates.filter((c) => c.valid && !c.presentAs);
    const rows = await duckDBOrchestrator.previewLongFormatVariables(
      tableName,
      source,
      roles,
      toPreview.map((candidate, index) => ({
        name: `${NEW_COLUMN_PREFIX}${index}`,
        selection: candidate.selection
      })),
      PREVIEW_ROWS
    );
    if (token !== refreshToken) return;
    modalities = nextModalities;
    selection = next;
    preview = series ? null : nextPreview;
    candidates = nextCandidates;
    previewRows = rows;
    if (!nameEdited) variableName = series ? '' : defaultName(next);
  }

  // A primitive, so adding columns to the store does not reset the choice.
  const reshapedSource = $derived(
    lf?.status === 'reshaped' ? lf.sourceTableName : null
  );

  $effect(() => {
    if (!reshapedSource) return;
    untrack(() => {
      selection = {};
      seriesDimension = null;
      modalities = {};
      void refreshFrom(0);
    });
  });

  function handleModalityChange(
    index: number,
    dimension: string,
    event: CarbonValueEvent
  ) {
    if (!roles) return;
    const raw = readCarbonStringValue(event);
    lastAdded = null;
    if (raw === ALL_KEY) {
      if (seriesDimension === dimension) return;
      const previous = seriesDimension
        ? roles.dimensions.indexOf(seriesDimension)
        : index;
      seriesDimension = dimension;
      nameEdited = false;
      void refreshFrom(Math.min(previous, index));
      return;
    }
    const value = raw === NULL_KEY ? null : raw;
    if (seriesDimension !== dimension && selection[dimension] === value) return;
    if (seriesDimension === dimension) seriesDimension = null;
    selection = { ...selection, [dimension]: value };
    void refreshFrom(index + 1);
  }

  function uniqueName(name: string, taken: Set<string>): string {
    const base = name.trim() || 'variable';
    let candidate = base;
    let suffix = 2;
    while (taken.has(candidate)) candidate = `${base} (${suffix++})`;
    taken.add(candidate);
    return candidate;
  }

  async function handleAdd() {
    if (!lf?.sourceTableName || !roles || newCandidates.length === 0) return;
    const taken = new Set(existingColumns);
    const variables = newCandidates.map((candidate) => ({
      name: uniqueName(candidateName(candidate), taken),
      selection: candidate.selection
    }));
    isWorking = true;
    errorMessage = null;
    try {
      await duckDBOrchestrator.extractLongFormatVariables(
        tableName,
        lf.sourceTableName,
        roles,
        variables
      );
      const names = variables.map((variable) => variable.name);
      longFormatStore.addAddition(datasetId, variables, seriesDimension);
      datasetsStore.recordTransformation(
        datasetId,
        m.long_format_history_extracted({ names: names.join(', ') })
      );
      await onTableChanged();
      lastAdded =
        names.length === 1
          ? m.long_format_added_one({ name: names[0] })
          : m.long_format_added_many({ count: formatValue(names.length) });
      nameEdited = false;
      void refreshFrom(roles.dimensions.length);
    } catch (error) {
      logger.error('Variable extraction failed', LogCategory.DATA, error);
      errorMessage = m.long_format_extract_error();
    } finally {
      isWorking = false;
    }
  }

  let blockedRemoval = $state<string | null>(null);

  async function handleRemove(columns: string[]) {
    if (!roles || columns.length === 0) return;
    const used = columns.filter(
      (column) =>
        visualizationStore.getVisualizationsUsingColumn(datasetId, column)
          .length > 0
    );
    if (used.length > 0) {
      blockedRemoval = m.long_format_remove_used({ names: used.join(', ') });
      return;
    }
    blockedRemoval = null;
    isWorking = true;
    errorMessage = null;
    try {
      await duckDBOrchestrator.dropLongFormatVariables(tableName, columns);
      longFormatStore.removeColumns(datasetId, columns);
      datasetsStore.recordTransformation(
        datasetId,
        m.long_format_history_removed({ names: columns.join(', ') })
      );
      await onTableChanged();
      lastAdded = null;
      void refreshFrom(roles.dimensions.length);
    } catch (error) {
      logger.error('Removing added columns failed', LogCategory.DATA, error);
      errorMessage = m.long_format_remove_error();
    } finally {
      isWorking = false;
    }
  }

  // The table being built: place, name, columns added, then the new ones.
  const nameColumn = $derived(
    labelColumn ??
      (lf?.metadata && existingColumns.has(m.long_format_entity_name_column())
        ? m.long_format_entity_name_column()
        : null)
  );
  const shownNew = $derived(newCandidates.slice(0, MAX_SHOWN_NEW));
  const hiddenNewCount = $derived(newCandidates.length - shownNew.length);
  const remainingPlaces = $derived(
    Math.max(
      0,
      (selectedLevel?.entities ?? lf?.profile?.entityCount ?? 0) -
        previewRows.length
    )
  );

  function additionTitle(addition: LongFormatAddition): string {
    if (!addition.seriesDimension || addition.variables.length === 1) {
      return addition.variables[0]?.name ?? '';
    }
    return m.long_format_addition_series({
      count: formatValue(addition.variables.length),
      criterion: variableLabel(addition.seriesDimension)
    });
  }
</script>

{#snippet roleTag(role: LongFormatColumnRole)}
  <span class="role-tag role-{role}">{ROLE_TEXT[role].label()}</span>
{/snippet}

<div class="long-format-panel">
  {#if !lf}
    <p class="help-text">{m.long_format_not_detected()}</p>
  {:else}
    <ol class="steps">
      <li class="step" class:done={isReshaped}>
        <div class="step-header">
          <span class="step-number" aria-hidden="true">
            {#if isReshaped}<Checkmark size={16} />{:else}1{/if}
          </span>
          <h4 class="step-title">{m.long_format_step1_title()}</h4>
        </div>

        {#if isReshaped}
          <p class="summary">
            {m.long_format_step1_done({
              level: lf.level
                ? modalityLabel(roles?.level ?? '', lf.level)
                : '',
              count: formatValue(
                selectedLevel?.entities ?? lf.profile?.entityCount ?? 0
              )
            })}
          </p>
        {:else}
          <p class="explain">
            {#if sampleEntity && lf.profile}
              {m.long_format_explain({
                entity: sampleEntity,
                rows: formatValue(lf.profile.maxRowsPerEntity)
              })}
            {:else}
              {m.long_format_explain_generic()}
            {/if}
          </p>

          {#if sampleRows.length > 0}
            <div
              class="preview"
              role="region"
              aria-label={m.long_format_preview_label()}
            >
              <table>
                <thead>
                  <tr>
                    {#each orderedColumns as column (column)}
                      <th class="role-col role-{lf.roles[column]}">
                        {@render roleTag(lf.roles[column])}
                      </th>
                    {/each}
                  </tr>
                  <tr>
                    {#each orderedColumns as column (column)}
                      <th
                        class="column-head role-col role-{lf.roles[column]}"
                        title={column}
                      >
                        {variableLabel(column)}
                      </th>
                    {/each}
                  </tr>
                </thead>
                <tbody>
                  {#each sampleRows as row, index (index)}
                    <tr>
                      {#each orderedColumns as column (column)}
                        <td
                          class="role-col role-{lf.roles[column]}"
                          title={String(row[column] ?? '')}
                        >
                          {cellText(column, row[column])}
                        </td>
                      {/each}
                    </tr>
                  {/each}
                  <tr class="more">
                    <td colspan={orderedColumns.length}>
                      {m.long_format_preview_more({
                        count: formatValue(
                          Math.max(
                            0,
                            (lf.profile?.maxRowsPerEntity ?? 0) -
                              sampleRows.length
                          )
                        )
                      })}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>

            <dl class="legend">
              {#each presentRoles as role (role)}
                <div class="legend-item">
                  <dt>{@render roleTag(role)}</dt>
                  <dd>{ROLE_TEXT[role].help()}</dd>
                </div>
              {/each}
            </dl>
          {:else if isProfiling}
            <p class="help-text">{m.long_format_profiling()}</p>
          {/if}

          <ExpandableSection title={m.long_format_roles_fix()}>
            <div class="roles">
              {#each orderedColumns as column (column)}
                <div class="role-row">
                  <span class="column-name" title={column}>
                    <span class="swatch role-{lf.roles[column]}"></span>
                    {variableLabel(column)}
                  </span>
                  <Select
                    size="sm"
                    hideLabel
                    labelText={m.long_format_role_of({ column })}
                    selected={lf.roles[column]}
                    onchange={(event: CarbonValueEvent) =>
                      handleRoleChange(column, event)}
                  >
                    {#each ROLE_ORDER as role (role)}
                      <SelectItem value={role} text={ROLE_TEXT[role].label()} />
                    {/each}
                  </Select>
                </div>
              {/each}
            </div>
          </ExpandableSection>

          <div class="settings">
            <div class="field">
              <Select
                size="sm"
                labelText={m.long_format_metadata_label()}
                selected={lf.metadataDatasetId ?? NO_METADATA}
                onchange={(event: CarbonValueEvent) => {
                  const value = readCarbonStringValue(event);
                  void applyMetadata(value === NO_METADATA ? null : value);
                }}
              >
                <SelectItem
                  value={NO_METADATA}
                  text={m.long_format_metadata_none()}
                />
                {#each metadataCandidates as candidate (candidate.dataset.id)}
                  <SelectItem
                    value={candidate.dataset.id}
                    text={candidate.dataset.name}
                  />
                {/each}
              </Select>
              <p class="help-text">
                {metadataCandidates.length > 0
                  ? m.long_format_metadata_help()
                  : m.long_format_metadata_missing()}
              </p>
            </div>

            {#if lf.profile && lf.profile.levels.length > 0}
              {@const profile = lf.profile}
              <Select
                size="sm"
                labelText={m.long_format_level_label()}
                selected={lf.level ?? ''}
                onchange={handleLevelChange}
              >
                {#each profile.levels.slice(0, 100) as level (level.value)}
                  <SelectItem
                    value={level.value}
                    text={m.long_format_level_option({
                      level: modalityOption(roles?.level ?? '', level.value),
                      count: formatValue(level.entities)
                    })}
                  />
                {/each}
              </Select>
            {/if}
          </div>

          {#if lf.profile}
            {@const profile = lf.profile}
            {#if profile.sharedEntityCount > 0}
              <InlineNotification
                kind="info"
                lowContrast
                hideCloseButton
                subtitle={m.long_format_shared_codes({
                  count: formatValue(profile.sharedEntityCount)
                })}
              />
            {/if}
            {#if profile.duplicateKeyRows > 0}
              <InlineNotification
                kind="warning"
                lowContrast
                hideCloseButton
                subtitle={m.long_format_duplicate_keys({
                  count: formatValue(profile.duplicateKeyRows)
                })}
              />
            {/if}
          {/if}

          <div class="actions">
            <Button
              kind="primary"
              size="small"
              disabled={isWorking || isProfiling || !lf.profile || !roles}
              onclick={handleReshape}
            >
              {isWorking
                ? m.long_format_working()
                : m.long_format_reshape_action({
                    count: formatValue(
                      selectedLevel?.entities ?? lf.profile?.entityCount ?? 0
                    )
                  })}
            </Button>
          </div>
        {/if}
      </li>

      <li class="step" class:pending={!isReshaped}>
        <div class="step-header">
          <span class="step-number" aria-hidden="true">2</span>
          <h4 class="step-title">{m.long_format_step2_title()}</h4>
        </div>

        {#if !isReshaped || !roles}
          <p class="help-text">{m.long_format_step2_pending()}</p>
        {:else}
          <p class="explain">{m.long_format_extract_intro()}</p>

          <div
            class="preview building"
            role="region"
            aria-label={m.long_format_table_label()}
          >
            <table>
              <thead>
                <tr>
                  <th class="role-col role-entity">
                    {@render roleTag('entity')}
                  </th>
                  {#if addedVariables.length > 0}
                    <th class="added">
                      <span class="column-tag added-tag">
                        {m.long_format_tag_added()}
                      </span>
                    </th>
                  {/if}
                  {#each shownNew as _candidate, index (index)}
                    <th class="new">
                      <span class="column-tag new-tag">
                        {m.long_format_tag_new()}
                      </span>
                    </th>
                  {/each}
                  {#if hiddenNewCount > 0}
                    <th class="new more-columns"></th>
                  {/if}
                </tr>
                <tr>
                  <th class="column-head role-col role-entity">
                    <span class="clamp">
                      {nameColumn ?? variableLabel(roles.entity)}
                    </span>
                  </th>
                  {#if addedVariables.length > 0}
                    <th
                      class="column-head added"
                      title={addedVariables.map((v) => v.name).join('\n')}
                    >
                      <span class="clamp">
                        {addedVariables.length === 1
                          ? addedVariables[0].name
                          : m.long_format_added_columns({
                              count: formatValue(addedVariables.length)
                            })}
                      </span>
                    </th>
                  {/if}
                  {#each shownNew as candidate, index (index)}
                    <th
                      class="column-head new"
                      title={candidateName(candidate)}
                    >
                      <span class="clamp">{candidateName(candidate)}</span>
                    </th>
                  {/each}
                  {#if hiddenNewCount > 0}
                    <th class="column-head new more-columns">
                      {m.long_format_more_columns({
                        count: formatValue(hiddenNewCount)
                      })}
                    </th>
                  {/if}
                </tr>
              </thead>
              <tbody>
                {#each previewRows as row, rowIndex (rowIndex)}
                  <tr>
                    <td
                      class="role-col role-entity"
                      title={String(row[roles.entity] ?? '')}
                    >
                      {String(
                        (nameColumn ? row[nameColumn] : null) ??
                          row[roles.entity] ??
                          ''
                      )}
                    </td>
                    {#if addedVariables.length > 0}
                      <td class="added number">
                        {addedVariables.length === 1
                          ? formatValue(row[addedVariables[0].name])
                          : '…'}
                      </td>
                    {/if}
                    {#each shownNew as _candidate, index (index)}
                      <td class="new number">
                        {formatValue(row[`${NEW_COLUMN_PREFIX}${index}`])}
                      </td>
                    {/each}
                    {#if hiddenNewCount > 0}
                      <td class="new more-columns">…</td>
                    {/if}
                  </tr>
                {/each}
                <tr class="more">
                  <td colspan="99">
                    {m.long_format_table_more({
                      count: formatValue(remainingPlaces)
                    })}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <p class="help-text">
            {addedVariables.length === 0
              ? m.long_format_table_help_empty()
              : m.long_format_table_help()}
          </p>

          {#if lastAdded}
            <p class="summary ok">
              <Checkmark />
              {lastAdded}
              {m.long_format_add_again()}
            </p>
          {/if}

          <fieldset class="choice">
            <legend class="choice-title">{m.long_format_choice_title()}</legend>
            <p class="help-text">{m.long_format_choice_help()}</p>

            <div class="criteria">
              {#each roles.dimensions as dimension, index (dimension)}
                {@const options = modalities[dimension] ?? []}
                <div
                  class="criterion"
                  class:series={seriesDimension === dimension}
                >
                  <Select
                    size="sm"
                    labelText={variableLabel(dimension)}
                    selected={seriesDimension === dimension
                      ? ALL_KEY
                      : (selection[dimension] ?? NULL_KEY)}
                    disabled={options.length <= 1}
                    onchange={(event: CarbonValueEvent) =>
                      handleModalityChange(index, dimension, event)}
                  >
                    {#if options.length > 1}
                      <SelectItem
                        value={ALL_KEY}
                        text={m.long_format_all_answers({
                          count: formatValue(
                            Math.min(options.length, MAX_SERIES_VARIABLES)
                          )
                        })}
                      />
                    {/if}
                    {#each options.slice(0, 100) as option (option.value ?? NULL_KEY)}
                      <SelectItem
                        value={option.value ?? NULL_KEY}
                        text={modalityOption(dimension, option.value)}
                      />
                    {/each}
                  </Select>
                </div>
              {/each}
            </div>

            {#if seriesDimension}
              {#if newCandidates.length > 0}
                <p class="summary ok">
                  {m.long_format_series_result({
                    count: formatValue(newCandidates.length),
                    criterion: variableLabel(seriesDimension)
                  })}
                </p>
              {/if}
              {#if skippedCount > 0}
                <p class="help-text">
                  {m.long_format_series_skipped({
                    count: formatValue(skippedCount)
                  })}
                </p>
              {/if}
            {:else if preview && !candidates[0]?.presentAs}
              {#if candidates[0]?.valid}
                <p class="summary ok">
                  {m.long_format_slice_ok({
                    count: formatValue(preview.entities),
                    total:
                      preview.total === null ? '–' : formatValue(preview.total)
                  })}
                </p>
              {:else}
                <InlineNotification
                  kind="warning"
                  lowContrast
                  hideCloseButton
                  subtitle={preview.rows === 0
                    ? m.long_format_slice_empty()
                    : m.long_format_slice_not_unique({
                        rows: formatValue(preview.rows),
                        count: formatValue(preview.entities)
                      })}
                />
              {/if}
            {/if}
            {#if presentCount > 0}
              <p class="help-text">
                {seriesDimension
                  ? m.long_format_already_many({
                      count: formatValue(presentCount)
                    })
                  : m.long_format_already_one({
                      name: candidates[0]?.presentAs ?? ''
                    })}
              </p>
            {/if}

            {#if !seriesDimension}
              <TextInput
                size="sm"
                labelText={m.long_format_variable_name()}
                value={variableName}
                on:input={(event: CarbonValueEvent) => {
                  variableName = readCarbonStringValue(event);
                  nameEdited = true;
                }}
              />
            {/if}

            <div class="actions">
              <Button
                kind="primary"
                size="small"
                disabled={isWorking || newCandidates.length === 0}
                onclick={handleAdd}
              >
                {isWorking
                  ? m.long_format_working()
                  : newCandidates.length > 1
                    ? m.long_format_add_many({
                        count: formatValue(newCandidates.length)
                      })
                    : m.long_format_add_variable()}
              </Button>
            </div>
          </fieldset>

          {#if additions.length > 0}
            <div class="additions">
              <h5 class="choice-title">
                {m.long_format_additions_title({
                  count: formatValue(addedVariables.length)
                })}
              </h5>
              <ul>
                {#each additions as addition (addition.id)}
                  <li>
                    <span
                      class="addition-name"
                      title={addition.variables.map((v) => v.name).join('\n')}
                    >
                      {additionTitle(addition)}
                    </span>
                    <Button
                      kind="ghost"
                      size="small"
                      icon={TrashCan}
                      iconDescription={addition.variables.length > 1
                        ? m.long_format_remove_many({
                            count: formatValue(addition.variables.length)
                          })
                        : m.long_format_remove_one()}
                      disabled={isWorking}
                      onclick={() =>
                        handleRemove(addition.variables.map((v) => v.name))}
                    />
                  </li>
                {/each}
              </ul>
              {#if blockedRemoval}
                <InlineNotification
                  kind="warning"
                  lowContrast
                  subtitle={blockedRemoval}
                  on:close={() => (blockedRemoval = null)}
                />
              {/if}
            </div>
          {/if}
        {/if}
      </li>
    </ol>
  {/if}

  {#if errorMessage}
    <InlineNotification
      kind="error"
      role="alert"
      lowContrast
      title={m.error_prefix()}
      subtitle={errorMessage}
      on:close={() => (errorMessage = null)}
    />
  {/if}
</div>

<style>
  .long-format-panel {
    --role-entity: #0f62fe;
    --role-entityLabel: #4589ff;
    --role-level: #007d79;
    --role-dimension: #8a3ffc;
    --role-value: #9f1853;
    --role-constant: #8d8d8d;
    --role-attribute: #a8a8a8;
    display: flex;
    flex-direction: column;
    gap: var(--cds-spacing-04);
  }

  .steps {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: var(--cds-spacing-05);
  }

  .step {
    display: flex;
    flex-direction: column;
    gap: var(--cds-spacing-04);
  }

  .step + .step {
    padding-top: var(--cds-spacing-05);
    border-top: 1px solid var(--cds-border-subtle-01);
  }

  .step.pending .step-title,
  .step.pending .step-number {
    color: var(--cds-text-disabled);
    border-color: var(--cds-text-disabled);
  }

  .step-header {
    display: flex;
    align-items: center;
    gap: var(--cds-spacing-03);
  }

  .step-number {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 1.5rem;
    height: 1.5rem;
    border-radius: 50%;
    border: 1px solid var(--cds-text-primary);
    font-size: 0.75rem;
    font-weight: 600;
    flex: none;
  }

  .step.done .step-number {
    background: var(--cds-support-success);
    border-color: var(--cds-support-success);
    color: var(--cds-text-on-color);
  }

  .step-title {
    margin: 0;
    font-size: 0.875rem;
    font-weight: 600;
  }

  .explain,
  .summary {
    font-size: 0.875rem;
    margin: 0;
    line-height: 1.4;
  }

  .summary.ok {
    color: var(--cds-support-success);
  }

  .help-text {
    font-size: 0.75rem;
    color: var(--cds-text-secondary);
    margin: 0;
    line-height: 1.4;
  }

  .preview {
    overflow-x: auto;
    border: 1px solid var(--cds-border-subtle-01);
  }

  .preview table {
    border-collapse: collapse;
    font-size: 0.6875rem;
    white-space: nowrap;
  }

  .preview th,
  .preview td {
    padding: 0.25rem 0.5rem;
    text-align: left;
    max-width: 9rem;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .preview .column-head {
    font-family: var(--cds-code-01-font-family, monospace);
    font-weight: 400;
    border-bottom: 1px solid var(--cds-border-subtle-01);
  }

  .preview td.role-value {
    font-weight: 600;
    text-align: right;
  }

  .preview td.role-constant,
  .preview td.role-attribute,
  .preview th.column-head.role-constant,
  .preview th.column-head.role-attribute {
    color: var(--cds-text-disabled);
  }

  .preview .role-col.role-entity {
    background: color-mix(in srgb, var(--role-entity) 8%, transparent);
  }
  .preview .role-col.role-entityLabel {
    background: color-mix(in srgb, var(--role-entityLabel) 8%, transparent);
  }
  .preview .role-col.role-level {
    background: color-mix(in srgb, var(--role-level) 8%, transparent);
  }
  .preview .role-col.role-dimension {
    background: color-mix(in srgb, var(--role-dimension) 8%, transparent);
  }
  .preview .role-col.role-value {
    background: color-mix(in srgb, var(--role-value) 10%, transparent);
  }

  .preview .more td {
    color: var(--cds-text-secondary);
    font-style: italic;
  }

  .role-tag {
    display: inline-block;
    padding: 0.0625rem 0.375rem;
    border-radius: 0.75rem;
    font-size: 0.6875rem;
    font-weight: 600;
    color: var(--cds-text-on-color);
    white-space: nowrap;
  }

  .role-entity {
    --role-color: var(--role-entity);
  }
  .role-entityLabel {
    --role-color: var(--role-entityLabel);
  }
  .role-level {
    --role-color: var(--role-level);
  }
  .role-dimension {
    --role-color: var(--role-dimension);
  }
  .role-value {
    --role-color: var(--role-value);
  }
  .role-constant {
    --role-color: var(--role-constant);
  }
  .role-attribute {
    --role-color: var(--role-attribute);
  }

  .role-tag,
  .swatch {
    background: var(--role-color);
  }

  .legend {
    margin: 0;
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(20rem, 1fr));
    gap: var(--cds-spacing-03) var(--cds-spacing-05);
  }

  .settings,
  .criteria {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(16rem, 1fr));
    gap: var(--cds-spacing-04) var(--cds-spacing-05);
    align-items: start;
  }

  .legend-item {
    display: grid;
    grid-template-columns: 7.5rem minmax(0, 1fr);
    gap: var(--cds-spacing-03);
    align-items: baseline;
  }

  .legend dd {
    margin: 0;
    font-size: 0.75rem;
    line-height: 1.4;
    color: var(--cds-text-secondary);
  }

  .roles {
    display: flex;
    flex-direction: column;
    gap: var(--cds-spacing-02);
  }

  .role-row {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1.2fr);
    align-items: center;
    gap: var(--cds-spacing-03);
  }

  .column-name {
    display: flex;
    align-items: center;
    gap: var(--cds-spacing-02);
    font-size: 0.75rem;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .swatch {
    width: 0.625rem;
    height: 0.625rem;
    border-radius: 50%;
    flex: none;
  }

  .field {
    display: flex;
    flex-direction: column;
    gap: var(--cds-spacing-02);
  }

  .preview.building table {
    width: max-content;
    min-width: 100%;
  }

  .preview.building th,
  .preview.building td {
    padding: 0.25rem 0.375rem;
  }

  .preview.building .role-entity {
    max-width: 5.5rem;
  }

  .preview.building .added {
    max-width: 4.5rem;
  }

  .preview.building .new {
    width: 5.5rem;
    min-width: 5.5rem;
    max-width: 5.5rem;
  }

  .preview.building .more-columns {
    width: auto;
    min-width: 0;
  }

  .preview.building th.column-head {
    vertical-align: top;
    white-space: normal;
    font-family: 'IBM Plex Sans', 'Helvetica Neue', Arial, sans-serif;
  }

  .clamp {
    display: -webkit-box;
    -webkit-line-clamp: 3;
    line-clamp: 3;
    -webkit-box-orient: vertical;
    overflow: hidden;
    overflow-wrap: anywhere;
  }

  .preview.building th.added,
  .preview.building td.added {
    background: color-mix(in srgb, var(--role-value) 6%, transparent);
  }

  .preview.building th.new,
  .preview.building td.new {
    background: color-mix(in srgb, var(--cds-support-success) 8%, transparent);
    border-left: 1px dashed var(--cds-support-success);
    border-right: 1px dashed var(--cds-support-success);
  }

  .preview.building thead tr:first-child th.new {
    border-top: 1px dashed var(--cds-support-success);
  }

  .preview.building tbody tr:nth-last-child(2) td.new {
    border-bottom: 1px dashed var(--cds-support-success);
  }

  .preview.building td.number {
    text-align: right;
    font-weight: 600;
  }

  .preview.building .more-columns {
    color: var(--cds-text-secondary);
    font-style: italic;
  }

  .column-tag {
    display: inline-block;
    padding: 0.0625rem 0.375rem;
    border-radius: 0.75rem;
    font-size: 0.6875rem;
    font-weight: 600;
    white-space: nowrap;
  }

  .added-tag {
    background: var(--role-value);
    color: var(--cds-text-on-color);
  }

  .new-tag {
    border: 1px dashed var(--cds-support-success);
    color: var(--cds-support-success);
  }

  .summary.ok :global(svg) {
    vertical-align: middle;
    fill: currentColor;
  }

  .choice {
    display: flex;
    flex-direction: column;
    gap: var(--cds-spacing-04);
    margin: 0;
    padding: var(--cds-spacing-04);
    border: 1px solid var(--cds-border-subtle-01);
    min-width: 0;
  }

  .choice-title {
    margin: 0;
    padding: 0;
    font-size: 0.875rem;
    font-weight: 600;
  }

  .criterion.series :global(.bx--select-input) {
    outline: 1px dashed var(--cds-support-success);
  }

  .choice :global(.bx--select),
  .choice :global(.bx--select-input__wrapper),
  .choice :global(.bx--select-input) {
    width: 100%;
    max-width: none;
  }

  .additions {
    display: flex;
    flex-direction: column;
    gap: var(--cds-spacing-03);
  }

  .additions ul {
    margin: 0;
    padding: 0;
    list-style: none;
    display: flex;
    flex-direction: column;
  }

  .additions li {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--cds-spacing-03);
    font-size: 0.8125rem;
    border-bottom: 1px solid var(--cds-border-subtle-01);
  }

  .addition-name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .actions :global(.bx--btn) {
    width: 100%;
    max-width: none;
  }
</style>
