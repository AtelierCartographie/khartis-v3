import { m } from '$lib/paraglide/messages';

export const FETCH_TIMEOUT_MS = 30_000;
export const REMOTE_FILE_FETCH_TIMEOUT_MS = 5 * 60_000;

export class FetchTimeoutError extends Error {
  readonly timeoutMs: number;

  constructor(timeoutMs: number) {
    super(`Fetch timed out after ${timeoutMs}ms`);
    this.name = 'FetchTimeoutError';
    this.timeoutMs = timeoutMs;
  }
}

export async function fetchWithTimeout<T>(
  input: RequestInfo | URL,
  consumeResponse: (response: Response) => Promise<T>,
  timeoutMs: number = FETCH_TIMEOUT_MS
): Promise<T> {
  const controller = new AbortController();
  let timeoutId: ReturnType<typeof setTimeout> | undefined;

  const operation = (async () => {
    const response = await fetch(input, { signal: controller.signal });
    return consumeResponse(response);
  })();

  const timeout = new Promise<never>((_, reject) => {
    timeoutId = setTimeout(() => {
      reject(new FetchTimeoutError(timeoutMs));
      controller.abort();
    }, timeoutMs);
  });

  try {
    return await Promise.race([operation, timeout]);
  } finally {
    if (timeoutId !== undefined) {
      clearTimeout(timeoutId);
    }
  }
}

/** A `.kh` archive opened from a link, as `?kh=` and the agent API read it. */
export async function fetchProjectArchive(url: string): Promise<File> {
  const blob = await fetchWithTimeout(
    url,
    async (response) => {
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      return response.blob();
    },
    REMOTE_FILE_FETCH_TIMEOUT_MS
  );
  const fileName = url.split('/').pop()?.split('?')[0] || 'project.kh';
  return new File([blob], fileName, { type: 'application/zip' });
}

/**
 * A readable reason for a failed download, from its HTTP status: the status
 * text is often empty (HTTP/2) and the URL is the one the user just gave.
 */
export function describeHttpFailure(status: number): string {
  if (status === 404 || status === 410) {
    return m.error_http_not_found({ status: String(status) });
  }
  if (status === 401 || status === 403) {
    return m.error_http_forbidden({ status: String(status) });
  }
  if (status >= 500) {
    return m.error_http_server({ status: String(status) });
  }
  return m.error_http_failed({ status: String(status) });
}
