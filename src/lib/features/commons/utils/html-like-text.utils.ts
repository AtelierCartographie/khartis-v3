// Text from KML descriptions or web exports often carries HTML, read as its
// visible text. Only display markup is read that way: every tag names a
// display element and one of them closes or is void. Text with angle brackets
// (`A<B>C`, `<NA>`) and markup that is not text (`<script>`) stay as they are,
// and a value made of markup alone is never shown empty. The SQL macro
// `strip_html_text` builds the same rule from these sources.
const DISPLAY_HTML_ELEMENTS = [
  'a',
  'abbr',
  'b',
  'big',
  'blockquote',
  'body',
  'br',
  'caption',
  'center',
  'cite',
  'code',
  'col',
  'colgroup',
  'dd',
  'del',
  'div',
  'dl',
  'dt',
  'em',
  'font',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'head',
  'hr',
  'html',
  'i',
  'img',
  'ins',
  'li',
  'mark',
  'meta',
  'nobr',
  'ol',
  'p',
  'pre',
  'q',
  's',
  'small',
  'span',
  'strike',
  'strong',
  'sub',
  'sup',
  'table',
  'tbody',
  'td',
  'tfoot',
  'th',
  'thead',
  'tr',
  'tt',
  'u',
  'ul',
  'wbr'
];
const VOID_HTML_ELEMENTS = ['br', 'col', 'hr', 'img', 'meta', 'wbr'];

const TAG_ATTRIBUTES_SOURCE = '(?:\\s[^<>]*?)?/?>';

export const HTML_TAG_SOURCE = `</?[A-Za-z][A-Za-z0-9_:-]*${TAG_ATTRIBUTES_SOURCE}`;
export const DISPLAY_HTML_TAG_SOURCE = `</?(?:${DISPLAY_HTML_ELEMENTS.join('|')})${TAG_ATTRIBUTES_SOURCE}`;
export const HTML_STRUCTURE_SOURCE = `</[A-Za-z][A-Za-z0-9_:-]*\\s*>|<(?:${VOID_HTML_ELEMENTS.join('|')})${TAG_ATTRIBUTES_SOURCE}`;

const HTML_TAG_DETECTION_PATTERN = new RegExp(HTML_TAG_SOURCE);
const HTML_TAG_REPLACEMENT_PATTERN = new RegExp(HTML_TAG_SOURCE, 'g');
const DISPLAY_HTML_TAG_PATTERN = new RegExp(DISPLAY_HTML_TAG_SOURCE, 'gi');
const HTML_STRUCTURE_PATTERN = new RegExp(HTML_STRUCTURE_SOURCE, 'i');
const HTML_ENTITY_DETECTION_PATTERN = /&(nbsp|amp|lt|gt|quot|#39|apos);/i;
const HTML_ENTITY_REPLACEMENT_PATTERN = /&(nbsp|amp|lt|gt|quot|#39|apos);/gi;

const HTML_ENTITY_MAP: Record<string, string> = {
  nbsp: ' ',
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  '#39': "'",
  apos: "'"
};

const TEXT_LIKE_COLUMN_TYPES = new Set([
  'text',
  'string',
  'varchar',
  'char',
  'character',
  'character varying'
]);

function decodeHtmlLikeEntities(value: string): string {
  return value.replace(HTML_ENTITY_REPLACEMENT_PATTERN, (entity) => {
    const decoded = HTML_ENTITY_MAP[entity.slice(1, -1).toLowerCase()];
    return decoded ?? entity;
  });
}

function isDisplayMarkup(value: string): boolean {
  return (
    HTML_STRUCTURE_PATTERN.test(value) &&
    !HTML_TAG_DETECTION_PATTERN.test(
      value.replace(DISPLAY_HTML_TAG_PATTERN, '')
    )
  );
}

export function projectHtmlLikeText(value: string): string {
  if (!value) {
    return value;
  }

  const hasTags = HTML_TAG_DETECTION_PATTERN.test(value);
  if (hasTags && !isDisplayMarkup(value)) {
    return value;
  }
  if (!hasTags && !HTML_ENTITY_DETECTION_PATTERN.test(value)) {
    return value;
  }

  // Tags go before entities are decoded: escaped markup is text.
  const withoutTags = hasTags
    ? value.replace(HTML_TAG_REPLACEMENT_PATTERN, ' ')
    : value;
  const projected = decodeHtmlLikeEntities(withoutTags)
    .replace(/\s+/g, ' ')
    .trim();

  return projected || value;
}

export function projectHtmlLikeValue<T>(value: T): T {
  if (typeof value !== 'string') {
    return value;
  }

  return projectHtmlLikeText(value) as T;
}

export function isTextLikeColumnType(type: string | null | undefined): boolean {
  if (!type) {
    return false;
  }

  return TEXT_LIKE_COLUMN_TYPES.has(type.trim().toLowerCase());
}
