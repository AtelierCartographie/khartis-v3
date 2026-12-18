<script lang="ts">
  import { sqlIdentifier } from '$lib/features/commons/utils/sql.utils';
  import { isSingularCount } from '$lib/features/commons/utils/format.utils';
  import Button from '$lib/features/commons/components/button-native.svelte';
  import IconButton from '$lib/features/commons/components/icon-button-native.svelte';
  import {
    InlineNotification,
    Link,
    Select,
    SelectItem,
    TextInput
  } from 'carbon-components-svelte';
  import { ArrowRight, Launch } from 'carbon-icons-svelte';
  import { dataToolsStore } from '../stores/data-tools.store.svelte';
  import { datasetsStore } from '$lib/features/commons/stores/datasets.store.svelte';
  import { projectStore } from '$lib/features/commons/stores/project.store.svelte';
  import { COLUMN_TRANSFORMATION_TYPES } from '$lib/features/commons/types/create-project.types';

  import { duckDBOrchestrator } from '$lib/features/duckdb/orchestrator/orchestrator.svelte';
  import {
    type CarbonValueEvent,
    readCarbonStringValue
  } from '$lib/features/commons/utils/carbon-events.utils';
  import {
    COLUMN_TYPE_GEOMETRY,
    INTERNAL_COLUMN
  } from '$lib/features/commons/constants/data.constants';
  import * as m from '$lib/paraglide/messages';
  import { DOC_LINK } from '$lib/features/commons/constants/doc-links.constants';
  import { refreshDatasetMetadata } from '../services/dataset-metadata.service';
  import AutocompleteTextarea, {
    type Suggestion
  } from '$lib/features/commons/components/autocomplete-textarea.svelte';

  interface Props {
    tableName?: string;
    onColumnCreated?: () => Promise<void> | void;
  }

  let { tableName, onColumnCreated }: Props = $props();

  const selectedDataset = $derived(datasetsStore.selectedDataset);
  const columns = $derived(
    selectedDataset?.columns.filter(
      (c) =>
        c.name !== INTERNAL_COLUMN.GEOM &&
        c.name !== INTERNAL_COLUMN.ID &&
        c.type !== COLUMN_TYPE_GEOMETRY
    ) ?? []
  );

  let variableName = $state(dataToolsStore.calculatorName || '');
  let formula = $state(dataToolsStore.calculatorFormula || '');
  let selectedVariable = $state('');
  let selectedFunction = $state('list_avg');
  let testResult = $state<string | null>(null);
  let errorMessage = $state<string | null>(null);
  let successMessage = $state<string | null>(null);
  let successKind = $state<'success' | 'warning'>('success');
  let isTesting = $state(false);
  let isCalculating = $state(false);

  let variableCounter = $state(1);

  const hasData = $derived(columns.length > 0);

  const isDuplicate = $derived(
    variableName.trim() !== '' &&
      columns.some(
        (c) => c.name.toLowerCase() === variableName.trim().toLowerCase()
      )
  );

  const columnNameError = $derived.by((): string | null => {
    const name = variableName.trim();
    if (!name) return null;
    if (isDuplicate) return m.error_calc_column_exists({ column: name });
    return null;
  });

  function handleVariableNameInput(event: CarbonValueEvent) {
    variableName = readCarbonStringValue(event, variableName);
    dataToolsStore.setCalculatorName(variableName);
    if (errorMessage) errorMessage = null;
  }

  const autocompleteSuggestions = $derived.by((): Suggestion[] => {
    const variableSuggestions: Suggestion[] = columns.map((col) => ({
      label: col.name,
      value: sqlIdentifier(col.name),
      type: 'variable' as const,
      description: col.type || m.calculator_column_description()
    }));

    const functionSuggestions: Suggestion[] = [
      {
        label: 'list_avg',
        value: 'list_avg(["", ""])',
        type: 'function' as const,
        description: m.calc_function_average()
      },
      {
        label: 'list_sum',
        value: 'list_sum(["", ""])',
        type: 'function' as const,
        description: m.calc_function_sum()
      },
      {
        label: 'least',
        value: 'least("", "")',
        type: 'function' as const,
        description: m.calc_function_min()
      },
      {
        label: 'greatest',
        value: 'greatest("", "")',
        type: 'function' as const,
        description: m.calc_function_max()
      },
      {
        label: 'POWER',
        value: 'POWER("", 2)',
        type: 'function' as const,
        description: m.calc_function_power()
      },
      {
        label: 'ROUND',
        value: 'ROUND("", 2)',
        type: 'function' as const,
        description: m.calc_function_round()
      },
      {
        label: 'CONCAT',
        value: 'CONCAT("", \'\')',
        type: 'function' as const,
        description: m.calc_function_concat()
      },
      {
        label: 'SUBSTRING',
        value: 'SUBSTRING("", 1, 3)',
        type: 'function' as const,
        description: m.calc_function_extract()
      }
    ];

    return [...variableSuggestions, ...functionSuggestions];
  });

  function handleFormulaChange(newValue: string) {
    formula = newValue;
    errorMessage = null;
    testResult = null;
    successMessage = null;
    dataToolsStore.setCalculatorFormula(formula);
  }

  const OPERATORS = [
    { label: '+', value: ' + ' },
    { label: '−', value: ' - ' },
    { label: '×', value: ' * ' },
    { label: '÷', value: ' / ' }
  ];

  const FUNCTIONS = $derived([
    {
      label: m.calc_function_average(),
      value: 'list_avg',
      template: 'list_avg([{col}, ""])'
    },
    {
      label: m.calc_function_sum(),
      value: 'list_sum',
      template: 'list_sum([{col}, ""])'
    },
    {
      label: m.calc_function_min(),
      value: 'least',
      template: 'least({col}, "")'
    },
    {
      label: m.calc_function_max(),
      value: 'greatest',
      template: 'greatest({col}, "")'
    },
    {
      label: m.calc_function_power(),
      value: 'POWER',
      template: 'POWER({col}, 2)'
    },
    {
      label: m.calc_function_round(),
      value: 'ROUND',
      template: 'ROUND({col}, 2)'
    },
    {
      label: m.calc_function_concat(),
      value: 'CONCAT',
      template: "CONCAT({col}, '')"
    },
    {
      label: m.calc_function_extract(),
      value: 'SUBSTRING',
      template: 'SUBSTRING({col}, 1, 3)'
    }
  ]);

  function insertVariable() {
    if (!selectedVariable) return;
    formula += sqlIdentifier(selectedVariable);
    dataToolsStore.setCalculatorFormula(formula);
  }

  function insertOperator(op: string) {
    formula += op;
    dataToolsStore.setCalculatorFormula(formula);
  }

  function insertFunction() {
    const fn =
      FUNCTIONS.find((f) => f.value === selectedFunction) ?? FUNCTIONS[0];
    if (!fn) return;

    const col = selectedVariable || m.calc_column_default();
    const template = fn.template.replace('{col}', sqlIdentifier(col));
    formula += template;
    dataToolsStore.setCalculatorFormula(formula);
  }

  function handleVariableSelect(event: CarbonValueEvent) {
    selectedVariable = readCarbonStringValue(event, selectedVariable);
  }

  function handleFunctionSelect(event: CarbonValueEvent) {
    const nextFunction = readCarbonStringValue(event, selectedFunction);
    if (FUNCTIONS.some((fn) => fn.value === nextFunction)) {
      selectedFunction = nextFunction;
    }
  }

  async function handleTest() {
    if (!tableName || !formula.trim()) return;

    isTesting = true;
    errorMessage = null;
    testResult = null;

    try {
      const result = await duckDBOrchestrator.testExpression(
        tableName,
        formula
      );
      testResult = m.calc_test_result_label({
        result:
          typeof result === 'number' && !Number.isFinite(result)
            ? m.calc_test_empty_value()
            : String(result)
      });
      dataToolsStore.setCalculatorTestResult(result);
    } catch (err) {
      errorMessage = m.error_calc_generic();
      dataToolsStore.setCalculatorError(
        err instanceof Error ? err.message : m.error_calc_expression_invalid()
      );
    } finally {
      isTesting = false;
    }
  }

  async function handleCalculate() {
    if (isCalculating) return;

    const effectiveName =
      variableName.trim() ||
      m.calc_default_variable_name({ count: variableCounter });

    if (!tableName || !formula.trim()) {
      errorMessage = m.error_calc_name_formula_required();
      return;
    }

    isCalculating = true;
    errorMessage = null;
    successMessage = null;

    try {
      const emptiedValues = await duckDBOrchestrator.addCalculatedColumn(
        tableName,
        effectiveName,
        formula
      );

      if (selectedDataset?.id) {
        datasetsStore.recordTransformation(
          selectedDataset.id,
          m.calculated_column_created({ name: effectiveName })
        );
      }

      if (selectedDataset?.sourceFileId) {
        await projectStore.addColumnTransformation(
          selectedDataset.sourceFileId,
          {
            type: COLUMN_TRANSFORMATION_TYPES.CALCULATE,
            column: effectiveName,
            newValue: formula,
            timestamp: new Date().toISOString()
          }
        );
      }

      if (selectedDataset?.id) {
        await refreshDatasetMetadata(selectedDataset.id, tableName, {
          force: true
        });
      }

      variableCounter++;
      variableName = '';
      formula = '';
      testResult = null;
      successMessage =
        emptiedValues === 0
          ? m.calc_success()
          : isSingularCount(emptiedValues)
            ? m.calc_empty_values_one({ count: emptiedValues })
            : m.calc_empty_values({ count: emptiedValues });
      successKind = emptiedValues === 0 ? 'success' : 'warning';
      dataToolsStore.resetCalculator();
      await onColumnCreated?.();
    } catch (err) {
      errorMessage = m.error_calc_generic();
      dataToolsStore.setCalculatorError(
        err instanceof Error ? err.message : m.error_calc_execution_failed()
      );
    } finally {
      isCalculating = false;
    }
  }
