import type { MissingPolicy, TemplateErrorCode } from './types.js'

// Frozen default data and Jinja grammar tables for the template module —
// constants are UPPER_SNAKE_CASE data, the sole home for module-scope literal
// defaults. `MAX_DEPTH` is imported directly from `@orkestrel/html` wherever
// depth bounds are enforced and is never redeclared here.

/**
 * Holds the single-pass `{{name}}` substitution pattern shared by
 * `Template#fill` and `Template#validate`.
 *
 * @remarks
 * Global-flagged, two-alternative pattern: a match of the first alternative
 * (`\{{` — a literal backslash followed by `{{`) emits a literal `{{`. A match
 * populating capture group 1 (`\{\{([^{}]+?)\}\}`) resolves the trimmed token
 * name without backtracking on unclosed whitespace runs. Every call site builds
 * a fresh `RegExp` from `.source` and `.flags`.
 */
export const FILL_PATTERN = /\\\{\{|\{\{([^{}]+?)\}\}/g

/**
 * Holds `'error'`, the default `missing` policy for `Template#fill` /
 * `TemplateManager#fill` when unspecified.
 */
export const DEFAULT_MISSING_POLICY: MissingPolicy = 'error'

/**
 * Holds `'en-US'`, the default `locale` for `Template#fill` /
 * `TemplateManager#fill` when unspecified.
 */
export const DEFAULT_LOCALE = 'en-US'

/**
 * Lists the prototype-pollution-unsafe field-path segments `'__proto__'`,
 * `'constructor'`, and `'prototype'` — a fill lookup refuses to resolve a path
 * containing one of them, treating the placeholder as unresolved.
 */
export const UNSAFE_FIELD_SEGMENTS: readonly string[] = Object.freeze([
	'__proto__',
	'constructor',
	'prototype',
])

/**
 * Lists every machine-readable error code admitted on a {@link TemplateError}.
 */
export const TEMPLATE_ERROR_CODES: readonly TemplateErrorCode[] = Object.freeze([
	'MISSING',
	'NOTFOUND',
	'INVALID',
	'CONFLICT',
	'FORMAT',
	'EVALUATION',
	'RAISE',
])

/**
 * Holds the regular-expression character class Python's `str.isspace` reports
 * as whitespace for Jinja whitespace markers, `lstrip_blocks`, `trim`, `rstrip`,
 * `lstrip`, and default `split`.
 */
export const TEMPLATE_SPACE =
	'[\\t-\\r\\x1c-\\x20\\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000]'

/**
 * Matches one root-level segment of a Jinja template source: a run of literal
 * text and the tag, comment, or unclosed delimiter that follows it.
 */
export const TEMPLATE_SEGMENT_PATTERN =
	/((?:[^{]|\{(?![{%#]))*)(?:(\{%[-+]?)((?:'(?:[^'\\]|\\[^])*'|"(?:[^"\\]|\\[^])*"|[^'"])*?)([-+]?%\})|(\{\{[-+]?)((?:'(?:[^'\\]|\\[^])*'|"(?:[^"\\]|\\[^])*"|[^'"])*?)(-?\}\})|(\{#[-+]?)([^]*?)([-+]?#\})|(\{[{%#])[^]*|$)/gy

/**
 * Matches one lexical token inside a Jinja template tag in lexer precedence
 * order: whitespace, float, integer, name, string literal, operator, or fault.
 */
export const TEMPLATE_TOKEN_PATTERN = new RegExp(
	`(${TEMPLATE_SPACE}+)|((?<!\\.)(?:\\d+_)*\\d+(?:(?:\\.(?:\\d+_)*\\d+)?[eE][-+]?(?:\\d+_)*\\d+|\\.(?:\\d+_)*\\d+))|(0[bB](?:_?[01])+|0[oO](?:_?[0-7])+|0[xX](?:_?[\\da-fA-F])+|[1-9](?:_?\\d)*|0(?:_?0)*)|([\\p{XID_Start}_]\\p{XID_Continue}*)|('(?:[^'\\\\]|\\\\[^])*'|"(?:[^"\\\\]|\\\\[^])*")|(\\/\\/|\\*\\*|==|!=|>=|<=|[-+/*%~[\\](){}<>=.:|,;])|([^])`,
	'gyu',
)

/**
 * Maps each Jinja built-in constant spelling to its runtime literal value.
 */
export const TEMPLATE_LITERALS = Object.freeze({
	true: true,
	false: false,
	none: null,
	True: true,
	False: false,
	None: null,
} as const)

/**
 * Lists the single-token comparison operators admitted in template expressions.
 */
export const TEMPLATE_COMPARISONS = Object.freeze(['==', '!=', '<', '>', '<=', '>='] as const)

/**
 * Maps each single-character Python `unicode-escape` sequence after `\` to its
 * decoded character.
 */
export const TEMPLATE_ESCAPES = Object.freeze({
	'\\': '\\',
	"'": "'",
	'"': '"',
	a: '\x07',
	b: '\b',
	f: '\f',
	n: '\n',
	r: '\r',
	t: '\t',
	v: '\v',
} as const)

/**
 * Lists the global Jinja and Hugging Face chat-template function names
 * recognized by the compiler, of which `raise_exception` and `namespace` are
 * admitted as calls.
 */
export const TEMPLATE_FUNCTIONS = Object.freeze([
	'raise_exception',
	'namespace',
	'strftime_now',
	'dict',
	'range',
	'lipsum',
	'cycler',
	'joiner',
] as const)

/**
 * Lists the Jinja `|` filters admitted by the template compiler and evaluator.
 */
export const TEMPLATE_FILTERS = Object.freeze([
	'trim',
	'length',
	'tojson',
	'items',
	'safe',
	'string',
] as const)

/**
 * Lists the Jinja `is` / `is not` tests admitted by the template compiler and
 * evaluator.
 */
export const TEMPLATE_TESTS = Object.freeze([
	'defined',
	'undefined',
	'none',
	'string',
	'mapping',
	'iterable',
	'sequence',
	'true',
	'false',
] as const)

/**
 * Lists the Python `str` methods admitted on string receivers in template
 * expressions.
 */
export const TEMPLATE_STRING_METHODS = Object.freeze([
	'startswith',
	'endswith',
	'split',
	'strip',
	'rstrip',
	'lstrip',
] as const)

/**
 * Lists Python attribute and method names on strings, lists, and mappings that
 * refuse bare property reads rather than returning unbound method objects.
 */
export const TEMPLATE_METHODS = Object.freeze({
	string: Object.freeze([
		'capitalize',
		'casefold',
		'center',
		'count',
		'encode',
		'endswith',
		'expandtabs',
		'find',
		'format',
		'format_map',
		'index',
		'isalnum',
		'isalpha',
		'isascii',
		'isdecimal',
		'isdigit',
		'isidentifier',
		'islower',
		'isnumeric',
		'isprintable',
		'isspace',
		'istitle',
		'isupper',
		'join',
		'ljust',
		'lower',
		'lstrip',
		'maketrans',
		'partition',
		'removeprefix',
		'removesuffix',
		'replace',
		'rfind',
		'rindex',
		'rjust',
		'rpartition',
		'rsplit',
		'rstrip',
		'split',
		'splitlines',
		'startswith',
		'strip',
		'swapcase',
		'title',
		'translate',
		'upper',
		'zfill',
	]),
	list: Object.freeze([
		'append',
		'clear',
		'copy',
		'count',
		'extend',
		'index',
		'insert',
		'pop',
		'remove',
		'reverse',
		'sort',
	]),
	mapping: Object.freeze([
		'clear',
		'copy',
		'fromkeys',
		'get',
		'items',
		'keys',
		'pop',
		'popitem',
		'setdefault',
		'update',
		'values',
	]),
})

/**
 * Lists the Jinja `loop` members refused by the template subset; `index`,
 * `index0`, `first`, `last`, `length`, `previtem`, and `nextitem` are admitted.
 */
export const TEMPLATE_LOOP_REFUSALS = Object.freeze([
	'revindex',
	'revindex0',
	'depth',
	'depth0',
	'cycle',
	'changed',
] as const)

/**
 * Maps each arithmetic operator outside the admitted template subset to the
 * feature label carried in its refusal context.
 */
export const TEMPLATE_OPERATOR_FEATURES = Object.freeze({
	'*': 'multiplication',
	'/': 'division',
	'//': 'floor division',
	'%': 'modulo',
	'**': 'power',
} as const)
