<script lang="ts">
  import { createProjectState } from '$lib/features/commons/stores/create-project.store.svelte';
  import { LogCategory, logger } from '$lib/features/commons/utils/logger';
  import { showError } from '$lib/features/commons/utils/notification.utils.svelte';
  import { canSubmitImport } from '$lib/features/create-project/services/import-readiness.service';
  import { m } from '$lib/paraglide/messages';
  import { Button, Loading } from 'carbon-components-svelte';
  import { Add } from 'carbon-icons-svelte';
  import { useProjectNavigation } from '../hooks/use-project-navigation.svelte';
  import { createProjectFromPreparedFiles } from '../services/project-creation.service';
  import { analyticsService } from '$lib/features/commons/services/analytics.service';

  interface Props {
    onClose?: () => void;
  }

  const { onClose }: Props = $props();

  const { navigateAfterAction } = useProjectNavigation({
    onClose: () => onClose?.()
  });

  let isCreating = $state(false);
  let creationStep = $state('');

  const canCreateProject = $derived(
    canSubmitImport(
      createProjectState.newProject.uploadedFiles,
      createProjectState.newProject.isProcessingFiles
    ) && !isCreating
  );

  async function handleCreate() {
    const startTime = performance.now();

    isCreating = true;
    creationStep = m.create_project_processing_status();

    try {
      await createProjectFromPreparedFiles();
      await navigateAfterAction();
    } catch (error) {
      const duration = performance.now() - startTime;
      analyticsService.trackFailure('project_create', error);
      logger.error('Failed to create project', LogCategory.PROJECT, {
        duration: `${duration.toFixed(2)}ms`,
        error
      });

      const errorMessage =
        error instanceof Error
          ? error.message
          : m.error_project_creation_failed();
      showError(m.error_project_creation_failed(), errorMessage);
    } finally {
      isCreating = false;
      creationStep = '';
    }
  }
</script>

<div class="project-create-footer">
  <Button
    expressive
    icon={isCreating ? undefined : Add}
    disabled={!canCreateProject}
    on:click={handleCreate}
    kind="primary"
    class="create-project-btn"
  >
    {#if isCreating}
      <div class="button-with-loader">
        <Loading
          description={m.loading_indicator_label()}
          small
          withOverlay={false}
        />
        <span>{creationStep || m.create_project_creating_status()}</span>
      </div>
    {:else}
      {m.project_name_create()}
    {/if}
  </Button>
</div>

<style>
  .project-create-footer {
    display: flex;
    justify-content: flex-end;
    width: 100%;
    padding-top: var(--kh-gap-param);
    border-top: 1px solid var(--cds-border-subtle);
  }

  @media (max-width: 672px) {
    .project-create-footer :global(.create-project-btn) {
      width: 100%;
      justify-content: center;
    }
  }

  .button-with-loader {
    display: flex;
    align-items: center;
    gap: var(--cds-spacing-03);
  }

  .button-with-loader :global(.bx--loading) {
    width: 1rem;
    height: 1rem;
  }

  .button-with-loader :global(.bx--loading__svg) {
    width: 1rem;
    height: 1rem;
  }
</style>
