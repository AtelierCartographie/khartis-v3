import { m } from '$lib/paraglide/messages';
import { getLocale } from '$lib/paraglide/runtime.js';

const LOCALE_MAP: Record<string, string> = {
  fr: 'fr-FR',
  en: 'en-US'
};

export function resolveLocale(): string {
  return LOCALE_MAP[getLocale()] ?? 'en-US';
}

const pluralRules = new Map<string, Intl.PluralRules>();

/** Singular form of a count in the locale: 0 and 1 in French, 1 alone in English. */
export function isSingularCount(
  count: number | bigint,
  locale: string = resolveLocale()
): boolean {
  let rules = pluralRules.get(locale);
  if (!rules) {
    rules = new Intl.PluralRules(locale);
    pluralRules.set(locale, rules);
  }
  return rules.select(Number(count)) === 'one';
}

export function formatFileSize(bytes: number): string {
  if (bytes === 0) return m.file_size_zero();

  const units = [
    m.file_size_unit_b(),
    m.file_size_unit_kb(),
    m.file_size_unit_mb(),
    m.file_size_unit_gb(),
    m.file_size_unit_tb()
  ];
  const k = 1024;
  const i = Math.floor(Math.log(bytes) / Math.log(k));

  const formattedSize = (bytes / Math.pow(k, i)).toLocaleString(
    resolveLocale(),
    {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    }
  );

  return `${formattedSize} ${units[i]}`;
}

/**
 * Size rounded for an estimate: whole Ko under 1 Mo, whole Mo under 1 Go, then
 * one decimal up to 10 Go and whole Go beyond.
 */
export function formatApproximateSize(bytes: number): string {
  const KIB = 1024;
  const MIB = KIB * 1024;
  const GIB = MIB * 1024;
  const format = (value: number, fractionDigits = 0) =>
    value.toLocaleString(resolveLocale(), {
      maximumFractionDigits: fractionDigits
    });

  if (bytes < MIB) {
    const kib = bytes > 0 ? Math.max(1, Math.round(bytes / KIB)) : 0;
    return `${format(kib)} ${m.file_size_unit_kb()}`;
  }
  if (bytes < GIB) {
    return `${format(Math.round(bytes / MIB))} ${m.file_size_unit_mb()}`;
  }
  const gib = bytes / GIB;
  return `${format(gib, gib < 10 ? 1 : 0)} ${m.file_size_unit_gb()}`;
}

export function formatDate(date: Date | string, locale?: string): string {
  locale = locale ?? resolveLocale();
  const d = typeof date === 'string' ? new Date(date) : date;
  return d.toLocaleDateString(locale, {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric'
  });
}

const dataDateFormatters = new Map<string, Intl.DateTimeFormat>();

function getDataDateFormatter(
  locale: string,
  precision: 'day' | 'minute' | 'second'
): Intl.DateTimeFormat {
  const key = `${locale}:${precision}`;
  let formatter = dataDateFormatters.get(key);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locale, {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      ...(precision === 'day'
        ? {}
        : {
            hour: '2-digit',
            minute: '2-digit',
            ...(precision === 'second' ? { second: '2-digit' } : {})
          }),
      timeZone: 'UTC'
    });
    dataDateFormatters.set(key, formatter);
  }
  return formatter;
}

/**
 * A date of the data, as written. DuckDB DATE and TIMESTAMP values carry no
 * time zone and reach JavaScript as UTC instants, so they are read in UTC, as
 * the calendar legends do; a time other than midnight is shown.
 */
export function formatDataDate(
  date: Date,
  locale: string = resolveLocale()
): string {
  if (Number.isNaN(date.getTime())) return '';
  const precision =
    date.getUTCSeconds() !== 0
      ? 'second'
      : date.getUTCHours() !== 0 || date.getUTCMinutes() !== 0
        ? 'minute'
        : 'day';
  return getDataDateFormatter(locale, precision).format(date);
}

export interface FormatValueOptions {
  locale?: string;
  maxFractionDigits?: number;
  maxStringLength?: number;
  nullPlaceholder?: string;
  /** False for years, which never take a thousands separator. */
  useGrouping?: boolean;
}

const DEFAULT_FORMAT_OPTIONS = {
  maxFractionDigits: 2,
  maxStringLength: 50,
  nullPlaceholder: '\u2014'
} as const;

export function formatValue(
  value: unknown,
  options?: FormatValueOptions
): string {
  const locale = options?.locale ?? resolveLocale();
  const maxFractionDigits =
    options?.maxFractionDigits ?? DEFAULT_FORMAT_OPTIONS.maxFractionDigits;
  const maxStringLength =
    options?.maxStringLength ?? DEFAULT_FORMAT_OPTIONS.maxStringLength;
  const nullPlaceholder =
    options?.nullPlaceholder ?? DEFAULT_FORMAT_OPTIONS.nullPlaceholder;
  const useGrouping = options?.useGrouping ?? true;

  if (value === null || value === undefined) {
    return nullPlaceholder;
  }

  if (typeof value === 'bigint') {
    return Number(value).toLocaleString(locale, { useGrouping });
  }

  if (typeof value === 'number') {
    if (Number.isInteger(value)) {
      return value.toLocaleString(locale, { useGrouping });
    }
    return value.toLocaleString(locale, {
      maximumFractionDigits: maxFractionDigits,
      useGrouping
    });
  }

  if (value instanceof Date) {
    return formatDataDate(value, locale);
  }

  const str = String(value);
  if (str.length > maxStringLength) {
    return str.slice(0, maxStringLength - 3) + '...';
  }
  return str;
}

const decimalSeparators = new Map<string, string>();

function resolveDecimalSeparator(locale: string): string {
  let separator = decimalSeparators.get(locale);
  if (!separator) {
    separator =
      new Intl.NumberFormat(locale)
        .formatToParts(1.5)
        .find((part) => part.type === 'decimal')?.value ?? '.';
    decimalSeparators.set(locale, separator);
  }
  return separator;
}

/**
 * Value of an editable number field: full precision, no grouping, the locale's
 * decimal separator, so `parseDecimalInput` reads it back unchanged.
 */
export function formatDecimalInput(
  value: number,
  locale: string = resolveLocale()
): string {
  if (!Number.isFinite(value)) return '';
  return String(value).replace('.', resolveDecimalSeparator(locale));
}

export function isNumericType(type: string): boolean {
  return (
    type === 'number' ||
    type === 'integer' ||
    type === 'bigint' ||
    type === 'numeric'
  );
}

export function formatValueByType(
  value: unknown,
  columnType: string,
  options?: FormatValueOptions
): string {
  const locale = options?.locale ?? resolveLocale();

  if (value === null || value === undefined) {
    return '';
  }

  if (columnType === 'date' && value instanceof Date) {
    return formatDataDate(value, locale);
  }

  if (isNumericType(columnType)) {
    return Number(value).toLocaleString(locale, {
      useGrouping: options?.useGrouping ?? true
    });
  }

  return String(value);
}