</script>

<div class="calculator-panel">
  {#if !hasData}
    <InlineNotification
      kind="info"
      title={m.data_tool_no_data()}
      subtitle={m.data_tool_no_data_description()}
      lowContrast
      hideCloseButton
    />
  {:else}
    <div class="field-group">
      <TextInput
        size="sm"
        labelText={m.calc_variable_name()}
        placeholder={m.calc_name_placeholder()}
        value={variableName}
        invalid={!!columnNameError}
        invalidText={columnNameError || ''}
        on:input={handleVariableNameInput}
      />
    </div>

    <div class="field-group">
      <AutocompleteTextarea
        bind:value={formula}
        suggestions={autocompleteSuggestions}
        rows={4}
        labelText={m.calc_formula()}
        placeholder={m.calc_formula_placeholder()}
        onchange={handleFormulaChange}
      />
    </div>

    <p class="help-text">
      {m.calc_help_text()}
    </p>

    <div class="field-group">
      <div class="input-with-action">
        <Select
          size="sm"
          labelText={m.calc_variables()}
          selected={selectedVariable}
          onchange={handleVariableSelect}
        >
          <SelectItem value="" text={m.calc_select_variable()} />
          {#each columns as column (column.name)}
            <SelectItem value={column.name} text={column.name} />
          {/each}
        </Select>
        <IconButton
          kind="ghost"
          size="small"
          icon={ArrowRight}
          iconDescription={m.calc_insert_variable()}
          disabled={!selectedVariable}
          onclick={insertVariable}
        />
      </div>
    </div>

    <div class="field-group">
      <span id="operators-label" class="field-label">{m.calc_operators()}</span>
      <div class="operators" role="group" aria-labelledby="operators-label">
        {#each OPERATORS as op (op.label)}
          <Button
            kind="tertiary"
            size="small"
            onclick={() => insertOperator(op.value)}
          >
            {op.label}
          </Button>
        {/each}
      </div>
    </div>

    <div class="field-group">
      <div class="input-with-action">
        <Select
          size="sm"
          labelText={m.calc_functions()}
          selected={selectedFunction}
          onchange={handleFunctionSelect}
        >
          {#each FUNCTIONS as fn (fn.value)}
            <SelectItem value={fn.value} text={fn.label} />
          {/each}
        </Select>
        <IconButton
          kind="ghost"
          size="small"
          icon={ArrowRight}
          iconDescription={m.calc_insert_function()}
          onclick={insertFunction}
        />
      </div>
    </div>

    <Link href={DOC_LINK.CONTROL_DATA} target="_blank" icon={Launch} size="sm">
      {m.calc_help_link()}
    </Link>

    {#if testResult}
      <p class="test-result">{testResult}</p>
    {/if}

    {#if successMessage}
      <InlineNotification
        kind={successKind}
        subtitle={successMessage}
        lowContrast
        hideCloseButton
      />
    {/if}

    {#if errorMessage}
      <InlineNotification
        kind="error"
        role="alert"
        title={m.error_prefix()}
        subtitle={errorMessage}
        lowContrast
        hideCloseButton
      />
    {/if}

    <div class="actions">
      <Button
        kind="ghost"
        size="small"
        disabled={isTesting || isCalculating || !formula}
        onclick={handleTest}
      >
        {m.calc_test()}
      </Button>
      <Button
        kind="primary"
        size="small"
        disabled={isCalculating || !formula || !!columnNameError}
        onclick={handleCalculate}
      >
        {isCalculating ? m.calc_calculating() : m.calc_calculate()}
      </Button>
    </div>
  {/if}
</div>

<style>
  .calculator-panel {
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

  .input-with-action {
    display: flex;
    gap: var(--cds-spacing-02);
    align-items: flex-end;
  }

  .input-with-action :global(.bx--select) {
    flex: 1;
  }

  .operators {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: var(--cds-spacing-02);
  }

  .test-result {
    font-size: 0.875rem;
    color: var(--cds-text-secondary);
    background: var(--cds-layer-02);
    padding: var(--cds-spacing-03);
    border-radius: var(--cds-spacing-02);
    margin: 0;
  }

  .actions {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: var(--cds-spacing-03);
    padding-top: var(--cds-spacing-03);
  }

  .actions :global(.bx--btn) {
    width: 100%;
    max-width: none;
    padding-right: var(--cds-spacing-04);
    white-space: nowrap;
  }
</style>
