import { describe, expect, it } from 'vitest';
import { PROJECT_NAME_MAX_LENGTH } from '$lib/features/commons/constants/validation.config';
import {
  isProjectNameTooLong,
  sanitizeProjectName,
  sanitizeTextInput
} from '$lib/features/commons/utils/sanitize.utils';
import { generateProjectFilename } from '$lib/features/commons/utils/string.utils';
import { ProjectValidator } from '$lib/features/commons/utils/validation.utils';
import {
  generateCopyName,
  generateUniqueNameWithCounter
} from '$lib/features/commons/utils/naming.utils';

describe('sanitizeProjectName', () => {
  it('preserves a normal name', () => {
    expect(sanitizeProjectName('My Project')).toBe('My Project');
  });

  it('should keep the punctuation of a title, which only file names drop', () => {
    const title = 'Taux 2020/2024 : Nord/Sud, < 5 000 hab. "test"';

    expect(sanitizeProjectName(title)).toBe(title);
    expect(ProjectValidator.validateProjectName(title).isValid).toBe(true);
    expect(generateProjectFilename(title)).toMatch(
      /^taux-20202024-nordsud-5-000-hab\.-test-\d{4}-\d{2}-\d{2}\.kh$/
    );
  });

  it('collapses internal whitespace', () => {
    expect(sanitizeProjectName('foo   bar')).toBe('foo bar');
  });

  it('trims leading and trailing whitespace', () => {
    expect(sanitizeProjectName('  hello  ')).toBe('hello');
  });

  it('should cut a name to the length the validation announces', () => {
    const long = 'a'.repeat(PROJECT_NAME_MAX_LENGTH + 45);

    expect(sanitizeProjectName(long)).toHaveLength(PROJECT_NAME_MAX_LENGTH);
    expect(isProjectNameTooLong(long)).toBe(true);
    expect(ProjectValidator.validateProjectName(long).isValid).toBe(false);
    expect(
      ProjectValidator.validateProjectName(sanitizeProjectName(long)).isValid
    ).toBe(true);
  });

  it('returns empty string for empty input', () => {
    expect(sanitizeProjectName('')).toBe('');
  });

  it('returns empty string for non-string input', () => {
    expect(sanitizeProjectName(null as unknown as string)).toBe('');
  });
});

describe('sanitizeTextInput', () => {
  it('collapses whitespace and trims', () => {
    expect(sanitizeTextInput('  hello   world  ')).toBe('hello world');
  });

  it('can preserve spaces without trimming while typing', () => {
    expect(sanitizeTextInput('  hello   world  ', { trim: false })).toBe(
      '  hello   world  '
    );
  });

  it('truncates to 500 characters', () => {
    const long = 'x'.repeat(600);
    expect(sanitizeTextInput(long).length).toBeLessThanOrEqual(500);
  });

  it('returns empty string for empty input', () => {
    expect(sanitizeTextInput('')).toBe('');
  });
});

describe('generateUniqueNameWithCounter', () => {
  it('returns base name when no existing names', () => {
    expect(generateUniqueNameWithCounter('Map', [])).toBe('Map');
  });

  it('returns base name when no collision', () => {
    expect(generateUniqueNameWithCounter('Map', ['Other'])).toBe('Map');
  });

  it('appends (1) on exact match', () => {
    expect(generateUniqueNameWithCounter('Map', ['Map'])).toBe('Map (1)');
  });

  it('is case-insensitive for collision detection', () => {
    expect(generateUniqueNameWithCounter('map', ['Map'])).toBe('map (1)');
  });

  it('increments past existing counters', () => {
    expect(generateUniqueNameWithCounter('Map', ['Map', 'Map (1)'])).toBe(
      'Map (2)'
    );
  });

  it('finds max counter and adds 1', () => {
    expect(generateUniqueNameWithCounter('Map', ['Map (1)', 'Map (3)'])).toBe(
      'Map (4)'
    );
  });

  it('strips existing counter from input before resolving', () => {
    const result = generateUniqueNameWithCounter('Map (1)', ['Map (1)']);
    expect(result).toBe('Map (2)');
  });
});

describe('generateCopyName', () => {
  it('should name a new copy of a project like "Dupliquer le projet"', () => {
    const title = 'Pauvreté en Seine-Saint-Denis, 2023';

    expect(generateCopyName(title, ['Autre projet'])).toBe(title);
    expect(generateCopyName(title, [title])).toBe(`${title} (copie)`);
    expect(generateCopyName(title, [title, `${title} (copie)`])).toBe(
      `${title} (copie 2)`
    );
    expect(
      generateCopyName(title, [
        title,
        `${title} (copie)`,
        `${title} (copie 2)`,
        `${title} (copie 3)`
      ])
    ).toBe(`${title} (copie 4)`);
  });
});
