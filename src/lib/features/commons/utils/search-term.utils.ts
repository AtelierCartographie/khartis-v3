const GROUPING_CHARACTERS = /[\s\u00a0\u202f']/g;
const NUMERIC_TERM_PATTERN =
  /^[+-]?[\d\s\u00a0\u202f'.,]*\d[\d\s\u00a0\u202f'.,]*$/;

function countOf(text: string, char: string): number {
  return text.split(char).length - 1;
}

/**
 * Numbers are stored canonically (dot decimal, no grouping) but displayed
 * locale-formatted, so a typed term has to be brought back to the stored form
 * before it can match. The reading does not depend on the active locale, so a
 * stored filter means the same thing in French and in English: a separator
 * that appears once is the decimal one, a repeated separator groups digits,
 * and when both appear the last one is the decimal separator. Returns null when
 * the term is not numeric at all.
 */
export function toCanonicalNumericTerm(term: string): string | null {
  const trimmed = term.trim();
  if (!NUMERIC_TERM_PATTERN.test(trimmed)) {
    return null;
  }

  const withoutGrouping = trimmed.replace(GROUPING_CHARACTERS, '');
  const commaCount = countOf(withoutGrouping, ',');
  const dotCount = countOf(withoutGrouping, '.');

  let decimal: ',' | '.' | null = null;
  if (commaCount > 0 && dotCount > 0) {
    decimal =
      withoutGrouping.lastIndexOf(',') > withoutGrouping.lastIndexOf('.')
        ? ','
        : '.';
  } else if (commaCount === 1) {
    decimal = ',';
  } else if (dotCount === 1) {
    decimal = '.';
  }

  if (decimal === null) {
    return withoutGrouping.replace(/[.,]/g, '');
  }

  const grouping = decimal === ',' ? /\./g : /,/g;
  return withoutGrouping.replace(grouping, '').replace(decimal, '.');
}

/** Reads a typed number written with either a decimal comma or a decimal dot. */
export function parseDecimalInput(text: string): number | null {
  const canonical = toCanonicalNumericTerm(text);
  if (canonical === null) return null;
  const parsed = Number(canonical);
  return Number.isFinite(parsed) ? parsed : null;
}
