import { PROJECT_NAME_MAX_LENGTH } from '../constants/validation.config';

function collapseWhitespace(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

export function isProjectNameTooLong(name: string): boolean {
  return Array.from(collapseWhitespace(name)).length > PROJECT_NAME_MAX_LENGTH;
}

/**
 * A project name keeps what was typed, punctuation included: only its
 * whitespace is collapsed and its length bounded. Download names are derived
 * from it apart (`generateFilename`).
 */
export function sanitizeProjectName(name: string): string {
  if (!name || typeof name !== 'string') {
    return '';
  }

  return Array.from(collapseWhitespace(name))
    .slice(0, PROJECT_NAME_MAX_LENGTH)
    .join('')
    .trimEnd();
}

type SanitizeTextInputOptions = {
  trim?: boolean;
};

export function sanitizeTextInput(
  input: string,
  options: SanitizeTextInputOptions = {}
): string {
  if (!input || typeof input !== 'string') {
    return '';
  }

  const boundedInput =
    options.trim === false ? input : input.replace(/\s+/g, ' ').trim();

  return boundedInput.substring(0, 500);
}
