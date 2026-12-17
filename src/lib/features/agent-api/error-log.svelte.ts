import {
  notificationManager,
  NotificationType
} from '$lib/features/commons/utils/notification.utils.svelte';
import type { AgentLogEntry } from './types';

const MAX_ENTRIES = 500;
const MAX_MESSAGE_LENGTH = 600;
const STATE_KEY = Symbol.for('khartis.agent-api.error-log');

type ConsoleMethod = (...args: unknown[]) => void;

interface ErrorLogState {
  entries: AgentLogEntry[];
  nextId: number;
  dropped: number;
  started: boolean;
  originalError?: ConsoleMethod;
  originalWarn?: ConsoleMethod;
  stopNotificationWatch?: () => void;
  seenNotificationIds: Set<string>;
}

// Kept on globalThis: a hot update re-runs this module, and the entries
// logged since the page loaded must survive it, as must the original console.
function getState(): ErrorLogState {
  const holder = globalThis as typeof globalThis & {
    [STATE_KEY]?: ErrorLogState;
  };
  holder[STATE_KEY] ??= {
    entries: [],
    nextId: 1,
    dropped: 0,
    started: false,
    seenNotificationIds: new Set()
  };
  return holder[STATE_KEY];
}

function truncate(text: string): string {
  return text.length > MAX_MESSAGE_LENGTH
    ? `${text.slice(0, MAX_MESSAGE_LENGTH)}…`
    : text;
}

function describeValue(value: unknown): string {
  if (value instanceof Error) {
    return `${value.name}: ${value.message}`;
  }
  if (typeof value === 'string') return value;
  if (
    value === null ||
    value === undefined ||
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    typeof value === 'bigint'
  ) {
    return String(value);
  }
  try {
    const seen = new WeakSet<object>();
    return JSON.stringify(value, (_key, nested: unknown) => {
      if (nested instanceof Error) {
        return `${nested.name}: ${nested.message}`;
      }
      if (typeof nested === 'bigint') return nested.toString();
      if (typeof nested === 'object' && nested !== null) {
        if (seen.has(nested)) return '[circular]';
        seen.add(nested);
      }
      return nested;
    });
  } catch {
    return Object.prototype.toString.call(value);
  }
}

// Console formatting: %c takes a style argument, the other directives a value.
function formatConsoleArgs(args: unknown[]): string {
  const [first, ...rest] = args;
  if (typeof first !== 'string') {
    return args.map(describeValue).join(' ');
  }
  const remaining = [...rest];
  const text = first.replace(/%[csdifoO]/g, (directive) => {
    if (remaining.length === 0) return directive;
    const value = remaining.shift();
    return directive === '%c' ? '' : describeValue(value);
  });
  return [text, ...remaining.map(describeValue)].join(' ');
}

function record(
  level: AgentLogEntry['level'],
  source: AgentLogEntry['source'],
  rawMessage: string
): void {
  const state = getState();
  const message = truncate(rawMessage.trim());
  const last = state.entries.at(-1);
  if (
    last &&
    last.level === level &&
    last.source === source &&
    last.message === message
  ) {
    last.repeat = (last.repeat ?? 1) + 1;
    return;
  }
  state.entries.push({
    id: state.nextId++,
    at: Math.round(performance.now()),
    level,
    source,
    message
  });
  if (state.entries.length > MAX_ENTRIES) {
    state.entries.shift();
    state.dropped += 1;
  }
}

function wrapConsole(state: ErrorLogState): void {
  state.originalError ??= console.error.bind(console);
  state.originalWarn ??= console.warn.bind(console);
  const originalError = state.originalError;
  const originalWarn = state.originalWarn;
  console.error = (...args: unknown[]) => {
    record('error', 'console', formatConsoleArgs(args));
    originalError(...args);
  };
  console.warn = (...args: unknown[]) => {
    record('warning', 'console', formatConsoleArgs(args));
    originalWarn(...args);
  };
}

function handleWindowError(event: ErrorEvent): void {
  const location = event.filename
    ? ` (${event.filename}:${event.lineno}:${event.colno})`
    : '';
  record(
    'error',
    'window',
    `${event.error ? describeValue(event.error) : event.message}${location}`
  );
}

function handleRejection(event: PromiseRejectionEvent): void {
  record('error', 'promise', describeValue(event.reason));
}

// Notifications expire after a few seconds: each one is recorded once, when
// it appears.
function watchNotifications(state: ErrorLogState): () => void {
  return $effect.root(() => {
    $effect(() => {
      for (const notification of notificationManager.notifications) {
        const isError = notification.type === NotificationType.ERROR;
        if (!isError && notification.type !== NotificationType.WARNING) {
          continue;
        }
        if (state.seenNotificationIds.has(notification.id)) continue;
        state.seenNotificationIds.add(notification.id);
        record(
          isError ? 'error' : 'warning',
          'notification',
          [notification.title, notification.subtitle].filter(Boolean).join(': ')
        );
      }
    });
  });
}

/** Starts recording; safe to call again after a hot update. */
export function startErrorLog(): void {
  const state = getState();
  wrapConsole(state);
  state.stopNotificationWatch?.();
  state.stopNotificationWatch = watchNotifications(state);
  if (!state.started) {
    window.addEventListener('error', handleWindowError);
    window.addEventListener('unhandledrejection', handleRejection);
    state.started = true;
  }
}

export function readErrorLog(): AgentLogEntry[] {
  return getState().entries.map((entry) => ({ ...entry }));
}
