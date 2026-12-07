import { type UnzipFileInfo, type Unzipped, unzip } from 'fflate';

export interface XlsxSheetInfo {
  name: string;
  hidden: boolean;
  /** Uncompressed size of the sheet XML: a proxy for how much data it holds. */
  size: number;
}

export interface XlsxWorkbookInfo {
  /** Worksheets in workbook order; chart and dialog sheets are left out. */
  sheets: XlsxSheetInfo[];
  /** Serial dates count from 1904-01-01 instead of 1899-12-30. */
  date1904: boolean;
}

export type XlsxContainerKind = 'zip' | 'ole' | 'unknown';

const ZIP_MAGIC = [0x50, 0x4b];
// Compound File Binary: a legacy .xls, or any password-protected Office file.
const OLE_MAGIC = [0xd0, 0xcf, 0x11, 0xe0];

const ROOT_RELS = '_rels/.rels';
const DEFAULT_WORKBOOK = 'xl/workbook.xml';
const REL_TYPE_OFFICE_DOCUMENT = '/officeDocument';
const REL_TYPE_WORKSHEET = '/worksheet';

export async function detectXlsxContainer(
  file: Blob
): Promise<XlsxContainerKind> {
  const head = new Uint8Array(await file.slice(0, 4).arrayBuffer());
  const startsWith = (magic: number[]) =>
    magic.every((byte, index) => head[index] === byte);
  if (startsWith(ZIP_MAGIC)) return 'zip';
  if (startsWith(OLE_MAGIC)) return 'ole';
  return 'unknown';
}

const XML_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'"
};

function decodeXmlText(value: string): string {
  return value.replace(
    /&(#x[0-9a-f]+|#\d+|\w+);/gi,
    (match, entity: string) => {
      if (entity[0] === '#') {
        const code =
          entity[1].toLowerCase() === 'x'
            ? parseInt(entity.slice(2), 16)
            : parseInt(entity.slice(1), 10);
        return Number.isFinite(code) ? String.fromCodePoint(code) : match;
      }
      return XML_ENTITIES[entity] ?? match;
    }
  );
}

function readAttributes(tag: string): Map<string, string> {
  const attributes = new Map<string, string>();
  for (const match of tag.matchAll(
    /([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g
  )) {
    attributes.set(match[1], decodeXmlText(match[2] ?? match[3] ?? ''));
  }
  return attributes;
}

/** Elements by local name: some producers write prefixed tags (`<x:sheet>`). */
function findElements(xml: string, localName: string): Map<string, string>[] {
  const pattern = new RegExp(`<(?:[\\w.-]+:)?${localName}\\b([^>]*)>`, 'g');
  return [...xml.matchAll(pattern)].map((match) => readAttributes(match[1]));
}

function findRelationshipId(
  attributes: Map<string, string>
): string | undefined {
  for (const [key, value] of attributes) {
    if (/^[\w.-]+:id$/.test(key)) return value;
  }
  return undefined;
}

function resolvePartPath(baseDirectory: string, target: string): string {
  const segments = target.startsWith('/')
    ? []
    : baseDirectory.split('/').filter(Boolean);
  for (const segment of target.split('/')) {
    if (!segment || segment === '.') continue;
    if (segment === '..') segments.pop();
    else segments.push(segment);
  }
  return segments.join('/');
}

function relsPathFor(partPath: string): string {
  const slash = partPath.lastIndexOf('/');
  const directory = slash === -1 ? '' : partPath.slice(0, slash + 1);
  return `${directory}_rels/${partPath.slice(slash + 1)}.rels`;
}

function directoryOf(partPath: string): string {
  const slash = partPath.lastIndexOf('/');
  return slash === -1 ? '' : partPath.slice(0, slash);
}

function unzipParts(
  data: Uint8Array,
  wanted: (info: UnzipFileInfo) => boolean
): Promise<{ parts: Unzipped; sizes: Map<string, number> }> {
  const sizes = new Map<string, number>();
  return new Promise((resolve, reject) => {
    unzip(
      data,
      {
        filter: (info) => {
          sizes.set(info.name, info.originalSize);
          return wanted(info);
        }
      },
      (error, parts) => (error ? reject(error) : resolve({ parts, sizes }))
    );
  });
}

function decode(bytes: Uint8Array | undefined): string {
  return bytes ? new TextDecoder().decode(bytes) : '';
}

/**
 * Lists the worksheets of an .xlsx package. DuckDB's `read_xlsx` reads a
 * sheet by name but cannot enumerate them, so only the workbook part and its
 * relationships are inflated here; cell data stays for DuckDB.
 */
export async function readXlsxWorkbook(file: Blob): Promise<XlsxWorkbookInfo> {
  const data = new Uint8Array(await file.arrayBuffer());
  const { parts, sizes } = await unzipParts(
    data,
    (info) => info.name.endsWith('.rels') || /workbook\.xml$/i.test(info.name)
  );

  const officeDocument = findElements(decode(parts[ROOT_RELS]), 'Relationship')
    .find((rel) => rel.get('Type')?.endsWith(REL_TYPE_OFFICE_DOCUMENT))
    ?.get('Target');
  const workbookPath = officeDocument
    ? resolvePartPath('', officeDocument)
    : DEFAULT_WORKBOOK;
  const workbookXml = decode(parts[workbookPath]);

  const worksheetTargets = new Map<string, string>();
  for (const rel of findElements(
    decode(parts[relsPathFor(workbookPath)]),
    'Relationship'
  )) {
    const id = rel.get('Id');
    const target = rel.get('Target');
    if (id && target && rel.get('Type')?.endsWith(REL_TYPE_WORKSHEET)) {
      worksheetTargets.set(
        id,
        resolvePartPath(directoryOf(workbookPath), target)
      );
    }
  }

  const sheets: XlsxSheetInfo[] = [];
  for (const sheet of findElements(workbookXml, 'sheet')) {
    const name = sheet.get('name');
    const relationshipId = findRelationshipId(sheet);
    const target = relationshipId
      ? worksheetTargets.get(relationshipId)
      : undefined;
    if (!name || !target) continue;
    const state = sheet.get('state');
    sheets.push({
      name,
      hidden: state === 'hidden' || state === 'veryHidden',
      size: sizes.get(target) ?? 0
    });
  }

  const date1904 = findElements(workbookXml, 'workbookPr').some((pr) => {
    const value = pr.get('date1904');
    return value === '1' || value === 'true';
  });

  return { sheets, date1904 };
}

/** The visible worksheet holding the most data, the one to open by default. */
export function pickDefaultSheet(
  workbook: XlsxWorkbookInfo
): XlsxSheetInfo | undefined {
  const visible = workbook.sheets.filter((sheet) => !sheet.hidden);
  return [...visible].sort((a, b) => b.size - a.size)[0];
}
