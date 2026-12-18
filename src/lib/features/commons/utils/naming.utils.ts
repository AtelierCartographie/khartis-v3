import { m } from '$lib/paraglide/messages';

export function generateUniqueNameWithCounter(
  baseName: string,
  existingNames: string[]
): string {
  const baseMatch = baseName.match(/^(.*?)(?:\s*\((\d+)\))?$/);
  const cleanBaseName = baseMatch?.[1]?.trim() || baseName;
  const escapedBaseName = cleanBaseName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const counterPattern = new RegExp(`^${escapedBaseName}\\s*\\((\\d+)\\)$`);

  const existingNumbers: number[] = [];

  for (const name of existingNames) {
    const match = name.match(counterPattern);
    if (match) {
      existingNumbers.push(parseInt(match[1], 10));
    }
  }

  if (existingNumbers.length === 0) {
    const hasExactMatch = existingNames.some(
      (name) => name.toLowerCase() === cleanBaseName.toLowerCase()
    );
    if (hasExactMatch) {
      return `${cleanBaseName} (1)`;
    }
    return cleanBaseName;
  }

  const nextNumber = Math.max(...existingNumbers) + 1;
  return `${cleanBaseName} (${nextNumber})`;
}

/**
 * The name of a new copy of a project, as « Dupliquer le projet » names it:
 * the name itself while it is free, then « (copie) », « (copie 2) »…
 */
export function generateCopyName(
  baseName: string,
  existingNames: readonly string[]
): string {
  const taken = new Set(existingNames.map((name) => name.toLowerCase()));
  const isFree = (name: string) => !taken.has(name.toLowerCase());

  if (isFree(baseName)) {
    return baseName;
  }
  const firstCopy = `${baseName}${m.copy_suffix()}`;
  if (isFree(firstCopy)) {
    return firstCopy;
  }

  let count = 2;
  while (
    !isFree(`${baseName}${m.copy_suffix_numbered({ count: String(count) })}`)
  ) {
    count += 1;
  }
  return `${baseName}${m.copy_suffix_numbered({ count: String(count) })}`;
}
