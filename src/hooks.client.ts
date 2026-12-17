import type { ClientInit, HandleClientError } from '@sveltejs/kit/hooks';
import { LogCategory, logger } from '$lib/features/commons/utils/logger';

// Development only: the agent API (docs/API_AGENTS.md). SvelteKit awaits init
// before it loads the root layout, so the error log wraps the console before
// deck.gl and luma.gl keep their own reference to it. The build guard of
// vite.config.ts fails a build that still contains the API.
export const init: ClientInit = async () => {
  if (import.meta.env.DEV) {
    try {
      const { installAgentApi } = await import('$lib/features/agent-api');
      installAgentApi();
    } catch (error: unknown) {
      logger.warn('Agent API failed to load', LogCategory.SYSTEM, error);
    }
  }
};

export const handleError: HandleClientError = ({ kind, error, event }) => {
  // SvelteKit 3 also passes the errors thrown with error(...): only the
  // unexpected ones, and framework errors other than a missing route, are logged.
  if (kind === 'app') return;
  if (kind === 'framework' && error.status === 404) return;

  logger.error('Unhandled client error', LogCategory.SYSTEM, error, {
    flow: 'sveltekit_client_handle_error',
    extra: {
      route_id: event.route?.id ?? null,
      url: event.url?.toString() ?? null,
      status: kind === 'framework' ? error.status : 500
    }
  });
};
