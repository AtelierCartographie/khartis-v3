<script lang="ts">
  import { untrack } from 'svelte';
  import {
    InlineNotification,
    Select,
    SelectItem,
    TextInput
  } from 'carbon-components-svelte';
  import Button from '$lib/features/commons/components/button-native.svelte';
  import { datasetsStore } from '$lib/features/commons/stores/datasets.store.svelte';
  import { detectGeoColumns } from '$lib/features/commons/services/geo-detection.service';
  import {
    type CarbonValueEvent,
    readCarbonStringValue
  } from '$lib/features/commons/utils/carbon-events.utils';
  import { formatValue } from '$lib/features/commons/utils/format.utils';
  import { LogCategory, logger } from '$lib/features/commons/utils/logger';
  import { sqlNamePart } from '$lib/features/commons/utils/sql.utils';
  import type {
    LongFormatModality,
    LongFormatSelection,
    LongFormatSlicePreview
  } from '$lib/features/duckdb';
  import { duckDBOrchestrator } from '$lib/features/duckdb/orchestrator/orchestrator.svelte';
  import * as m from '$lib/paraglide/messages';
  import {
    type LongFormatColumnRole,
    toLongFormatRoles
  } from '../services/long-format-roles';
  import { longFormatStore } from '../stores/long-format.store.svelte';

  interface Props {
    datasetId: string;
    tableName: string;
    onTableChanged: () => Promise<void> | void;
  }

  let { datasetId, tableName, onTableChanged }: Props = $props();

  const NULL_KEY = '__kh_null__';
  const MAX_SERIES_VARIABLES = 60;
  const TOTAL_CODES = ['_T', '_Z', 'TOTAL', 'T', 'ALL', 'TOT'];

  const ROLE_OPTIONS: { value: LongFormatColumnRole; label: () => string }[] = [
    { value: 'entity', label: m.long_format_role_entity },
    { value: 'entityLabel', label: m.long_format_role_entity_label },
    { value: 'level', label: m.long_format_role_level },
    { value: 'dimension', label: m.long_format_role_dimension },
    { value: 'value', label: m.long_format_role_value },
    { value: 'attribute', label: m.long_format_role_attribute },
    { value: 'constant', label: m.long_format_role_constant }
  ];

  const lf = $derived(longFormatStore.get(datasetId));
  const roles = $derived(lf ? toLongFormatRoles(lf.roles) : null);
  const labelColumn = $derived(
    lf
      ? (Object.entries(lf.roles).find(
          ([, role]) => role === 'entityLabel'
        )?.[0] ?? null)
      : null
  );
  const existingColumns = $derived(
    new Set(
      (
        datasetsStore.datasets.find((d) => d.id === datasetId)?.columns ?? []
      ).map((c) => c.name)
    )
  );

  let isProfiling = $state(false);
  let profileToken = 0;
  let isWorking = $state(false);
  let errorMessage = $state<string | null>(null);

  // Profile once per role set, before the entity table exists.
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

  async function handleReshape() {
    if (!lf || !roles) return;
    isWorking = true;
    errorMessage = null;
    const sourceTableName = `${sqlNamePart(tableName)}__long_source`;
    try {
      await duckDBOrchestrator.createLongFormatEntityTable(
        tableName,
        sourceTableName,
        roles,
        lf.level,
        labelColumn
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

  // ── Extraction ────────────────────────────────────────────────────────

  let selection = $state<LongFormatSelection>({});
  let modalities = $state<Record<string, LongFormatModality[]>>({});
  let preview = $state<LongFormatSlicePreview | null>(null);
  let variableName = $state('');
  let nameEdited = $state(false);
  let seriesDimension = $state('');
  let refreshToken = 0;

  function pickDefault(options: LongFormatModality[]): string | null {
    const total = options.find(
      (option) =>
        option.value !== null &&
        TOTAL_CODES.includes(option.value.toUpperCase())
    );
    return (total ?? options[0])?.value ?? null;
  }

  function defaultName(current: LongFormatSelection): string {
    if (!roles) return '';
    const parts = roles.dimensions
      .filter((dimension) => (modalities[dimension]?.length ?? 0) > 1)
      .map((dimension) => current[dimension] ?? '')
      .filter((part) => part !== '');
    return parts.length > 0 ? parts.join('_') : roles.value;
  }

  async function refreshFrom(startIndex: number) {
    if (!lf?.sourceTableName || !roles) return;
    const token = ++refreshToken;
    const source = lf.sourceTableName;
    const next: LongFormatSelection = { ...selection };
    const nextModalities: Record<string, LongFormatModality[]> = {
      ...modalities
    };
    for (let index = startIndex; index < roles.dimensions.length; index++) {
      const dimension = roles.dimensions[index];
      const prior = Object.fromEntries(
        roles.dimensions.slice(0, index).map((d) => [d, next[d] ?? null])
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
      if (
        !(dimension in next) ||
        !options.some((o) => o.value === next[dimension])
      ) {
        next[dimension] = pickDefault(options);
      }
    }
    const nextPreview = await duckDBOrchestrator.previewLongFormatSlice(
      source,
      roles,
      null,
      next
    );
    if (token !== refreshToken) return;
    modalities = nextModalities;
    selection = next;
    preview = nextPreview;
    if (!nameEdited) variableName = defaultName(next);
  }

  $effect(() => {
    if (lf?.status !== 'reshaped') return;
    void lf.sourceTableName;
    untrack(() => {
      selection = {};
      modalities = {};
      void refreshFrom(0);
    });
  });

  function handleModalityChange(
    index: number,
    dimension: string,
    event: CarbonValueEvent
  ) {
    const raw = readCarbonStringValue(event);
    const value = raw === NULL_KEY ? null : raw;
    if (selection[dimension] === value) return;
    selection = { ...selection, [dimension]: value };
    void refreshFrom(index + 1);
  }

  const isSliceValid = $derived(
    preview !== null && preview.rows > 0 && preview.rows === preview.entities
  );

  function uniqueName(name: string, taken: Set<string>): string {
    let candidate = name.trim() || 'variable';
    let suffix = 2;
    while (taken.has(candidate)) candidate = `${name}_${suffix++}`;
    taken.add(candidate);
    return candidate;
  }

  async function extract(
    variables: { name: string; selection: LongFormatSelection }[]
  ) {
    if (!lf?.sourceTableName || !roles || variables.length === 0) return;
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
      longFormatStore.addExtractedColumns(datasetId, names);
      datasetsStore.recordTransformation(
        datasetId,
        m.long_format_history_extracted({ names: names.join(', ') })
      );
      await onTableChanged();
      nameEdited = false;
      variableName = defaultName(selection);
    } catch (error) {
      logger.error('Variable extraction failed', LogCategory.DATA, error);
      errorMessage = m.long_format_extract_error();
    } finally {
      isWorking = false;
    }
  }

  function handleAddVariable() {
    const taken = new Set(existingColumns);
    void extract([
      { name: uniqueName(variableName, taken), selection: { ...selection } }
    ]);
  }

  const seriesOptions = $derived(
    seriesDimension
      ? (modalities[seriesDimension] ?? []).slice(0, MAX_SERIES_VARIABLES)
      : []
  );

  async function handleAddSeries() {
    if (!lf?.sourceTableName || !roles || !seriesDimension) return;
    const taken = new Set(existingColumns);
    const variables: { name: string; selection: LongFormatSelection }[] = [];
    for (const option of seriesOptions) {
      const sliced = { ...selection, [seriesDimension]: option.value };
      const check = await duckDBOrchestrator.previewLongFormatSlice(
        lf.sourceTableName,
        roles,
        null,
        sliced
      );
      if (check.rows > 0 && check.rows === check.entities) {
        variables.push({
          name: uniqueName(defaultName(sliced), taken),
          selection: sliced
        });
      }
    }
    await extract(variables);
  }
</script>

<div class="long-format-panel">
  {#if !lf}
    <p class="help-text">{m.long_format_not_detected()}</p>
  {:else if lf.status === 'detected'}
    <p class="help-text">
      {m.long_format_detected_intro({
        entity: roles?.entity ?? '',
        rows: formatValue(lf.profile?.maxRowsPerEntity ?? 0)
      })}
    </p>

    <fieldset class="roles">
      <legend class="field-label">{m.long_format_roles_title()}</legend>
      {#each Object.keys(lf.roles) as column (column)}
        <div class="role-row">
          <span class="column-name" title={column}>{column}</span>
          <Select
            size="sm"
            hideLabel
            labelText={m.long_format_role_of({ column })}
            selected={lf.roles[column]}
            onchange={(event: CarbonValueEvent) =>
              handleRoleChange(column, event)}
          >
            {#each ROLE_OPTIONS as option (option.value)}
              <SelectItem value={option.value} text={option.label()} />
            {/each}
          </Select>
        </div>
      {/each}
    </fieldset>

    {#if isProfiling}
      <p class="help-text">{m.long_format_profiling()}</p>
    {:else if lf.profile}
      {@const profile = lf.profile}
      {#if profile.levels.length > 0}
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
                level: level.value,
                count: formatValue(level.entities)
              })}
            />
          {/each}
        </Select>
      {/if}

      <p class="summary">
        {m.long_format_entity_summary({
          count: formatValue(selectedLevel?.entities ?? profile.entityCount),
          min: formatValue(profile.minRowsPerEntity),
          max: formatValue(profile.maxRowsPerEntity)
        })}
      </p>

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

    <div class="actions single">
      <Button
        kind="primary"
        size="small"
        disabled={isWorking || isProfiling || !lf.profile || !roles}
        onclick={handleReshape}
      >
        {isWorking ? m.long_format_working() : m.long_format_reshape_action()}
      </Button>
    </div>
  {:else if roles}
    <p class="help-text">
      {m.long_format_extract_intro({ level: lf.level ?? '' })}
    </p>

    {#each roles.dimensions as dimension, index (dimension)}
      {@const options = modalities[dimension] ?? []}
      <Select
        size="sm"
        labelText={dimension}
        selected={selection[dimension] ?? NULL_KEY}
        disabled={options.length <= 1}
        onchange={(event: CarbonValueEvent) =>
          handleModalityChange(index, dimension, event)}
      >
        {#each options.slice(0, 100) as option (option.value ?? NULL_KEY)}
          <SelectItem
            value={option.value ?? NULL_KEY}
            text={option.value ?? m.long_format_missing_modality()}
          />
        {/each}
      </Select>
    {/each}

    {#if preview}
      {#if isSliceValid}
        <p class="summary">
          {m.long_format_slice_ok({
            count: formatValue(preview.entities),
            total: preview.total === null ? '–' : formatValue(preview.total)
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

    <TextInput
      size="sm"
      labelText={m.long_format_variable_name()}
      value={variableName}
      on:input={(event: CarbonValueEvent) => {
        variableName = readCarbonStringValue(event);
        nameEdited = true;
      }}
    />

    <div class="actions single">
      <Button
        kind="primary"
        size="small"
        disabled={isWorking || !isSliceValid || !variableName.trim()}
        onclick={handleAddVariable}
      >
        {m.long_format_add_variable()}
      </Button>
    </div>

    <div class="series">
      <Select
        size="sm"
        labelText={m.long_format_series_label()}
        selected={seriesDimension}
        onchange={(event: CarbonValueEvent) => {
          seriesDimension = readCarbonStringValue(event);
        }}
      >
        <SelectItem value="" text={m.long_format_series_none()} />
        {#each roles.dimensions.filter((d) => (modalities[d]?.length ?? 0) > 1) as dimension (dimension)}
          <SelectItem value={dimension} text={dimension} />
        {/each}
      </Select>
      <Button
        kind="tertiary"
        size="small"
        disabled={isWorking || !seriesDimension}
        onclick={handleAddSeries}
      >
        {m.long_format_add_series({ count: formatValue(seriesOptions.length) })}
      </Button>
      <p class="help-text">{m.long_format_series_help()}</p>
    </div>

    {#if lf.extractedColumns.length > 0}
      <p class="summary">
        {m.long_format_extracted_count({
          count: formatValue(lf.extractedColumns.length)
        })}
      </p>
    {/if}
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
    display: flex;
    flex-direction: column;
    gap: var(--cds-spacing-04);
  }

  .help-text {
    font-size: 0.75rem;
    color: var(--cds-text-secondary);
    margin: 0;
    line-height: 1.4;
  }

  .summary {
    font-size: 0.875rem;
    margin: 0;
  }

  .roles {
    display: flex;
    flex-direction: column;
    gap: var(--cds-spacing-02);
    border: 0;
    margin: 0;
    padding: 0;
  }

  .field-label {
    font-size: 0.75rem;
    color: var(--cds-text-secondary);
    margin-bottom: var(--cds-spacing-02);
  }

  .role-row {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1.2fr);
    align-items: center;
    gap: var(--cds-spacing-03);
  }

  .column-name {
    font-family: var(--cds-code-01-font-family, monospace);
    font-size: 0.75rem;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .series {
    display: flex;
    flex-direction: column;
    gap: var(--cds-spacing-03);
    padding-top: var(--cds-spacing-04);
    border-top: 1px solid var(--cds-border-subtle-01);
  }

  .actions.single :global(.bx--btn) {
    width: 100%;
    max-width: none;
  }
</style>
