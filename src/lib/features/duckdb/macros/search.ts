import {
  DISPLAY_HTML_TAG_SOURCE,
  HTML_STRUCTURE_SOURCE,
  HTML_TAG_SOURCE
} from '$lib/features/commons/utils/html-like-text.utils';

/**
 * @constant {string} normalize_raw_text_macro
 * @description Legacy raw-text normalization used by destructive operations.
 * It preserves the previous behavior: trim, remove non-alphanumeric chars,
 * lowercase, then strip accents.
 */
const normalize_raw_text_macro = `CREATE OR REPLACE MACRO normalize_raw_text(s) AS (
	lower(strip_accents(regexp_replace(trim(coalesce(s::VARCHAR, '')), '[^a-zA-Z0-9]', ' ', 'g')))
);`;

/**
 * @constant {string} decode_html_entities_macro
 * @description Decodes the entities `projectHtmlLikeText` decodes, `&amp;`
 * last so that an escaped entity is decoded once.
 */
const decode_html_entities_macro = `CREATE OR REPLACE MACRO decode_html_entities(s) AS (
	regexp_replace(
		regexp_replace(
			regexp_replace(
				regexp_replace(
					regexp_replace(
						replace(
							regexp_replace(s, '&nbsp;', ' ', 'gi'),
							'&quot;',
							'"'
						),
						'&#39;',
						'''',
						'gi'
					),
					'&apos;',
					'''',
					'gi'
				),
				'&lt;',
				'<',
				'gi'
			),
			'&gt;',
			'>',
			'gi'
		),
		'&amp;',
		'&',
		'gi'
	)
);`;

const collapse_whitespace_macro = `CREATE OR REPLACE MACRO collapse_whitespace(s) AS (
	trim(regexp_replace(s, '\\s+', ' ', 'g'))
);`;

/**
 * @constant {string} strip_html_text_macro
 * @description Reads a value as the data table shows it
 * (`projectHtmlLikeText`): display markup becomes its visible text, any other
 * value keeps its characters. Whitespace is collapsed and trimmed.
 */
const strip_html_text_macro = `CREATE OR REPLACE MACRO strip_html_text(s) AS (
	CASE
		WHEN NOT regexp_matches(coalesce(s::VARCHAR, ''), '${HTML_TAG_SOURCE}')
			THEN collapse_whitespace(decode_html_entities(coalesce(s::VARCHAR, '')))
		WHEN regexp_matches(s::VARCHAR, '${HTML_STRUCTURE_SOURCE}', 'i')
			AND NOT regexp_matches(
				regexp_replace(s::VARCHAR, '${DISPLAY_HTML_TAG_SOURCE}', '', 'gi'),
				'${HTML_TAG_SOURCE}'
			)
			THEN coalesce(
				nullif(
					collapse_whitespace(
						decode_html_entities(
							regexp_replace(s::VARCHAR, '${HTML_TAG_SOURCE}', ' ', 'g')
						)
					),
					''
				),
				collapse_whitespace(s::VARCHAR)
			)
		ELSE collapse_whitespace(s::VARCHAR)
	END
);`;

/**
 * @constant {string} normalize_text_macro
 * @description Search normalization built on the HTML-aware projection.
 * It keeps the historic normalization steps after stripping HTML-like markup.
 */
const normalize_text_macro = `CREATE OR REPLACE MACRO normalize_text(s) AS (
	lower(strip_accents(regexp_replace(strip_html_text(s), '[^a-zA-Z0-9]', ' ', 'g')))
);`;

export const search_macros = [
  normalize_raw_text_macro,
  decode_html_entities_macro,
  collapse_whitespace_macro,
  strip_html_text_macro,
  normalize_text_macro
].join('\n');
