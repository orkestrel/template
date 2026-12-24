import type { FieldPath } from '@orkestrel/contract'
import type { HTMLDocument, HTMLSanitizeOptions } from '@orkestrel/html'
import type {
	BlockNode,
	InlineNode,
	ListItemNode,
	MarkdownDocument,
	MarkdownNode,
} from '@orkestrel/markdown'
import type {
	TemplateDerivation,
	TemplateDocument,
	TemplateEvaluateOptions,
	TemplateExpression,
	TemplateFillContext,
	TemplateFillValues,
	TemplateHandlerMap,
	TemplateKeyword,
	TemplateLoop,
	TemplateMacro,
	TemplateNamespace,
	TemplateNode,
	TemplatePart,
	TemplatePlaceholder,
	TemplateRewriteHandler,
	TemplateRuntimeValue,
	TemplateScope,
	TemplateToken,
	TemplateTokenForm,
	TemplateTokenResolution,
} from './types.js'
import {
	isArray,
	isBoolean,
	isFiniteNumber,
	isMap,
	isObject,
	isRecord,
	isString,
	keyOf,
	resolveField,
} from '@orkestrel/contract'
import {
	createHTML,
	isHTMLNode,
	MAX_DEPTH,
	renderHTML,
	SAFE_URL_SCHEMES,
	sanitizeURL,
} from '@orkestrel/html'
import {
	coalesceText,
	flattenText,
	isBlockNode,
	isMarkdownNode,
	parseMarkdown,
	renderMarkdown,
} from '@orkestrel/markdown'
import {
	DEFAULT_LOCALE,
	DEFAULT_MISSING_POLICY,
	FILL_PATTERN,
	TEMPLATE_ESCAPES,
	TEMPLATE_FILTERS,
	TEMPLATE_FUNCTIONS,
	TEMPLATE_LITERALS,
	TEMPLATE_LOOP_REFUSALS,
	TEMPLATE_METHODS,
	TEMPLATE_SEGMENT_PATTERN,
	TEMPLATE_SPACE,
	TEMPLATE_STRING_METHODS,
	TEMPLATE_TESTS,
	TEMPLATE_TOKEN_PATTERN,
	UNSAFE_FIELD_SEGMENTS,
} from './constants.js'
import { TemplateError } from './errors.js'
import { isTemplateDocument, isTemplateNamespace } from './validators.js'

// Pure, class-free leaves for plain template filling, Jinja lexing and
// evaluation, AST traversal/fold/rewrite, and canonical source rendering.
// HTML sanitization on tree-valued fills routes through `@orkestrel/html`'s
// `createHTML` factory so no local class is imported here.

// === Plain placeholder leaves (0.0.17 contract + tree-valued fill)

/**
 * Formats a resolved fill value for substitution into a template's `content`.
 *
 * @remarks
 * A finite number renders with the given locale's thousand grouping through
 * `toLocaleString`. An `@orkestrel/html` node passes through `@orkestrel/html`'s
 * sanitize floor before rendering with `renderHTML`, and an `@orkestrel/markdown`
 * node renders with `renderMarkdown`. Every other value — including `null` —
 * String-coerces.
 *
 * @param value - The resolved value to format
 * @param locale - The locale used for finite-number formatting
 * @returns The formatted string
 *
 * @example
 * ```ts
 * import { formatValue } from '@orkestrel/template'
 *
 * formatValue(5010, 'en-US') // '5,010'
 * formatValue(null, 'en-US') // 'null'
 * ```
 */
export function formatValue(value: unknown, locale: string): string {
	if (isFiniteNumber(value)) return value.toLocaleString(locale)
	if (isHTMLNode(value)) {
		const document: HTMLDocument =
			value.category === 'document' ? value : { category: 'document', children: [value] }
		return renderHTML(createHTML(document).sanitize().document)
	}
	if (isMarkdownNode(value)) return renderMarkdown(value)
	return String(value)
}

/**
 * Resolves a field path against a fill-values record, refusing any path that
 * touches a prototype-pollution-unsafe segment.
 *
 * @param record - The fill-values record to resolve against
 * @param path - The field path — a single segment or a segment array
 * @returns The resolved value, or `undefined` when unresolved or the path is unsafe
 *
 * @example
 * ```ts
 * import { resolveSafeField } from '@orkestrel/template'
 *
 * resolveSafeField({ a: { b: 1 } }, ['a', 'b']) // 1
 * resolveSafeField({}, ['__proto__', 'polluted']) // undefined
 * ```
 */
export function resolveSafeField(record: TemplateFillValues, path: FieldPath): unknown {
	const segments = isArray(path) ? path : [path]
	if (segments.some((segment) => UNSAFE_FIELD_SEGMENTS.includes(segment))) return undefined
	return resolveField(record, path)
}

/**
 * Resolves one `{{name}}` token against the declared placeholders and the
 * fill-values record.
 *
 * @param record - The fill-values record the token resolves against
 * @param placeholders - The declared placeholders the token matches by name
 * @param token - The trimmed token text, without its `{{` / `}}` delimiters
 * @returns The {@link TemplateTokenResolution} for the token
 *
 * @example
 * ```ts
 * import { resolveToken } from '@orkestrel/template'
 *
 * resolveToken({ name: 'Ada' }, [], 'name').value // 'Ada'
 * resolveToken({}, [{ name: 'nickname', required: false }], 'nickname').required // false
 * ```
 */
export function resolveToken(
	record: TemplateFillValues,
	placeholders: readonly TemplatePlaceholder[],
	token: string,
): TemplateTokenResolution {
	const declared = placeholders.find((placeholder) => placeholder.name === token)
	const path = declared?.path ?? token.split('.')
	return {
		value: resolveSafeField(record, path),
		declared,
		required: declared === undefined || declared.required !== false,
	}
}

/**
 * Substitutes every `{{name}}` token in `content` in a single pass.
 *
 * @param content - The template content carrying `{{name}}` tokens
 * @param values - The values tokens resolve against
 * @param options - `missing` (default `'error'`), `locale` (default `'en-US'`), and declared `placeholders`
 * @returns The substituted content
 *
 * @example
 * ```ts
 * import { fillTemplate } from '@orkestrel/template'
 *
 * fillTemplate('Hi {{name}}', { name: 'Ada' }) // 'Hi Ada'
 * fillTemplate('Limit {{limit}}', { limit: 5010 }, { missing: 'empty' }) // 'Limit 5,010'
 * ```
 */
export function fillTemplate(
	content: string,
	values?: TemplateFillValues,
	options?: TemplateFillContext,
): string {
	const placeholders = options?.placeholders ?? []
	const missing = options?.missing ?? DEFAULT_MISSING_POLICY
	const locale = options?.locale ?? DEFAULT_LOCALE
	const record = values ?? {}

	const missingNames: string[] = []

	const pattern = new RegExp(FILL_PATTERN.source, FILL_PATTERN.flags)
	const result = content.replace(pattern, (matchText: string, rawToken: string | undefined) => {
		if (rawToken === undefined) return '{{'
		const token = rawToken.trim()

		const { value, declared, required } = resolveToken(record, placeholders, token)

		if (value !== undefined) return formatValue(value, locale)
		if (declared?.fallback !== undefined) return formatValue(declared.fallback, locale)

		if (missing === 'literal') return matchText
		if (missing === 'empty') return ''

		if (required && !missingNames.includes(token)) {
			missingNames.push(token)
		}
		return ''
	})

	if (missing === 'error' && missingNames.length > 0) {
		throw new TemplateError(
			'MISSING',
			`Missing required placeholder(s): ${missingNames.join(', ')}`,
			{ missing: missingNames },
		)
	}

	return result
}

// === Lexing, source normalization, and compiler diagnostics

/**
 * Quotes untrusted text for a template error message as a length-capped JSON
 * string literal.
 *
 * @param value - The raw text to quote
 * @returns The quoted diagnostic text
 *
 * @example
 * ```ts
 * import { quoteTemplateText } from '@orkestrel/template'
 *
 * quoteTemplateText('tojson') // '"tojson"'
 * ```
 */
export function quoteTemplateText(value: string): string {
	const clipped = value.length > 120 ? `${value.slice(0, 120)}...` : value
	return JSON.stringify(clipped)
}

/**
 * Normalizes a Jinja template source by converting every line ending to `\n`
 * and dropping one trailing line ending when present.
 *
 * @param source - The raw template source
 * @returns The normalized source text
 *
 * @example
 * ```ts
 * import { normalizeTemplateSource } from '@orkestrel/template'
 *
 * normalizeTemplateSource('Hi\r\n\r\n') // 'Hi\n'
 * ```
 */
export function normalizeTemplateSource(source: string): string {
	const lines = source.split(/\r\n|\r|\n/)
	return (lines.at(-1) === '' ? lines.slice(0, -1) : lines).join('\n')
}

/**
 * Trims literal template text between adjacent Jinja tags under `trim_blocks`
 * and `lstrip_blocks`, honoring `-` and `+` delimiter markers.
 *
 * @param text - The text between the two tags
 * @param closer - The closing delimiter of the preceding tag, or `''` at start
 * @param opener - The opening delimiter of the following tag, or `''` at end
 * @returns The trimmed text
 *
 * @example
 * ```ts
 * import { trimTemplateText } from '@orkestrel/template'
 *
 * trimTemplateText('\n  ', '%}', '{%') // ''
 * trimTemplateText('Hi \n', '}}', '{{-') // 'Hi'
 * ```
 */
export function trimTemplateText(text: string, closer: string, opener: string): string {
	const kept = closer.startsWith('-')
		? text.replace(new RegExp(`^${TEMPLATE_SPACE}+`, 'u'), '')
		: (closer === '%}' || closer === '#}') && text.startsWith('\n')
			? text.slice(1)
			: text
	if (opener.endsWith('-')) return kept.replace(new RegExp(`${TEMPLATE_SPACE}+$`, 'u'), '')
	if (opener !== '{%' && opener !== '{#') return kept
	const start = kept.lastIndexOf('\n') + 1
	const starting = closer === '' || text.slice(0, text.length - kept.length).endsWith('\n')
	return (start > 0 || starting) && new RegExp(`^${TEMPLATE_SPACE}+$`, 'u').test(kept.slice(start))
		? kept.slice(0, start)
		: kept
}

/**
 * Locates a UTF-16 offset in a template source as a 1-based `[line, column]` pair.
 *
 * @param starts - The starting offset of each line in ascending order
 * @param offset - The offset to locate
 * @returns The 1-based line and column
 *
 * @example
 * ```ts
 * import { locateTemplateOffset } from '@orkestrel/template'
 *
 * locateTemplateOffset([0, 4], 5) // [2, 2]
 * ```
 */
export function locateTemplateOffset(
	starts: readonly number[],
	offset: number,
): readonly [line: number, column: number] {
	const line = Math.max(
		0,
		starts.findLastIndex((start) => start <= offset),
	)
	return [line + 1, offset - (starts[line] ?? 0) + 1]
}

/**
 * Maps each character position of `normalizeTemplateSource(source)` back to its
 * UTF-16 offset in the original unnormalized source.
 *
 * @param source - The original unnormalized template source
 * @returns The normalized text and its boundary-to-original offset array
 *
 * @example
 * ```ts
 * import { mapTemplateOffsets } from '@orkestrel/template'
 *
 * mapTemplateOffsets('a\r\nb')[1] // [0, 1, 3, 4]
 * ```
 */
export function mapTemplateOffsets(
	source: string,
): readonly [normalized: string, offsets: readonly number[]] {
	const chars: string[] = []
	const offsets: number[] = []
	for (let index = 0; index < source.length; index += 1) {
		const code = source.charCodeAt(index)
		if (code === 10 && source.charCodeAt(index - 1) === 13) continue
		offsets.push(index)
		chars.push(code === 13 ? '\n' : (source[index] ?? ''))
	}
	const trailing = chars.at(-1) === '\n'
	const keptChars = trailing ? chars.slice(0, -1) : chars
	const keptOffsets = trailing ? offsets.slice(0, -1) : offsets
	const finalOffset = trailing ? (offsets.at(-1) ?? source.length) : source.length
	return [keptChars.join(''), [...keptOffsets, finalOffset]]
}

/**
 * Scans the interior of one Jinja tag into lexical tokens with original UTF-16
 * offsets and 1-based line and column positions.
 *
 * @param text - The tag interior between delimiters
 * @param offset - The normalized-source offset of the tag interior's start
 * @param starts - Line-start offsets in the normalized source
 * @param offsets - Boundary map from normalized offsets to original UTF-16 offsets
 * @returns The scanned tokens inside the tag
 *
 * @example
 * ```ts
 * import { scanTemplateTag } from '@orkestrel/template'
 *
 * scanTemplateTag(' loop.first ', 2, [0]).map((token) => token.text) // ['loop', '.', 'first']
 * ```
 */
export function scanTemplateTag(
	text: string,
	offset: number,
	starts: readonly number[],
	offsets?: readonly number[],
): readonly TemplateToken[] {
	const pattern = new RegExp(TEMPLATE_TOKEN_PATTERN.source, TEMPLATE_TOKEN_PATTERN.flags)
	return Array.from(text.matchAll(pattern)).flatMap((match): readonly TemplateToken[] => {
		const normalizedStart = offset + match.index
		const normalizedEnd = normalizedStart + match[0].length
		const [line, column] = locateTemplateOffset(starts, normalizedStart)
		const start = offsets?.[normalizedStart] ?? normalizedStart
		const end = offsets?.[normalizedEnd] ?? normalizedEnd
		if (match[1] !== undefined) return []
		if (match[7] !== undefined) {
			return [
				{
					token: 'fault',
					text: `holds the character ${quoteTemplateText(match[0])}, which starts no token`,
					line,
					column,
					start,
					end,
				},
			]
		}
		const token: TemplateTokenForm =
			match[2] !== undefined
				? 'float'
				: match[3] !== undefined
					? 'integer'
					: match[4] !== undefined
						? 'name'
						: match[5] !== undefined
							? 'string'
							: 'operator'
		return [{ token, text: match[0], line, column, start, end }]
	})
}

/**
 * Scans a raw Jinja template source into its token stream, including trimmed
 * text, comments, tag delimiters, inner tokens, and a closing `end` token.
 *
 * @param source - The template source
 * @returns The scanned tokens, ending with an `end` token
 *
 * @example
 * ```ts
 * import { scanTemplateTokens } from '@orkestrel/template'
 *
 * scanTemplateTokens('Hi {{ name }}').map((token) => token.token)
 * // ['text', 'variable', 'name', 'close', 'end']
 * ```
 */
export function scanTemplateTokens(source: string): readonly TemplateToken[] {
	const [normalized, offsets] = mapTemplateOffsets(source)
	const starts = [0, ...Array.from(normalized.matchAll(/\n/g), (match) => match.index + 1)]
	const pattern = new RegExp(TEMPLATE_SEGMENT_PATTERN.source, TEMPLATE_SEGMENT_PATTERN.flags)
	const segments = Array.from(normalized.matchAll(pattern))
	const tokens = segments.flatMap((segment, index): readonly TemplateToken[] => {
		const previous = segments[index - 1]
		const text = segment[1] ?? ''
		const opener = segment[2] ?? segment[5] ?? segment[8] ?? segment[11] ?? ''
		const kept = trimTemplateText(
			text,
			previous?.[4] ?? previous?.[7] ?? previous?.[10] ?? '',
			opener,
		)
		const [line, column] = locateTemplateOffset(starts, segment.index)
		const textStart = offsets[segment.index] ?? segment.index
		const textEnd = offsets[segment.index + text.length] ?? segment.index + text.length
		const leading: readonly TemplateToken[] =
			kept === ''
				? []
				: [{ token: 'text', text: kept, line, column, start: textStart, end: textEnd }]
		const tag = segment.index + text.length
		const [tagLine, tagColumn] = locateTemplateOffset(starts, tag)
		const tagStart = offsets[tag] ?? tag
		if (segment[11] !== undefined) {
			const subject = segment[11] === '{#' ? 'comment' : 'tag'
			return [
				...leading,
				{
					token: 'fault',
					text: `opens a ${subject} that never closes`,
					line: tagLine,
					column: tagColumn,
					start: tagStart,
					end: source.length,
				},
			]
		}
		if (segment[8] !== undefined && segment[9] !== undefined && segment[10] !== undefined) {
			const commentEnd = tag + segment[8].length + segment[9].length + segment[10].length
			return [
				...leading,
				{
					token: 'comment',
					text: segment[9],
					line: tagLine,
					column: tagColumn,
					start: tagStart,
					end: offsets[commentEnd] ?? commentEnd,
				},
			]
		}
		const inside = segment[3] ?? segment[6]
		const closer = segment[4] ?? segment[7]
		if (inside === undefined || closer === undefined) return leading
		const closeOffset = tag + opener.length + inside.length
		const [closeLine, closeColumn] = locateTemplateOffset(starts, closeOffset)
		const openEnd = offsets[tag + opener.length] ?? tag + opener.length
		const closeStart = offsets[closeOffset] ?? closeOffset
		const closeEnd = offsets[closeOffset + closer.length] ?? closeOffset + closer.length
		return [
			...leading,
			{
				token: segment[2] === undefined ? 'variable' : 'block',
				text: opener,
				line: tagLine,
				column: tagColumn,
				start: tagStart,
				end: openEnd,
			},
			...scanTemplateTag(inside, tag + opener.length, starts, offsets),
			{
				token: 'close',
				text: closer,
				line: closeLine,
				column: closeColumn,
				start: closeStart,
				end: closeEnd,
			},
		]
	})
	const [line, column] = locateTemplateOffset(starts, normalized.length)
	return [
		...tokens,
		{ token: 'end', text: '', line, column, start: source.length, end: source.length },
	]
}

/**
 * Builds a `FORMAT`-coded {@link TemplateError} anchored at a token's source location.
 *
 * @param token - The token locating the syntax or subset refusal
 * @param message - The diagnostic clause after "the template"
 * @param context - Additional context members carried beside `line`, `column`, `start`, and `end`
 * @returns The constructed {@link TemplateError}
 *
 * @example
 * ```ts
 * import { buildTemplateFormatError, scanTemplateTokens } from '@orkestrel/template'
 *
 * const [token] = scanTemplateTokens('{{ x }}')
 * buildTemplateFormatError(token, 'uses an unknown filter', { feature: 'unknown' }).code // 'FORMAT'
 * ```
 */
export function buildTemplateFormatError(
	token: TemplateToken,
	message: string,
	context?: Readonly<Record<string, unknown>>,
): TemplateError {
	return new TemplateError(
		'FORMAT',
		`At line ${token.line}, column ${token.column}, the template ${message}.`,
		{
			...context,
			line: token.line,
			column: token.column,
			start: token.start,
			end: token.end,
		},
	)
}

/**
 * Builds an `EVALUATION`-coded {@link TemplateError} for runtime evaluation refusals.
 *
 * @param message - The diagnostic clause after "The template"
 * @param context - Additional context members describing the failure
 * @returns The constructed {@link TemplateError}
 *
 * @example
 * ```ts
 * import { buildTemplateEvaluationError } from '@orkestrel/template'
 *
 * buildTemplateEvaluationError('adds a string to an integer').code // 'EVALUATION'
 * ```
 */
export function buildTemplateEvaluationError(
	message: string,
	context?: Readonly<Record<string, unknown>>,
): TemplateError {
	return new TemplateError('EVALUATION', `The template ${message}.`, context)
}

/**
 * Renders a scanned token into a readable label for syntax diagnostics.
 *
 * @param token - The token to describe
 * @returns The human-readable token description
 *
 * @example
 * ```ts
 * import { renderTemplateToken } from '@orkestrel/template'
 *
 * renderTemplateToken({ token: 'end', text: '', line: 1, column: 1, start: 0, end: 0 }) // 'the end of the template'
 * ```
 */
export function renderTemplateToken(token: TemplateToken): string {
	if (token.token === 'end') return 'the end of the template'
	if (token.token === 'text') return 'template text'
	if (token.token === 'comment') return 'a comment'
	return quoteTemplateText(token.text)
}

/**
 * Checks whether a scanned token matches an expected form and optional text.
 *
 * @param token - The token to inspect
 * @param form - The required token form
 * @param text - Optional exact text to match
 * @returns True if `token` matches; false otherwise
 *
 * @example
 * ```ts
 * import { matchesTemplateToken } from '@orkestrel/template'
 *
 * matchesTemplateToken({ token: 'name', text: 'in', line: 1, column: 1, start: 0, end: 2 }, 'name', 'in') // true
 * ```
 */
export function matchesTemplateToken(
	token: TemplateToken,
	form: TemplateTokenForm,
	text?: string,
): boolean {
	return token.token === form && (text === undefined || token.text === text)
}

/**
 * Reads the token at an index of a token stream, throwing on `fault` tokens or
 * an empty stream.
 *
 * @param tokens - The token stream
 * @param index - The index to read
 * @returns The resolved token
 *
 * @example
 * ```ts
 * import { readTemplateToken, scanTemplateTokens } from '@orkestrel/template'
 *
 * readTemplateToken(scanTemplateTokens('{{ x }}'), 1).text // 'x'
 * ```
 */
export function readTemplateToken(tokens: readonly TemplateToken[], index: number): TemplateToken {
	const token = tokens[index] ?? tokens.at(-1)
	if (token === undefined) {
		throw new TemplateError('INVALID', 'A template compiles from at least its end token.')
	}
	if (token.token === 'fault') throw buildTemplateFormatError(token, token.text)
	return token
}

/**
 * Refuses a token that does not match an expected form and optional text with a
 * `FORMAT`-coded {@link TemplateError}.
 *
 * @param tokens - The token stream
 * @param index - The index to validate
 * @param form - The required token form
 * @param text - Optional exact text to require
 *
 * @example
 * ```ts
 * import { checkTemplateToken, scanTemplateTokens } from '@orkestrel/template'
 *
 * checkTemplateToken(scanTemplateTokens('{{ x }}'), 1, 'name', 'x')
 * ```
 */
export function checkTemplateToken(
	tokens: readonly TemplateToken[],
	index: number,
	form: TemplateTokenForm,
	text?: string,
): void {
	const token = readTemplateToken(tokens, index)
	if (matchesTemplateToken(token, form, text)) return
	const expected =
		form === 'close'
			? 'the tag to close'
			: text === undefined
				? `a ${form}`
				: quoteTemplateText(text)
	throw buildTemplateFormatError(
		token,
		`expects ${expected} and finds ${renderTemplateToken(token)}`,
	)
}

/**
 * Consumes an optional trailing colon (where admitted) and closing tag delimiter.
 *
 * @param tokens - The token stream
 * @param index - The position after the tag's expression
 * @param colon - If `true`, admits one trailing colon before the closer; if `false`, requires the closer immediately
 * @returns The index after the closing delimiter
 *
 * @example
 * ```ts
 * import { checkTemplateClose, scanTemplateTokens } from '@orkestrel/template'
 *
 * checkTemplateClose(scanTemplateTokens('{% else: %}'), 2, true) // 4
 * ```
 */
export function checkTemplateClose(
	tokens: readonly TemplateToken[],
	index: number,
	colon: boolean,
): number {
	const token = readTemplateToken(tokens, index)
	if (matchesTemplateToken(token, 'operator', ',')) {
		throw buildTemplateFormatError(token, 'writes a tuple, which the subset does not admit', {
			feature: 'tuple',
		})
	}
	const start = colon && matchesTemplateToken(token, 'operator', ':') ? index + 1 : index
	checkTemplateToken(tokens, start, 'close')
	return start + 1
}

/**
 * Refuses template nesting deeper than `MAX_DEPTH` (`64`) with a `FORMAT`-coded
 * {@link TemplateError}.
 *
 * @param depth - The nesting level reached
 * @param token - The token locating the refusal
 *
 * @example
 * ```ts
 * import { checkTemplateDepth, scanTemplateTokens } from '@orkestrel/template'
 *
 * checkTemplateDepth(4, scanTemplateTokens('{{ x }}')[0])
 * ```
 */
export function checkTemplateDepth(depth: number, token: TemplateToken): void {
	if (depth <= MAX_DEPTH) return
	throw buildTemplateFormatError(token, `nests deeper than ${MAX_DEPTH} levels`, {
		limit: MAX_DEPTH,
	})
}

/**
 * Refuses an invalid assignment target name such as a literal, reserved global
 * function, or private `__`-prefixed identifier.
 *
 * @param token - The target token to validate
 *
 * @example
 * ```ts
 * import { checkTemplateTarget, scanTemplateTokens } from '@orkestrel/template'
 *
 * checkTemplateTarget(scanTemplateTokens('{% set count = 1 %}')[2])
 * ```
 */
export function checkTemplateTarget(token: TemplateToken): void {
	if (token.token !== 'name' || keyOf(TEMPLATE_LITERALS)(token.text)) {
		throw buildTemplateFormatError(
			token,
			`assigns to ${renderTemplateToken(token)}, which is not a name`,
		)
	}
	if (token.text.startsWith('__')) {
		throw buildTemplateFormatError(
			token,
			`assigns to the private name ${quoteTemplateText(token.text)}`,
			{ feature: 'private' },
		)
	}
	if (TEMPLATE_FUNCTIONS.some((name) => name === token.text)) {
		throw buildTemplateFormatError(
			token,
			`assigns to the function ${quoteTemplateText(token.text)}, which the subset does not admit`,
			{ feature: token.text },
		)
	}
}

/**
 * Refuses a compile-time read of a `loop` member listed in `TEMPLATE_LOOP_REFUSALS`.
 *
 * @param object - The target expression being indexed
 * @param key - The member key expression
 * @param token - The token locating the refusal
 *
 * @example
 * ```ts
 * import { checkTemplateLoopMember, scanTemplateTokens } from '@orkestrel/template'
 *
 * checkTemplateLoopMember(
 *   { term: 'name', name: 'loop' },
 *   { term: 'literal', value: 'previtem' },
 *   scanTemplateTokens('{{ loop.previtem }}')[1],
 * )
 * ```
 */
export function checkTemplateLoopMember(
	object: TemplateExpression,
	key: TemplateExpression,
	token: TemplateToken,
): void {
	if (object.term !== 'name' || object.name !== 'loop' || key.term !== 'literal') return
	const name = key.value
	if (!TEMPLATE_LOOP_REFUSALS.some((member) => member === name)) return
	throw buildTemplateFormatError(
		token,
		`reads ${quoteTemplateText(`loop.${String(name)}`)}, which the subset does not admit`,
		{ feature: `loop.${String(name)}` },
	)
}

/**
 * Decodes a quoted Jinja string token using Python `unicode-escape` rules.
 *
 * @param token - The string literal token including quotes
 * @returns The decoded string value
 *
 * @example
 * ```ts
 * import { decodeTemplateString, scanTemplateTokens } from '@orkestrel/template'
 *
 * decodeTemplateString(scanTemplateTokens("{{ 'a\\nb' }}")[1]) // 'a\nb'
 * ```
 */
export function decodeTemplateString(token: TemplateToken): string {
	return token.text
		.slice(1, -1)
		.replace(
			/\\(x[\da-fA-F]{2}|u[\da-fA-F]{4}|U[\da-fA-F]{8}|[0-7]{1,3}|N\{[^}]*\}|[^])/gu,
			(escape: string, body: string) => {
				const lead = body[0] ?? ''
				if (body.length > 1 && lead === 'N') {
					throw buildTemplateFormatError(
						token,
						`writes the named escape ${quoteTemplateText(escape)}, which the subset does not admit`,
						{ feature: 'named escape' },
					)
				}
				if (body.length > 1 && (lead === 'x' || lead === 'u' || lead === 'U')) {
					const point = Number.parseInt(body.slice(1), 16)
					if (point > 0x10ffff) {
						throw buildTemplateFormatError(
							token,
							`writes the escape ${quoteTemplateText(escape)}, past U+10FFFF`,
						)
					}
					return String.fromCodePoint(point)
				}
				if (/^[0-7]/u.test(body)) return String.fromCodePoint(Number.parseInt(body, 8))
				if (body === 'x' || body === 'u' || body === 'U' || body === 'N') {
					throw buildTemplateFormatError(
						token,
						`writes the truncated escape ${quoteTemplateText(escape)}`,
					)
				}
				if (body === '\n') return ''
				if (keyOf(TEMPLATE_ESCAPES)(body)) return TEMPLATE_ESCAPES[body]
				const point = body.codePointAt(0) ?? 0
				if (point < 0x80) return escape
				const hex = point.toString(16)
				return point < 0x100
					? `\\x${hex.padStart(2, '0')}`
					: point < 0x10000
						? `\\u${hex.padStart(4, '0')}`
						: `\\U${hex.padStart(8, '0')}`
			},
		)
}

/**
 * Decodes an `integer` or `float` token as Jinja reads numeric literals.
 *
 * @param token - The numeric literal token
 * @returns The decoded finite number
 *
 * @example
 * ```ts
 * import { decodeTemplateNumber, scanTemplateTokens } from '@orkestrel/template'
 *
 * decodeTemplateNumber(scanTemplateTokens('{{ 0x1F }}')[1]) // 31
 * ```
 */
export function decodeTemplateNumber(token: TemplateToken): number {
	const value = Number(token.text.replaceAll('_', ''))
	if (token.token === 'integer' && !Number.isSafeInteger(value)) {
		throw buildTemplateFormatError(
			token,
			`writes the integer ${quoteTemplateText(token.text)}, past the integers JavaScript holds exactly`,
			{ feature: 'big integer' },
		)
	}
	if (token.token === 'float' && Number.isInteger(value)) {
		throw buildTemplateFormatError(
			token,
			`writes the float ${quoteTemplateText(token.text)}, whose whole value the subset holds as an integer`,
			{ feature: 'whole float' },
		)
	}
	if (Number.isNaN(value)) {
		throw buildTemplateFormatError(
			token,
			`expects a number and finds ${renderTemplateToken(token)}`,
		)
	}
	return value
}

// === Runtime value normalization, operators, filters, tests, and methods

/**
 * Normalizes a caller-supplied value into a runtime {@link TemplateRuntimeValue},
 * converting plain objects to string-keyed `Map`s while preserving `HTMLNode`,
 * `MarkdownNode`, and `TemplateNamespace` instances and capping depth at `MAX_DEPTH`.
 *
 * @param value - The value to normalize
 * @param depth - Current recursion depth. Default: `0`
 * @param ancestors - Ancestor set used to guard against cycles
 * @returns The normalized runtime value
 *
 * @example
 * ```ts
 * import { normalizeTemplateValue } from '@orkestrel/template'
 *
 * normalizeTemplateValue({ role: 'user' }) // Map { 'role' => 'user' }
 * ```
 */
export function normalizeTemplateValue(
	value: unknown,
	depth = 0,
	ancestors: WeakSet<object> = new WeakSet(),
): TemplateRuntimeValue {
	if (
		value === undefined ||
		value === null ||
		isBoolean(value) ||
		typeof value === 'number' ||
		isString(value)
	) {
		return value
	}
	if (isHTMLNode(value) || isMarkdownNode(value) || isTemplateNamespace(value)) return value
	if (depth > MAX_DEPTH) {
		throw buildTemplateEvaluationError(`nests runtime values deeper than ${MAX_DEPTH} levels`, {
			limit: MAX_DEPTH,
		})
	}
	if (isArray(value)) {
		if (ancestors.has(value)) {
			throw buildTemplateEvaluationError('encounters a cyclic list in runtime values', {
				feature: 'cycle',
			})
		}
		ancestors.add(value)
		try {
			return value.map((item) => normalizeTemplateValue(item, depth + 1, ancestors))
		} finally {
			ancestors.delete(value)
		}
	}
	if (isMap(value)) {
		if (ancestors.has(value)) {
			throw buildTemplateEvaluationError('encounters a cyclic mapping in runtime values', {
				feature: 'cycle',
			})
		}
		ancestors.add(value)
		try {
			const entries: Array<readonly [string, TemplateRuntimeValue]> = []
			for (const [entryKey, entryValue] of value.entries()) {
				if (isString(entryKey) && entryValue !== undefined) {
					entries.push([entryKey, normalizeTemplateValue(entryValue, depth + 1, ancestors)])
				}
			}
			return new Map(entries)
		} finally {
			ancestors.delete(value)
		}
	}
	if (isRecord(value)) {
		if (ancestors.has(value)) {
			throw buildTemplateEvaluationError('encounters a cyclic record in runtime values', {
				feature: 'cycle',
			})
		}
		ancestors.add(value)
		try {
			const entries: Array<readonly [string, TemplateRuntimeValue]> = []
			for (const [entryKey, entryValue] of Object.entries(value)) {
				if (entryValue !== undefined) {
					entries.push([entryKey, normalizeTemplateValue(entryValue, depth + 1, ancestors)])
				}
			}
			return new Map(entries)
		} finally {
			ancestors.delete(value)
		}
	}
	return String(value)
}

/**
 * Checks whether a runtime value is a compiled {@link TemplateMacro} closure.
 *
 * @param value - The runtime value to inspect
 * @returns True if `value` is a macro closure; false otherwise
 *
 * @example
 * ```ts
 * import { isTemplateMacro } from '@orkestrel/template'
 *
 * isTemplateMacro('text') // false
 * ```
 */
export function isTemplateMacro(value: unknown): value is TemplateMacro {
	return (
		isObject(value) &&
		!isArray(value) &&
		!isMap(value) &&
		Reflect.get(value, 'macro') === true &&
		isString(Reflect.get(value, 'name'))
	)
}

/**
 * Checks whether a runtime value is a `for` {@link TemplateLoop} state record.
 *
 * @param value - The runtime value to inspect
 * @returns True if `value` is a loop state record; false otherwise
 *
 * @example
 * ```ts
 * import { isTemplateLoop } from '@orkestrel/template'
 *
 * isTemplateLoop({ index0: 0, length: 1, previtem: undefined, nextitem: undefined }) // true
 * ```
 */
export function isTemplateLoop(value: unknown): value is TemplateLoop {
	return (
		isObject(value) &&
		!isArray(value) &&
		!isMap(value) &&
		!isTemplateNamespace(value) &&
		!isTemplateMacro(value) &&
		!isHTMLNode(value) &&
		!isMarkdownNode(value) &&
		typeof Reflect.get(value, 'index0') === 'number' &&
		typeof Reflect.get(value, 'length') === 'number'
	)
}

/**
 * Renders the Python-equivalent type label of a runtime value for diagnostics.
 *
 * @param value - The runtime value to describe
 * @returns The type description
 *
 * @example
 * ```ts
 * import { renderTemplateType } from '@orkestrel/template'
 *
 * renderTemplateType(new Map()) // 'a mapping'
 * ```
 */
export function renderTemplateType(value: TemplateRuntimeValue): string {
	if (value === undefined) return 'an undefined value'
	if (value === null) return 'none'
	if (typeof value === 'boolean') return 'a boolean'
	if (typeof value === 'number') return Number.isInteger(value) ? 'an integer' : 'a float'
	if (typeof value === 'string') return 'a string'
	if (isHTMLNode(value)) return 'an HTML node'
	if (isMarkdownNode(value)) return 'a Markdown node'
	if (isArray(value)) return 'a list'
	if (isMap(value)) return 'a mapping'
	if (isTemplateNamespace(value)) return 'a namespace'
	if (isTemplateMacro(value)) return 'a macro'
	return 'a loop'
}

/**
 * Renders a finite or special number using Python `str` formatting.
 *
 * @param value - The number to format
 * @returns The Python-formatted numeric text
 *
 * @example
 * ```ts
 * import { renderTemplateNumber } from '@orkestrel/template'
 *
 * renderTemplateNumber(0.00001) // '1e-05'
 * ```
 */
export function renderTemplateNumber(value: number): string {
	if (Number.isNaN(value)) return 'nan'
	if (value === Infinity) return 'inf'
	if (value === -Infinity) return '-inf'
	if (Number.isInteger(value)) return Object.is(value, -0) ? '0' : String(value)
	const [digits = '', power = '0'] = value.toExponential().split('e')
	const exponent = Number(power)
	if (exponent >= -4 && exponent < 16) return String(value)
	return `${digits}e${exponent < 0 ? '-' : '+'}${String(Math.abs(exponent)).padStart(2, '0')}`
}

/**
 * Renders a runtime template value as string output using Python/Jinja rules,
 * sanitizing `HTMLNode`s through `@orkestrel/html` and rendering `MarkdownNode`s
 * through `@orkestrel/markdown`.
 *
 * @param value - The runtime value to render
 * @returns The rendered text
 *
 * @example
 * ```ts
 * import { renderTemplateValue } from '@orkestrel/template'
 *
 * renderTemplateValue(true) // 'True'
 * renderTemplateValue(null) // 'None'
 * ```
 */
export function renderTemplateValue(value: TemplateRuntimeValue): string {
	if (typeof value === 'string') return value
	if (value === undefined) return ''
	if (value === null) return 'None'
	if (typeof value === 'boolean') return value ? 'True' : 'False'
	if (typeof value === 'number') return renderTemplateNumber(value)
	if (isHTMLNode(value)) {
		const document: HTMLDocument =
			value.category === 'document' ? value : { category: 'document', children: [value] }
		return renderHTML(createHTML(document).sanitize().document)
	}
	if (isMarkdownNode(value)) return renderMarkdown(value)
	throw buildTemplateEvaluationError(
		`prints ${renderTemplateType(value)}, which Python prints as its repr and the subset does not`,
		{ feature: 'repr' },
	)
}

/**
 * Serializes a runtime template value to deterministic JSON matching `minja`
 * and Python `json.dumps` (`", "` and `": "` separators, insertion key order,
 * unescaped non-ASCII Unicode).
 *
 * @param value - The runtime value to serialize
 * @param depth - Current recursion depth. Default: `0`
 * @param ancestors - Ancestor set used to guard against cycles
 * @returns The serialized JSON string
 *
 * @example
 * ```ts
 * import { serializeTemplateJSON } from '@orkestrel/template'
 *
 * serializeTemplateJSON(new Map([['b', true], ['a', [1, 2]]])) // '{"b": true, "a": [1, 2]}'
 * ```
 */
export function serializeTemplateJSON(
	value: TemplateRuntimeValue,
	depth = 0,
	ancestors: WeakSet<object> = new WeakSet(),
): string {
	if (depth > MAX_DEPTH) {
		throw buildTemplateEvaluationError(`serializes JSON deeper than ${MAX_DEPTH} levels`, {
			limit: MAX_DEPTH,
		})
	}
	if (value === null || value === undefined) return 'null'
	if (typeof value === 'boolean') return value ? 'true' : 'false'
	if (typeof value === 'number') {
		if (!Number.isFinite(value)) {
			throw buildTemplateEvaluationError('serializes a non-finite number to JSON', {
				feature: 'tojson',
			})
		}
		return Object.is(value, -0) ? '0' : String(value)
	}
	if (typeof value === 'string') return JSON.stringify(value)
	if (isArray(value)) {
		if (ancestors.has(value)) {
			throw buildTemplateEvaluationError('serializes a cyclic list to JSON', { feature: 'tojson' })
		}
		ancestors.add(value)
		try {
			const items = value.map((item) => serializeTemplateJSON(item, depth + 1, ancestors))
			return `[${items.join(', ')}]`
		} finally {
			ancestors.delete(value)
		}
	}
	if (isMap(value) || isTemplateNamespace(value)) {
		const map = isTemplateNamespace(value) ? value.values : value
		if (ancestors.has(map)) {
			throw buildTemplateEvaluationError('serializes a cyclic mapping to JSON', {
				feature: 'tojson',
			})
		}
		ancestors.add(map)
		try {
			const pairs = Array.from(map.entries()).map(
				([entryKey, entryValue]) =>
					`${JSON.stringify(entryKey)}: ${serializeTemplateJSON(entryValue, depth + 1, ancestors)}`,
			)
			return `{${pairs.join(', ')}}`
		} finally {
			ancestors.delete(map)
		}
	}
	throw buildTemplateEvaluationError(
		`serializes ${renderTemplateType(value)} to JSON, which is not JSON-serializable`,
		{ feature: 'tojson' },
	)
}

/**
 * Checks whether a runtime template value is truthy under Python `bool` rules.
 *
 * @param value - The value to test
 * @returns True if truthy; false otherwise
 *
 * @example
 * ```ts
 * import { matchesTemplateTruth } from '@orkestrel/template'
 *
 * matchesTemplateTruth('') // false
 * matchesTemplateTruth([0]) // true
 * ```
 */
export function matchesTemplateTruth(value: TemplateRuntimeValue): boolean {
	if (value === undefined || value === null) return false
	if (typeof value === 'boolean') return value
	if (typeof value === 'number') return value !== 0
	if (typeof value === 'string') return value.length > 0
	if (isHTMLNode(value) || isMarkdownNode(value) || isTemplateMacro(value)) return true
	if (isArray(value)) return value.length > 0
	if (isMap(value)) return value.size > 0
	if (isTemplateNamespace(value)) return value.values.size > 0
	return value.length > 0
}

/**
 * Checks whether two runtime template values are equal under Python `==` rules.
 *
 * @param left - The first value
 * @param right - The second value
 * @returns True if equal; false otherwise
 *
 * @example
 * ```ts
 * import { matchesTemplateEqual } from '@orkestrel/template'
 *
 * matchesTemplateEqual(true, 1) // true
 * matchesTemplateEqual('1', 1) // false
 * ```
 */
export function matchesTemplateEqual(
	left: TemplateRuntimeValue,
	right: TemplateRuntimeValue,
): boolean {
	if (
		(typeof left === 'number' || typeof left === 'boolean') &&
		(typeof right === 'number' || typeof right === 'boolean')
	) {
		return Number(left) === Number(right)
	}
	if (isArray(left)) {
		return (
			isArray(right) &&
			left.length === right.length &&
			left.every((item, index) => matchesTemplateEqual(item, right[index]))
		)
	}
	if (isMap(left)) {
		return (
			isMap(right) &&
			left.size === right.size &&
			Array.from(left).every(
				([key, item]) => right.has(key) && matchesTemplateEqual(item, right.get(key)),
			)
		)
	}
	return left === right
}

/**
 * Compares two runtime template values for ordering under Python `<` rules.
 *
 * @param left - The first value
 * @param right - The second value
 * @returns Negative when `left < right`, positive when `left > right`, and `0` when equal
 *
 * @example
 * ```ts
 * import { compareTemplateValues } from '@orkestrel/template'
 *
 * compareTemplateValues(1, 2) < 0 // true
 * ```
 */
export function compareTemplateValues(
	left: TemplateRuntimeValue,
	right: TemplateRuntimeValue,
): number {
	if (
		(typeof left === 'number' || typeof left === 'boolean') &&
		(typeof right === 'number' || typeof right === 'boolean')
	) {
		return Number(left) < Number(right) ? -1 : Number(left) > Number(right) ? 1 : 0
	}
	if (typeof left === 'string' && typeof right === 'string') {
		const one = Array.from(left, (character) => character.codePointAt(0) ?? 0)
		const two = Array.from(right, (character) => character.codePointAt(0) ?? 0)
		const index = one.findIndex((point, position) => point !== two[position])
		if (index === -1) return one.length - two.length
		return (one[index] ?? 0) - (two[index] ?? -1)
	}
	throw buildTemplateEvaluationError(
		`orders ${renderTemplateType(left)} against ${renderTemplateType(right)}, which the subset does not admit`,
		{ feature: 'ordering' },
	)
}

/**
 * Checks whether a container holds a value under Python `in` rules.
 *
 * @param value - The value to look for
 * @param container - The container to inspect
 * @returns True if `container` contains `value`; false otherwise
 *
 * @example
 * ```ts
 * import { matchesTemplateMember } from '@orkestrel/template'
 *
 * matchesTemplateMember('tool', 'tool_calls') // true
 * ```
 */
export function matchesTemplateMember(
	value: TemplateRuntimeValue,
	container: TemplateRuntimeValue,
): boolean {
	if (container === undefined) return false
	if (typeof container === 'string' && typeof value === 'string') {
		if (value.isWellFormed()) return container.includes(value)
		return `,${Array.from(container, (character) => character.codePointAt(0)).join(',')},`.includes(
			`,${Array.from(value, (character) => character.codePointAt(0)).join(',')},`,
		)
	}
	if (isArray(container)) return container.some((item) => matchesTemplateEqual(value, item))
	if (isMap(container) && !isArray(value) && !isMap(value) && !isTemplateNamespace(value)) {
		return typeof value === 'string' && container.has(value)
	}
	if (
		isTemplateNamespace(container) &&
		!isArray(value) &&
		!isMap(value) &&
		!isTemplateNamespace(value)
	) {
		return typeof value === 'string' && container.values.has(value)
	}
	throw buildTemplateEvaluationError(
		`looks for ${renderTemplateType(value)} in ${renderTemplateType(container)}, which the subset does not admit`,
		{ feature: 'membership' },
	)
}

/**
 * Adds two runtime template values under Python `+` rules for strings, numbers, and lists.
 *
 * @param left - The first operand
 * @param right - The second operand
 * @returns The sum or concatenation
 *
 * @example
 * ```ts
 * import { addTemplateValues } from '@orkestrel/template'
 *
 * addTemplateValues('<|im_start|>', 'user') // '<|im_start|>user'
 * ```
 */
export function addTemplateValues(
	left: TemplateRuntimeValue,
	right: TemplateRuntimeValue,
): TemplateRuntimeValue {
	if (typeof left === 'string' && typeof right === 'string') return left + right
	if (isArray(left) && isArray(right)) return [...left, ...right]
	if (typeof left === 'number' && typeof right === 'number') {
		const sum = left + right
		if (Number.isInteger(left) && Number.isInteger(right)) {
			if (Number.isSafeInteger(sum)) return sum
			throw buildTemplateEvaluationError(
				'adds integers past the integers JavaScript holds exactly',
				{ feature: 'big integer' },
			)
		}
		if (!Number.isInteger(sum)) return sum
		throw buildTemplateEvaluationError(
			`adds floats to the whole value ${String(sum)}, which Python prints as a float`,
			{ feature: 'whole float' },
		)
	}
	throw buildTemplateEvaluationError(
		`adds ${renderTemplateType(right)} to ${renderTemplateType(left)}, which the subset does not admit`,
		{ feature: 'addition' },
	)
}

/**
 * Subtracts two numeric runtime template values under Python `-` rules.
 *
 * @param left - The left numeric operand
 * @param right - The right numeric operand
 * @returns The numeric difference
 *
 * @example
 * ```ts
 * import { subtractTemplateValues } from '@orkestrel/template'
 *
 * subtractTemplateValues(5, 1) // 4
 * ```
 */
export function subtractTemplateValues(
	left: TemplateRuntimeValue,
	right: TemplateRuntimeValue,
): number {
	if (typeof left === 'number' && typeof right === 'number') {
		const difference = left - right
		if (Number.isInteger(left) && Number.isInteger(right)) {
			if (Number.isSafeInteger(difference)) return Object.is(difference, -0) ? 0 : difference
			throw buildTemplateEvaluationError(
				'subtracts integers past the integers JavaScript holds exactly',
				{ feature: 'big integer' },
			)
		}
		if (!Number.isInteger(difference)) return difference
		throw buildTemplateEvaluationError(
			`subtracts floats to the whole value ${String(difference)}, which Python prints as a float`,
			{ feature: 'whole float' },
		)
	}
	throw buildTemplateEvaluationError(
		`subtracts ${renderTemplateType(right)} from ${renderTemplateType(left)}, which the subset does not admit`,
		{ feature: 'subtraction' },
	)
}

/**
 * Applies unary `-` or `+` to a numeric runtime template value.
 *
 * @param operator - `'-'` for negation or `'+'` for numeric identity
 * @param value - The numeric operand
 * @returns The resulting number
 *
 * @example
 * ```ts
 * import { negateTemplateValue } from '@orkestrel/template'
 *
 * negateTemplateValue('-', 1) // -1
 * ```
 */
export function negateTemplateValue(operator: '-' | '+', value: TemplateRuntimeValue): number {
	if (typeof value !== 'number') {
		const feature = operator === '-' ? 'unary minus' : 'unary plus'
		throw buildTemplateEvaluationError(
			`applies ${feature} to ${renderTemplateType(value)}, which the subset does not admit`,
			{ feature },
		)
	}
	if (operator === '+') return value
	const negated = -value
	if (Number.isInteger(value) && !Number.isSafeInteger(negated)) {
		throw buildTemplateEvaluationError(
			'negates an integer past the integers JavaScript holds exactly',
			{ feature: 'big integer' },
		)
	}
	return Object.is(negated, -0) ? 0 : negated
}

/**
 * Reads a member or index of a runtime template value under sandboxed Jinja rules,
 * supporting negative sequence indexing, `TemplateNamespace` properties, and
 * `loop.previtem` / `loop.nextitem`.
 *
 * @param object - The object or sequence to read from
 * @param key - The member name or integer index
 * @returns The resolved member value, or `undefined` when absent
 *
 * @example
 * ```ts
 * import { readTemplateMember } from '@orkestrel/template'
 *
 * readTemplateMember(['a', 'b'], -1) // 'b'
 * ```
 */
export function readTemplateMember(
	object: TemplateRuntimeValue,
	key: TemplateRuntimeValue,
): TemplateRuntimeValue {
	if (object === undefined) {
		throw buildTemplateEvaluationError(
			`reads the member ${typeof key === 'string' ? quoteTemplateText(key) : renderTemplateType(key)} of an undefined value, which Jinja refuses`,
			{ feature: 'undefined' },
		)
	}
	if (typeof key === 'string' && key.startsWith('__')) {
		throw buildTemplateEvaluationError(`reads the private member ${quoteTemplateText(key)}`, {
			feature: 'private',
		})
	}
	if (object === null) return undefined
	if (typeof object === 'number' || typeof object === 'boolean') {
		if (typeof key !== 'string') return undefined
		throw buildTemplateEvaluationError(
			`reads the attribute ${quoteTemplateText(key)} of ${renderTemplateType(object)}`,
			{ feature: 'attribute' },
		)
	}
	if (isTemplateNamespace(object)) {
		return typeof key === 'string' ? object.values.get(key) : undefined
	}
	const methods =
		typeof object === 'string'
			? TEMPLATE_METHODS.string
			: isArray(object)
				? TEMPLATE_METHODS.list
				: isMap(object)
					? TEMPLATE_METHODS.mapping
					: []
	if (typeof key === 'string' && methods.includes(key)) {
		throw buildTemplateEvaluationError(
			`reads the method ${quoteTemplateText(key)} of ${renderTemplateType(object)}, which the subset does not admit`,
			{ feature: 'method' },
		)
	}
	if (isMap(object)) return typeof key === 'string' ? object.get(key) : undefined
	if (typeof object === 'string' || isArray(object)) {
		const index = typeof key === 'boolean' ? Number(key) : key
		if (typeof index !== 'number' || !Number.isInteger(index)) return undefined
		const items = typeof object === 'string' ? Array.from(object) : object
		const resolved = index < 0 ? items.length + index : index
		return resolved >= 0 && resolved < items.length ? items[resolved] : undefined
	}
	if (!isTemplateLoop(object) || typeof key !== 'string') return undefined
	if (TEMPLATE_LOOP_REFUSALS.some((member) => member === key)) {
		throw buildTemplateEvaluationError(
			`reads ${quoteTemplateText(`loop.${key}`)}, which the subset does not admit`,
			{ feature: `loop.${key}` },
		)
	}
	switch (key) {
		case 'index':
			return object.index0 + 1
		case 'index0':
			return object.index0
		case 'first':
			return object.index0 === 0
		case 'last':
			return object.index0 === object.length - 1
		case 'length':
			return object.length
		case 'previtem':
			return object.previtem
		case 'nextitem':
			return object.nextitem
		default:
			return undefined
	}
}

/**
 * Slices a string (by Unicode code points) or list under Python
 * `seq[start:stop:step]` semantics, including negative bounds and `[::-1]`.
 *
 * @param object - The string or list to slice
 * @param start - Optional inclusive start index (`undefined` or `null` for default)
 * @param stop - Optional exclusive stop index (`undefined` or `null` for default)
 * @param step - Optional non-zero stride (`undefined` or `null` for `1`)
 * @returns The sliced string or list
 *
 * @example
 * ```ts
 * import { sliceTemplateSequence } from '@orkestrel/template'
 *
 * sliceTemplateSequence(['a', 'b', 'c'], undefined, undefined, -1) // ['c', 'b', 'a']
 * ```
 */
export function sliceTemplateSequence(
	object: TemplateRuntimeValue,
	start: TemplateRuntimeValue,
	stop: TemplateRuntimeValue,
	step: TemplateRuntimeValue,
): TemplateRuntimeValue {
	if (typeof object !== 'string' && !isArray(object)) {
		throw buildTemplateEvaluationError(
			`slices ${renderTemplateType(object)}, which is not a sequence`,
			{ feature: 'slice' },
		)
	}
	const rawStep =
		step === undefined || step === null ? 1 : typeof step === 'boolean' ? Number(step) : step
	if (typeof rawStep !== 'number' || !Number.isInteger(rawStep)) {
		throw buildTemplateEvaluationError('slices with a non-integer step', { feature: 'slice' })
	}
	if (rawStep === 0) {
		throw buildTemplateEvaluationError('slices with a step of 0', { feature: 'slice' })
	}
	const rawStart =
		start === undefined || start === null
			? undefined
			: typeof start === 'boolean'
				? Number(start)
				: start
	const rawStop =
		stop === undefined || stop === null
			? undefined
			: typeof stop === 'boolean'
				? Number(stop)
				: stop
	if (
		(rawStart !== undefined && (typeof rawStart !== 'number' || !Number.isInteger(rawStart))) ||
		(rawStop !== undefined && (typeof rawStop !== 'number' || !Number.isInteger(rawStop)))
	) {
		throw buildTemplateEvaluationError('slices with a non-integer bound', { feature: 'slice' })
	}
	const items = typeof object === 'string' ? Array.from(object) : object
	const length = items.length
	const from =
		rawStep > 0
			? rawStart === undefined
				? 0
				: rawStart < 0
					? Math.max(0, length + rawStart)
					: Math.min(length, rawStart)
			: rawStart === undefined
				? length - 1
				: rawStart < 0
					? Math.max(-1, length + rawStart)
					: Math.min(length - 1, rawStart)
	const to =
		rawStep > 0
			? rawStop === undefined
				? length
				: rawStop < 0
					? Math.max(0, length + rawStop)
					: Math.min(length, rawStop)
			: rawStop === undefined
				? -1
				: rawStop < 0
					? Math.max(-1, length + rawStop)
					: Math.min(length - 1, rawStop)
	const picked: TemplateRuntimeValue[] = []
	if (rawStep > 0) {
		for (let index = from; index < to; index += rawStep) {
			picked.push(items[index])
		}
	} else {
		for (let index = from; index > to; index += rawStep) {
			picked.push(items[index])
		}
	}
	return typeof object === 'string' ? picked.join('') : picked
}

/**
 * Collects the iterable elements of a runtime value for a `for` loop.
 *
 * @param value - The value to iterate
 * @returns The elements in iteration order
 *
 * @example
 * ```ts
 * import { collectTemplateItems } from '@orkestrel/template'
 *
 * collectTemplateItems(new Map([['role', 'user']])) // ['role']
 * ```
 */
export function collectTemplateItems(value: TemplateRuntimeValue): readonly TemplateRuntimeValue[] {
	if (value === undefined) return []
	if (typeof value === 'string') return Array.from(value)
	if (isArray(value)) return value
	if (isMap(value)) return Array.from(value.keys())
	if (isTemplateNamespace(value)) return Array.from(value.values.keys())
	throw buildTemplateEvaluationError(
		`iterates ${renderTemplateType(value)}, which the subset does not admit`,
		{ feature: 'iteration' },
	)
}

/**
 * Applies one of the admitted Jinja `|` filters (`trim`, `length`, `tojson`,
 * `items`, `safe`, `string`) to a runtime value.
 *
 * @param name - The filter name
 * @param value - The value to transform
 * @returns The filtered runtime value
 *
 * @example
 * ```ts
 * import { applyTemplateFilter } from '@orkestrel/template'
 *
 * applyTemplateFilter('trim', '  Hi\n') // 'Hi'
 * applyTemplateFilter('length', 'héllo') // 5
 * ```
 */
export function applyTemplateFilter(
	name: string,
	value: TemplateRuntimeValue,
): TemplateRuntimeValue {
	if (!TEMPLATE_FILTERS.some((filter) => filter === name)) {
		throw buildTemplateEvaluationError(
			`applies the filter ${quoteTemplateText(name)}, which the subset does not admit`,
			{ feature: name },
		)
	}
	switch (name) {
		case 'trim':
			return renderTemplateValue(value).replace(
				new RegExp(`^${TEMPLATE_SPACE}+|${TEMPLATE_SPACE}+$`, 'gu'),
				'',
			)
		case 'length': {
			if (value === undefined) return 0
			if (typeof value === 'string') return Array.from(value).length
			if (isArray(value)) return value.length
			if (isMap(value)) return value.size
			if (isTemplateNamespace(value)) return value.values.size
			throw buildTemplateEvaluationError(
				`measures the length of ${renderTemplateType(value)}, which the subset does not admit`,
				{ feature: 'length' },
			)
		}
		case 'tojson':
			return serializeTemplateJSON(value)
		case 'items': {
			if (value === undefined) return []
			if (isMap(value))
				return Array.from(value.entries(), ([entryKey, entryValue]) => [entryKey, entryValue])
			if (isTemplateNamespace(value)) {
				return Array.from(value.values.entries(), ([entryKey, entryValue]) => [
					entryKey,
					entryValue,
				])
			}
			throw buildTemplateEvaluationError(
				`reads items of ${renderTemplateType(value)}, which is not a mapping`,
				{ feature: 'items' },
			)
		}
		case 'safe':
			return value
		case 'string':
			return renderTemplateValue(value)
		default:
			throw buildTemplateEvaluationError(
				`applies the filter ${quoteTemplateText(name)}, which the subset does not admit`,
				{ feature: name },
			)
	}
}

/**
 * Applies one of the admitted Jinja `is` tests (`defined`, `undefined`, `none`,
 * `string`, `mapping`, `iterable`, `sequence`, `true`, `false`) to a runtime value.
 *
 * @param name - The test name
 * @param value - The value to inspect
 * @returns True if `value` satisfies the test; false otherwise
 *
 * @example
 * ```ts
 * import { applyTemplateTest } from '@orkestrel/template'
 *
 * applyTemplateTest('true', true) // true
 * applyTemplateTest('true', 1) // false
 * ```
 */
export function applyTemplateTest(name: string, value: TemplateRuntimeValue): boolean {
	if (!TEMPLATE_TESTS.some((test) => test === name)) {
		throw buildTemplateEvaluationError(
			`applies the test ${quoteTemplateText(name)}, which the subset does not admit`,
			{ feature: name },
		)
	}
	switch (name) {
		case 'defined':
			return value !== undefined
		case 'undefined':
			return value === undefined
		case 'none':
			return value === null
		case 'string':
			return typeof value === 'string'
		case 'mapping':
			return isMap(value) || isTemplateNamespace(value)
		case 'iterable':
			return (
				typeof value === 'string' || isArray(value) || isMap(value) || isTemplateNamespace(value)
			)
		case 'sequence':
			return typeof value === 'string' || isArray(value)
		case 'true':
			return value === true
		case 'false':
			return value === false
		default:
			return false
	}
}

/**
 * Invokes one of the admitted Python `str` methods (`startswith`, `endswith`,
 * `split`, `strip`, `rstrip`, `lstrip`) on a string receiver with exact Python
 * character-set and splitting semantics.
 *
 * @param receiver - The string receiver
 * @param method - The string method name
 * @param positional - Positional arguments
 * @param keywords - Named keyword arguments
 * @returns The method's return value
 *
 * @example
 * ```ts
 * import { callTemplateMethod } from '@orkestrel/template'
 *
 * callTemplateMethod('hello\n\n', 'rstrip', ['\n'], []) // 'hello'
 * callTemplateMethod('a</think>b', 'split', ['</think>'], []) // ['a', 'b']
 * ```
 */
export function callTemplateMethod(
	receiver: string,
	method: string,
	positional: readonly TemplateRuntimeValue[],
	keywords: ReadonlyArray<readonly [name: string, value: TemplateRuntimeValue]>,
): TemplateRuntimeValue {
	if (!TEMPLATE_STRING_METHODS.some((admitted) => admitted === method)) {
		throw buildTemplateEvaluationError(
			`calls the string method ${quoteTemplateText(method)}, which the subset does not admit`,
			{ feature: method },
		)
	}
	switch (method) {
		case 'startswith':
		case 'endswith': {
			if (keywords.length > 0 || positional.length < 1 || positional.length > 3) {
				throw buildTemplateEvaluationError(`calls ${method} with invalid arguments`, {
					feature: method,
				})
			}
			const [needle, start, end] = positional
			const target =
				start === undefined && end === undefined
					? receiver
					: String(sliceTemplateSequence(receiver, start, end, 1))
			const candidates = isArray(needle) ? needle : [needle]
			if (!candidates.every((candidate) => typeof candidate === 'string')) {
				throw buildTemplateEvaluationError(`calls ${method} with a non-string prefix or suffix`, {
					feature: method,
				})
			}
			return candidates.some((candidate) =>
				method === 'startswith' ? target.startsWith(candidate) : target.endsWith(candidate),
			)
		}
		case 'strip': {
			const trimmedLeft = callTemplateMethod(receiver, 'lstrip', positional, keywords)
			return typeof trimmedLeft === 'string'
				? callTemplateMethod(trimmedLeft, 'rstrip', positional, keywords)
				: ''
		}
		case 'rstrip':
		case 'lstrip': {
			if (keywords.length > 0 || positional.length > 1) {
				throw buildTemplateEvaluationError(`calls ${method} with invalid arguments`, {
					feature: method,
				})
			}
			const [chars] = positional
			if (chars === undefined || chars === null) {
				const stripPattern =
					method === 'rstrip'
						? new RegExp(`${TEMPLATE_SPACE}+$`, 'u')
						: new RegExp(`^${TEMPLATE_SPACE}+`, 'u')
				return receiver.replace(stripPattern, '')
			}
			if (typeof chars !== 'string') {
				throw buildTemplateEvaluationError(`calls ${method} with a non-string character set`, {
					feature: method,
				})
			}
			const charSet = new Set(Array.from(chars))
			const points = Array.from(receiver)
			if (method === 'rstrip') {
				let end = points.length
				for (let index = points.length - 1; index >= 0; index -= 1) {
					if (!charSet.has(points[index] ?? '')) break
					end = index
				}
				return points.slice(0, end).join('')
			}
			let start = 0
			for (let index = 0; index < points.length; index += 1) {
				if (!charSet.has(points[index] ?? '')) break
				start = index + 1
			}
			return points.slice(start).join('')
		}
		case 'split': {
			const unknownKeyword = keywords.find(([name]) => name !== 'sep' && name !== 'maxsplit')
			if (unknownKeyword !== undefined || positional.length > 2) {
				throw buildTemplateEvaluationError('calls split with invalid arguments', {
					feature: 'split',
				})
			}
			const sepKeyword = keywords.find(([name]) => name === 'sep')
			const maxsplitKeyword = keywords.find(([name]) => name === 'maxsplit')
			if (
				(sepKeyword !== undefined && positional.length >= 1) ||
				(maxsplitKeyword !== undefined && positional.length >= 2)
			) {
				throw buildTemplateEvaluationError('calls split with duplicate arguments', {
					feature: 'split',
				})
			}
			const sep = sepKeyword !== undefined ? sepKeyword[1] : positional[0]
			const rawMax = maxsplitKeyword !== undefined ? maxsplitKeyword[1] : positional[1]
			const maxsplit =
				rawMax === undefined ? -1 : typeof rawMax === 'boolean' ? Number(rawMax) : rawMax
			if (typeof maxsplit !== 'number' || !Number.isInteger(maxsplit)) {
				throw buildTemplateEvaluationError('calls split with a non-integer maxsplit', {
					feature: 'split',
				})
			}
			if (sep === undefined || sep === null) {
				if (maxsplit < 0) {
					const trimmed = receiver.replace(
						new RegExp(`^${TEMPLATE_SPACE}+|${TEMPLATE_SPACE}+$`, 'gu'),
						'',
					)
					return trimmed === '' ? [] : trimmed.split(new RegExp(`${TEMPLATE_SPACE}+`, 'gu'))
				}
				const leading = receiver.replace(new RegExp(`^${TEMPLATE_SPACE}+`, 'u'), '')
				if (leading === '') return []
				if (maxsplit === 0) return [leading]
				const gaps = Array.from(leading.matchAll(new RegExp(`${TEMPLATE_SPACE}+`, 'gu')))
				const parts: string[] = []
				let from = 0
				for (let index = 0; index < gaps.length && parts.length < maxsplit; index += 1) {
					const gap = gaps[index]
					if (gap === undefined) break
					parts.push(leading.slice(from, gap.index))
					from = gap.index + gap[0].length
				}
				if (from < leading.length) parts.push(leading.slice(from))
				return parts
			}
			if (typeof sep !== 'string') {
				throw buildTemplateEvaluationError('calls split with a non-string separator', {
					feature: 'split',
				})
			}
			if (sep.length === 0) {
				throw buildTemplateEvaluationError('calls split with an empty separator', {
					feature: 'split',
				})
			}
			if (maxsplit < 0) return receiver.split(sep)
			if (maxsplit === 0) return [receiver]
			const parts: string[] = []
			let from = 0
			for (let count = 0; count < maxsplit; count += 1) {
				const found = receiver.indexOf(sep, from)
				if (found === -1) break
				parts.push(receiver.slice(from, found))
				from = found + sep.length
			}
			parts.push(receiver.slice(from))
			return parts
		}
		default:
			throw buildTemplateEvaluationError(
				`calls the string method ${quoteTemplateText(method)}, which the subset does not admit`,
				{ feature: method },
			)
	}
}

/**
 * Finds the binding for a variable name across lexical scope frames from innermost
 * to outermost.
 *
 * @param frames - The scope stack, outermost first
 * @param name - The variable name to resolve
 * @returns The bound runtime value, or `undefined` when unbound
 *
 * @example
 * ```ts
 * import { findTemplateName } from '@orkestrel/template'
 *
 * findTemplateName([new Map([['bos_token', '<s>']])], 'bos_token') // '<s>'
 * ```
 */
export function findTemplateName(frames: TemplateScope, name: string): TemplateRuntimeValue {
	return frames.findLast((frame) => frame.has(name))?.get(name)
}

/**
 * Binds a variable name in a copy of the innermost scope frame without mutating
 * the input frames.
 *
 * @param frames - The scope stack, outermost first
 * @param name - The variable name to bind
 * @param value - The runtime value to bind
 * @returns A fresh scope stack carrying the updated innermost frame
 *
 * @example
 * ```ts
 * import { bindTemplateName, findTemplateName } from '@orkestrel/template'
 *
 * findTemplateName(bindTemplateName([new Map()], 'turn', 2), 'turn') // 2
 * ```
 */
export function bindTemplateName(
	frames: TemplateScope,
	name: string,
	value: TemplateRuntimeValue,
): TemplateScope {
	const inner = frames.at(-1) ?? new Map<string, TemplateRuntimeValue>()
	return [...frames.slice(0, -1), new Map([...inner, [name, value]])]
}

// === Tree-valued template evaluator

/**
 * Evaluates a single {@link TemplateExpression} against runtime scope frames and
 * namespace bindings.
 *
 * @param expression - The compiled expression to evaluate
 * @param frames - The lexical scope frames, outermost first
 * @param namespaces - Evaluation-owned map from `TemplateNamespace` to its mutable backing `Map`
 * @param options - Optional evaluation settings
 * @param callDepth - Current macro call depth. Default: `0`
 * @returns The evaluated runtime value
 *
 * @example
 * ```ts
 * import { evaluateTemplateExpression } from '@orkestrel/template'
 *
 * evaluateTemplateExpression({ term: 'literal', value: 42 }, [new Map()], new Map()) // 42
 * ```
 */
export function evaluateTemplateExpression(
	expression: TemplateExpression,
	frames: TemplateScope,
	namespaces: Map<TemplateNamespace, Map<string, TemplateRuntimeValue>>,
	options?: TemplateEvaluateOptions,
	callDepth = 0,
): TemplateRuntimeValue {
	switch (expression.term) {
		case 'literal':
			return expression.value
		case 'name':
			return findTemplateName(frames, expression.name)
		case 'member':
			return readTemplateMember(
				evaluateTemplateExpression(expression.object, frames, namespaces, options, callDepth),
				evaluateTemplateExpression(expression.key, frames, namespaces, options, callDepth),
			)
		case 'slice':
			return sliceTemplateSequence(
				evaluateTemplateExpression(expression.object, frames, namespaces, options, callDepth),
				expression.start === undefined
					? undefined
					: evaluateTemplateExpression(expression.start, frames, namespaces, options, callDepth),
				expression.stop === undefined
					? undefined
					: evaluateTemplateExpression(expression.stop, frames, namespaces, options, callDepth),
				expression.step === undefined
					? undefined
					: evaluateTemplateExpression(expression.step, frames, namespaces, options, callDepth),
			)
		case 'call':
			return callTemplateExpression(
				expression.callee,
				expression.values,
				expression.keywords,
				frames,
				namespaces,
				options,
				callDepth,
			)
		case 'filter':
			return applyTemplateFilter(
				expression.name,
				evaluateTemplateExpression(expression.value, frames, namespaces, options, callDepth),
			)
		case 'test': {
			const matched = applyTemplateTest(
				expression.name,
				evaluateTemplateExpression(expression.value, frames, namespaces, options, callDepth),
			)
			return expression.negated ? !matched : matched
		}
		case 'unary': {
			const operand = evaluateTemplateExpression(
				expression.value,
				frames,
				namespaces,
				options,
				callDepth,
			)
			if (expression.operator === 'not') return !matchesTemplateTruth(operand)
			return negateTemplateValue(expression.operator, operand)
		}
		case 'conditional':
			return matchesTemplateTruth(
				evaluateTemplateExpression(expression.condition, frames, namespaces, options, callDepth),
			)
				? evaluateTemplateExpression(expression.consequent, frames, namespaces, options, callDepth)
				: evaluateTemplateExpression(expression.alternate, frames, namespaces, options, callDepth)
		case 'binary': {
			const left = evaluateTemplateExpression(
				expression.left,
				frames,
				namespaces,
				options,
				callDepth,
			)
			if (expression.operator === 'and') {
				return matchesTemplateTruth(left)
					? evaluateTemplateExpression(expression.right, frames, namespaces, options, callDepth)
					: left
			}
			if (expression.operator === 'or') {
				return matchesTemplateTruth(left)
					? left
					: evaluateTemplateExpression(expression.right, frames, namespaces, options, callDepth)
			}
			const right = evaluateTemplateExpression(
				expression.right,
				frames,
				namespaces,
				options,
				callDepth,
			)
			switch (expression.operator) {
				case '+':
					return addTemplateValues(left, right)
				case '-':
					return subtractTemplateValues(left, right)
				case '~':
					return renderTemplateValue(left) + renderTemplateValue(right)
				case '==':
					return matchesTemplateEqual(left, right)
				case '!=':
					return !matchesTemplateEqual(left, right)
				case '<':
					return compareTemplateValues(left, right) < 0
				case '>':
					return compareTemplateValues(left, right) > 0
				case '<=':
					return compareTemplateValues(left, right) <= 0
				case '>=':
					return compareTemplateValues(left, right) >= 0
				case 'in':
					return matchesTemplateMember(left, right)
				case 'not in':
					return !matchesTemplateMember(left, right)
			}
		}
	}
}

/**
 * Evaluates a template call expression — dispatching built-in `raise_exception`
 * and `namespace`, string method calls, and user-defined `TemplateMacro` calls.
 *
 * @param callee - The callee expression
 * @param positionalExpressions - Positional argument expressions
 * @param keywordExpressions - Named keyword argument expressions
 * @param frames - Active lexical scope frames
 * @param namespaces - Evaluation-owned mutable namespace registry
 * @param options - Optional evaluation settings
 * @param callDepth - Current macro call depth
 * @returns The call result
 *
 * @example
 * ```ts
 * import { callTemplateExpression } from '@orkestrel/template'
 *
 * callTemplateExpression({ term: 'name', name: 'namespace' }, [], [{ name: 'n', value: { term: 'literal', value: 1 } }], [new Map()], new Map(), undefined, 0)
 * ```
 */
export function callTemplateExpression(
	callee: TemplateExpression,
	positionalExpressions: readonly TemplateExpression[],
	keywordExpressions: readonly TemplateKeyword[],
	frames: TemplateScope,
	namespaces: Map<TemplateNamespace, Map<string, TemplateRuntimeValue>>,
	options: TemplateEvaluateOptions | undefined,
	callDepth: number,
): TemplateRuntimeValue {
	if (callee.term === 'member') {
		const receiver = evaluateTemplateExpression(
			callee.object,
			frames,
			namespaces,
			options,
			callDepth,
		)
		const key = evaluateTemplateExpression(callee.key, frames, namespaces, options, callDepth)
		const positional = positionalExpressions.map((value) =>
			evaluateTemplateExpression(value, frames, namespaces, options, callDepth),
		)
		const keywords = keywordExpressions.map((keyword): readonly [string, TemplateRuntimeValue] => [
			keyword.name,
			evaluateTemplateExpression(keyword.value, frames, namespaces, options, callDepth),
		])
		if (typeof receiver === 'string' && typeof key === 'string') {
			return callTemplateMethod(receiver, key, positional, keywords)
		}
		throw buildTemplateEvaluationError(
			`calls method ${typeof key === 'string' ? quoteTemplateText(key) : renderTemplateType(key)} on ${renderTemplateType(receiver)}, which the subset does not admit`,
			{ feature: 'method call' },
		)
	}
	const positional = positionalExpressions.map((value) =>
		evaluateTemplateExpression(value, frames, namespaces, options, callDepth),
	)
	const keywords = keywordExpressions.map((keyword): readonly [string, TemplateRuntimeValue] => [
		keyword.name,
		evaluateTemplateExpression(keyword.value, frames, namespaces, options, callDepth),
	])
	if (callee.term === 'name' && callee.name === 'raise_exception') {
		if (positional.length !== 1 || keywords.length > 0) {
			throw buildTemplateEvaluationError(
				`calls raise_exception with ${positional.length} positional and ${keywords.length} keyword arguments; it takes one message`,
			)
		}
		const text = renderTemplateValue(positional[0])
		throw new TemplateError(
			'RAISE',
			`The template raised an exception: ${quoteTemplateText(text)}.`,
			{
				message: text,
			},
		)
	}
	if (callee.term === 'name' && callee.name === 'namespace') {
		if (positional.length > 1) {
			throw buildTemplateEvaluationError(
				`calls namespace with ${positional.length} positional arguments; it takes at most one mapping`,
				{ feature: 'namespace' },
			)
		}
		const entries: Array<readonly [string, TemplateRuntimeValue]> = []
		const [initial] = positional
		if (initial !== undefined) {
			if (isMap(initial)) {
				for (const [entryKey, entryValue] of initial.entries()) {
					entries.push([entryKey, entryValue])
				}
			} else if (isTemplateNamespace(initial)) {
				for (const [entryKey, entryValue] of initial.values.entries()) {
					entries.push([entryKey, entryValue])
				}
			} else {
				throw buildTemplateEvaluationError(
					`calls namespace with ${renderTemplateType(initial)} instead of a mapping`,
					{ feature: 'namespace' },
				)
			}
		}
		for (const [entryKey, entryValue] of keywords) {
			entries.push([entryKey, entryValue])
		}
		const backing = new Map<string, TemplateRuntimeValue>(entries)
		const container: TemplateNamespace = { namespace: true, values: backing }
		namespaces.set(container, backing)
		return container
	}
	const target = evaluateTemplateExpression(callee, frames, namespaces, options, callDepth)
	if (!isTemplateMacro(target)) {
		throw buildTemplateEvaluationError(
			`calls ${renderTemplateType(target)}, which is not a function`,
			{ feature: 'call' },
		)
	}
	if (callDepth + 1 > MAX_DEPTH) {
		throw buildTemplateEvaluationError(`nests macro calls deeper than ${MAX_DEPTH} levels`, {
			limit: MAX_DEPTH,
		})
	}
	if (positional.length > target.parameters.length) {
		throw buildTemplateEvaluationError(
			`calls macro ${quoteTemplateText(target.name)} with ${positional.length} arguments; it accepts at most ${target.parameters.length}`,
			{ feature: 'macro' },
		)
	}
	const bound = new Map<string, TemplateRuntimeValue>()
	for (const [index, value] of positional.entries()) {
		const parameter = target.parameters[index]
		if (parameter !== undefined) bound.set(parameter.name, value)
	}
	for (const [keywordName, keywordValue] of keywords) {
		const matches = target.parameters.some((parameter) => parameter.name === keywordName)
		if (!matches) {
			throw buildTemplateEvaluationError(
				`calls macro ${quoteTemplateText(target.name)} with unexpected keyword ${quoteTemplateText(keywordName)}`,
				{ feature: 'macro' },
			)
		}
		if (bound.has(keywordName)) {
			throw buildTemplateEvaluationError(
				`calls macro ${quoteTemplateText(target.name)} with duplicate argument ${quoteTemplateText(keywordName)}`,
				{ feature: 'macro' },
			)
		}
		bound.set(keywordName, keywordValue)
	}
	const rootFrame = frames[0]
	const baseFrames: TemplateScope =
		rootFrame !== undefined ? [rootFrame, ...target.closure] : target.closure
	for (const parameter of target.parameters) {
		if (!bound.has(parameter.name)) {
			bound.set(
				parameter.name,
				parameter.fallback === undefined
					? undefined
					: evaluateTemplateExpression(
							parameter.fallback,
							baseFrames,
							namespaces,
							options,
							callDepth + 1,
						),
			)
		}
	}
	const [parts] = executeTemplateNodes(
		target.body,
		[...baseFrames, bound],
		namespaces,
		options,
		callDepth + 1,
	)
	return parts.map((part) => renderTemplatePart(part, options)).join('')
}

/**
 * Executes a sequence of compiled {@link TemplateNode}s in order, tagging each
 * emitted part with whether it came from literal template text (`true`) or a
 * dynamic expression/placeholder (`false`).
 *
 * @param nodes - The nodes to execute in order
 * @param frames - Active lexical scope frames
 * @param namespaces - Evaluation-owned mutable namespace registry
 * @param options - Optional evaluation settings
 * @param callDepth - Current macro call depth. Default: `0`
 * @returns The tagged emitted parts, updated scope frames, and optional loop control signal
 *
 * @example
 * ```ts
 * import { runTemplateNodes } from '@orkestrel/template'
 *
 * runTemplateNodes([{ syntax: 'text', value: 'Hi' }], [new Map()], new Map())[0] // [[true, 'Hi']]
 * ```
 */
export function runTemplateNodes(
	nodes: readonly TemplateNode[],
	frames: TemplateScope,
	namespaces: Map<TemplateNamespace, Map<string, TemplateRuntimeValue>>,
	options?: TemplateEvaluateOptions,
	callDepth = 0,
): readonly [
	parts: ReadonlyArray<readonly [literal: boolean, part: TemplatePart]>,
	frames: TemplateScope,
	control: 'break' | 'continue' | undefined,
] {
	const steps: Array<
		readonly [
			ReadonlyArray<readonly [literal: boolean, part: TemplatePart]>,
			TemplateScope,
			'break' | 'continue' | undefined,
		]
	> = []
	for (const node of nodes) {
		const previous = steps.at(-1)
		if (previous?.[2] !== undefined) break
		const active = previous?.[1] ?? frames
		switch (node.syntax) {
			case 'document':
				steps.push(runTemplateNodes(node.children, active, namespaces, options, callDepth))
				break
			case 'text':
				steps.push([[[true, node.value]], active, undefined])
				break
			case 'comment':
				steps.push([[], active, undefined])
				break
			case 'html': {
				const sanitized = createHTML(node.document).sanitize(options?.sanitize).document
				steps.push([[[false, sanitized]], active, undefined])
				break
			}
			case 'markdown':
				steps.push([[[false, node.document]], active, undefined])
				break
			case 'placeholder': {
				const rawRecord: Record<string, unknown> = {}
				const root = active[0]
				if (root !== undefined) {
					for (const [entryKey, entryValue] of root.entries()) {
						rawRecord[entryKey] = entryValue
					}
				}
				const placeholders = options?.placeholders ?? []
				const missing = options?.missing ?? DEFAULT_MISSING_POLICY
				const locale = options?.locale ?? DEFAULT_LOCALE
				const { value, declared, required } = resolveToken(rawRecord, placeholders, node.name)
				const resolved = value !== undefined ? value : declared?.fallback
				if (resolved !== undefined) {
					if (isHTMLNode(resolved)) {
						const document: HTMLDocument =
							resolved.category === 'document'
								? resolved
								: { category: 'document', children: [resolved] }
						steps.push([
							[[false, createHTML(document).sanitize(options?.sanitize).document]],
							active,
							undefined,
						])
					} else if (isMarkdownNode(resolved)) {
						steps.push([[[false, resolved]], active, undefined])
					} else {
						steps.push([[[false, formatValue(resolved, locale)]], active, undefined])
					}
				} else if (missing === 'literal') {
					steps.push([[[false, node.raw]], active, undefined])
				} else if (missing === 'empty' || !required) {
					steps.push([[[false, '']], active, undefined])
				} else {
					throw new TemplateError('MISSING', `Missing required placeholder(s): ${node.name}`, {
						missing: [node.name],
					})
				}
				break
			}
			case 'output': {
				const evaluated = evaluateTemplateExpression(
					node.value,
					active,
					namespaces,
					options,
					callDepth,
				)
				if (isHTMLNode(evaluated)) {
					const document: HTMLDocument =
						evaluated.category === 'document'
							? evaluated
							: { category: 'document', children: [evaluated] }
					steps.push([
						[[false, createHTML(document).sanitize(options?.sanitize).document]],
						active,
						undefined,
					])
				} else if (isMarkdownNode(evaluated)) {
					steps.push([[[false, evaluated]], active, undefined])
				} else {
					steps.push([[[false, renderTemplateValue(evaluated)]], active, undefined])
				}
				break
			}
			case 'if': {
				const branch = matchesTemplateTruth(
					evaluateTemplateExpression(node.condition, active, namespaces, options, callDepth),
				)
					? node.body
					: (node.alternate ?? [])
				steps.push(runTemplateNodes(branch, active, namespaces, options, callDepth))
				break
			}
			case 'for': {
				const items = collectTemplateItems(
					evaluateTemplateExpression(node.sequence, active, namespaces, options, callDepth),
				)
				const turns: Array<
					readonly [
						ReadonlyArray<readonly [literal: boolean, part: TemplatePart]>,
						'break' | 'continue' | undefined,
					]
				> = []
				for (const [index0, item] of items.entries()) {
					if (turns.at(-1)?.[1] === 'break') break
					const loopFrame = new Map<string, TemplateRuntimeValue>()
					if (node.targets.length === 1) {
						const [targetName] = node.targets
						if (targetName !== undefined) loopFrame.set(targetName, item)
					} else {
						const unpacked = collectTemplateItems(item)
						if (unpacked.length !== node.targets.length) {
							throw buildTemplateEvaluationError(
								`unpacks ${unpacked.length} values into ${node.targets.length} loop targets`,
								{ feature: 'unpacking' },
							)
						}
						for (const [position, targetName] of node.targets.entries()) {
							loopFrame.set(targetName, unpacked[position])
						}
					}
					loopFrame.set('loop', {
						index0,
						length: items.length,
						previtem: index0 > 0 ? items[index0 - 1] : undefined,
						nextitem: index0 + 1 < items.length ? items[index0 + 1] : undefined,
					})
					const [parts, , control] = runTemplateNodes(
						node.body,
						[...active, loopFrame],
						namespaces,
						options,
						callDepth,
					)
					turns.push([parts, control])
				}
				steps.push([turns.flatMap(([parts]) => parts), active, undefined])
				break
			}
			case 'set': {
				const value = evaluateTemplateExpression(node.value, active, namespaces, options, callDepth)
				if (node.target.scope === 'local') {
					steps.push([[], bindTemplateName(active, node.target.name, value), undefined])
				} else {
					const container = findTemplateName(active, node.target.object)
					if (!isTemplateNamespace(container)) {
						throw buildTemplateEvaluationError(
							`sets attribute ${quoteTemplateText(node.target.name)} on ${renderTemplateType(container)}, which is not a namespace`,
							{ feature: 'namespace' },
						)
					}
					const backing = namespaces.get(container)
					if (backing === undefined) {
						throw buildTemplateEvaluationError(
							`sets attribute ${quoteTemplateText(node.target.name)} on a readonly namespace`,
							{ feature: 'namespace' },
						)
					}
					backing.set(node.target.name, value)
					steps.push([[], active, undefined])
				}
				break
			}
			case 'macro': {
				const macro: TemplateMacro = {
					macro: true,
					name: node.name,
					parameters: node.parameters,
					body: node.body,
					closure: active,
				}
				steps.push([[], bindTemplateName(active, node.name, macro), undefined])
				break
			}
			case 'control':
				steps.push([[], active, node.action])
				break
		}
	}
	const last = steps.at(-1)
	return [steps.flatMap(([parts]) => parts), last?.[1] ?? frames, last?.[2]]
}

/**
 * Executes a sequence of compiled {@link TemplateNode}s in order, threading
 * lexical `set` and `macro` bindings into subsequent siblings until a loop
 * control (`break` or `continue`) terminates the run.
 *
 * @param nodes - The nodes to execute in order
 * @param frames - Active lexical scope frames
 * @param namespaces - Evaluation-owned mutable namespace registry
 * @param options - Optional evaluation settings
 * @param callDepth - Current macro call depth. Default: `0`
 * @returns The emitted parts, updated scope frames, and optional loop control signal
 *
 * @example
 * ```ts
 * import { executeTemplateNodes } from '@orkestrel/template'
 *
 * executeTemplateNodes([{ syntax: 'text', value: 'Hi' }], [new Map()], new Map())[0] // ['Hi']
 * ```
 */
export function executeTemplateNodes(
	nodes: readonly TemplateNode[],
	frames: TemplateScope,
	namespaces: Map<TemplateNamespace, Map<string, TemplateRuntimeValue>>,
	options?: TemplateEvaluateOptions,
	callDepth = 0,
): readonly [
	parts: readonly TemplatePart[],
	frames: TemplateScope,
	control: 'break' | 'continue' | undefined,
] {
	const [tagged, updated, control] = runTemplateNodes(nodes, frames, namespaces, options, callDepth)
	return [tagged.map(([, part]) => part), updated, control]
}

/**
 * Renders one emitted {@link TemplatePart} to string text, sanitizing `HTMLNode`s
 * through `@orkestrel/html` and rendering `MarkdownNode`s through `@orkestrel/markdown`.
 *
 * @param part - The emitted template part
 * @param options - Optional evaluation and sanitize settings
 * @returns The rendered string
 *
 * @example
 * ```ts
 * import { renderTemplatePart } from '@orkestrel/template'
 *
 * renderTemplatePart({ category: 'text', value: 'a & b' }) // 'a &amp; b'
 * ```
 */
export function renderTemplatePart(part: TemplatePart, options?: TemplateEvaluateOptions): string {
	if (typeof part === 'string') return part
	if (isHTMLNode(part)) {
		const document: HTMLDocument =
			part.category === 'document' ? part : { category: 'document', children: [part] }
		return renderHTML(createHTML(document).sanitize(options?.sanitize).document)
	}
	return renderMarkdown(part)
}

/**
 * Evaluates a compiled {@link TemplateDocument} into tagged parts distinguishing
 * template-authored literal text (`true`) from dynamic fill output (`false`).
 *
 * @param document - The compiled template document
 * @param values - Optional runtime values record
 * @param options - Optional evaluation, placeholder, and sanitize settings
 * @returns The ordered list of tagged evaluated parts
 *
 * @example
 * ```ts
 * import { compileTemplate, evaluateTaggedTemplateParts } from '@orkestrel/template'
 *
 * evaluateTaggedTemplateParts(compileTemplate('Hi {{ name }}'), { name: 'Ada' })
 * // [[true, 'Hi '], [false, 'Ada']]
 * ```
 */
export function evaluateTaggedTemplateParts(
	document: TemplateDocument,
	values?: TemplateFillValues,
	options?: TemplateEvaluateOptions,
): ReadonlyArray<readonly [literal: boolean, part: TemplatePart]> {
	if (!isTemplateDocument(document)) {
		throw new TemplateError('INVALID', 'A template evaluates a valid TemplateDocument.')
	}
	const frame = new Map<string, TemplateRuntimeValue>()
	if (values !== undefined) {
		for (const [entryKey, entryValue] of Object.entries(values)) {
			if (entryValue !== undefined) {
				frame.set(entryKey, normalizeTemplateValue(entryValue))
			}
		}
	}
	const namespaces = new Map<TemplateNamespace, Map<string, TemplateRuntimeValue>>()
	return runTemplateNodes(document.children, [frame], namespaces, options, 0)[0]
}

/**
 * Evaluates a compiled {@link TemplateDocument} into an ordered list of
 * tree-valued {@link TemplatePart}s (`string`, sanitized `HTMLNode`, or `MarkdownNode`).
 *
 * @param document - The compiled template document
 * @param values - Optional runtime values record
 * @param options - Optional evaluation, placeholder, and sanitize settings
 * @returns The ordered list of evaluated parts
 *
 * @example
 * ```ts
 * import { compileTemplate, evaluateTemplateParts } from '@orkestrel/template'
 *
 * evaluateTemplateParts(compileTemplate('Hi {{ name }}'), { name: 'Ada' }) // ['Hi ', 'Ada']
 * ```
 */
export function evaluateTemplateParts(
	document: TemplateDocument,
	values?: TemplateFillValues,
	options?: TemplateEvaluateOptions,
): readonly TemplatePart[] {
	return evaluateTaggedTemplateParts(document, values, options).map(([, part]) => part)
}

/**
 * Evaluates a compiled {@link TemplateDocument} against runtime values and
 * joins every emitted part into a rendered string.
 *
 * @param document - The compiled template document
 * @param values - Optional runtime values record
 * @param options - Optional evaluation, placeholder, and sanitize settings
 * @returns The rendered output string
 *
 * @example
 * ```ts
 * import { compileTemplate, evaluateTemplate } from '@orkestrel/template'
 *
 * evaluateTemplate(compileTemplate('Hi {{ name }}'), { name: 'Ada' }) // 'Hi Ada'
 * ```
 */
export function evaluateTemplate(
	document: TemplateDocument,
	values?: TemplateFillValues,
	options?: TemplateEvaluateOptions,
): string {
	const parts = evaluateTemplateParts(document, values, options)
	return parts.map((part) => renderTemplatePart(part, options)).join('')
}

// === AST traversal, queries, fold, rewrite, streaming, and canonical renderer

/**
 * Walks a {@link TemplateNode} depth-first in pre-order, yielding the root
 * first and capping descent at `MAX_DEPTH`.
 *
 * @param root - The root node to traverse
 * @param depth - Current traversal depth. Default: `0`
 * @returns A lazy generator over every visited node
 *
 * @example
 * ```ts
 * import { compileTemplate, walkTemplateNodes } from '@orkestrel/template'
 *
 * Array.from(walkTemplateNodes(compileTemplate('Hi {{ name }}'))).map((node) => node.syntax)
 * // ['document', 'text', 'output']
 * ```
 */
export function* walkTemplateNodes(root: TemplateNode, depth = 0): Generator<TemplateNode> {
	yield root
	if (depth >= MAX_DEPTH) return
	const next = depth + 1
	switch (root.syntax) {
		case 'document':
			for (const child of root.children) yield* walkTemplateNodes(child, next)
			return
		case 'if':
			for (const child of root.body) yield* walkTemplateNodes(child, next)
			if (root.alternate !== undefined) {
				for (const child of root.alternate) yield* walkTemplateNodes(child, next)
			}
			return
		case 'for':
		case 'macro':
			for (const child of root.body) yield* walkTemplateNodes(child, next)
			return
		default:
			return
	}
}

/**
 * Finds the first {@link TemplateNode} in depth-first pre-order matching a
 * guard or predicate.
 *
 * @param root - The root node to search
 * @param predicate - The guard or predicate to test each node
 * @returns The first matching node, or `undefined`
 *
 * @example
 * ```ts
 * import { compileTemplate, findTemplateNode } from '@orkestrel/template'
 *
 * findTemplateNode(compileTemplate('Hi {{ name }}'), (node) => node.syntax === 'output')?.syntax // 'output'
 * ```
 */
export function findTemplateNode<T extends TemplateNode>(
	root: TemplateNode,
	guard: (node: TemplateNode) => node is T,
): T | undefined
export function findTemplateNode(
	root: TemplateNode,
	predicate: (node: TemplateNode) => boolean,
): TemplateNode | undefined
export function findTemplateNode(
	root: TemplateNode,
	predicate: (node: TemplateNode) => boolean,
): TemplateNode | undefined {
	for (const node of walkTemplateNodes(root)) {
		if (predicate(node)) return node
	}
	return undefined
}

/**
 * Collects every {@link TemplateNode} in depth-first pre-order matching a
 * guard or predicate.
 *
 * @param root - The root node to search
 * @param predicate - The guard or predicate to test each node
 * @returns The matching nodes in walk order
 *
 * @example
 * ```ts
 * import { compileTemplate, filterTemplateNodes } from '@orkestrel/template'
 *
 * filterTemplateNodes(compileTemplate('{{ a }}{{ b }}'), (node) => node.syntax === 'output').length // 2
 * ```
 */
export function filterTemplateNodes<T extends TemplateNode>(
	root: TemplateNode,
	guard: (node: TemplateNode) => node is T,
): readonly T[]
export function filterTemplateNodes(
	root: TemplateNode,
	predicate: (node: TemplateNode) => boolean,
): readonly TemplateNode[]
export function filterTemplateNodes(
	root: TemplateNode,
	predicate: (node: TemplateNode) => boolean,
): readonly TemplateNode[] {
	return walkTemplateNodes(root)
		.filter((node) => predicate(node))
		.toArray()
}

/**
 * Reduces a {@link TemplateNode} depth-first in pre-order into one accumulated value.
 *
 * @param root - The root node to reduce
 * @param callback - The step combining the accumulated value and each visited node
 * @param initial - The initial accumulated value
 * @returns The final accumulated value
 *
 * @example
 * ```ts
 * import { compileTemplate, reduceTemplateDocument } from '@orkestrel/template'
 *
 * reduceTemplateDocument(compileTemplate('Hi {{ name }}'), (count) => count + 1, 0) // 3
 * ```
 */
export function reduceTemplateDocument<T>(
	root: TemplateNode,
	callback: (value: T, node: TemplateNode) => T,
	initial: T,
): T {
	return walkTemplateNodes(root).reduce((value, node) => callback(value, node), initial)
}

/**
 * Folds a {@link TemplateNode} bottom-up through a total {@link TemplateHandlerMap}
 * covering every syntax variant, capped at `MAX_DEPTH`.
 *
 * @param node - The node to fold
 * @param handlers - Total handler map keyed by `syntax`
 * @param depth - Current recursion depth. Default: `0`
 * @returns The folded result
 *
 * @example
 * ```ts
 * import { compileTemplate, foldTemplateDocument } from '@orkestrel/template'
 *
 * const doc = compileTemplate('Hi')
 * foldTemplateDocument(doc, {
 *   document: (_, children) => children.reduce((a, b) => a + b, 1),
 *   text: () => 1,
 *   placeholder: () => 1,
 *   output: () => 1,
 *   if: (_, children) => children.reduce((a, b) => a + b, 1),
 *   for: (_, children) => children.reduce((a, b) => a + b, 1),
 *   set: () => 1,
 *   macro: (_, children) => children.reduce((a, b) => a + b, 1),
 *   control: () => 1,
 *   comment: () => 1,
 *   html: () => 1,
 *   markdown: () => 1,
 * }) // 2
 * ```
 */
export function foldTemplateDocument<T>(
	node: TemplateNode,
	handlers: TemplateHandlerMap<T>,
	depth = 0,
): T {
	const next = depth + 1
	const capped = depth >= MAX_DEPTH
	switch (node.syntax) {
		case 'document':
			return handlers.document(
				node,
				capped ? [] : node.children.map((child) => foldTemplateDocument(child, handlers, next)),
			)
		case 'text':
			return handlers.text(node, [])
		case 'placeholder':
			return handlers.placeholder(node, [])
		case 'output':
			return handlers.output(node, [])
		case 'if': {
			const children = capped
				? []
				: [
						...node.body.map((child) => foldTemplateDocument(child, handlers, next)),
						...(node.alternate ?? []).map((child) => foldTemplateDocument(child, handlers, next)),
					]
			return handlers.if(node, children)
		}
		case 'for':
			return handlers.for(
				node,
				capped ? [] : node.body.map((child) => foldTemplateDocument(child, handlers, next)),
			)
		case 'set':
			return handlers.set(node, [])
		case 'macro':
			return handlers.macro(
				node,
				capped ? [] : node.body.map((child) => foldTemplateDocument(child, handlers, next)),
			)
		case 'control':
			return handlers.control(node, [])
		case 'comment':
			return handlers.comment(node, [])
		case 'html':
			return handlers.html(node, [])
		case 'markdown':
			return handlers.markdown(node, [])
	}
}

/**
 * Rewrites one {@link TemplateNode} bottom-up with copy-on-write identity
 * preservation, recording each rebuilt node's direct source in `derivations`.
 *
 * @param node - The node to rewrite
 * @param rewrite - The bottom-up rewrite callback
 * @param derivations - Operation-owned derivation map
 * @param depth - Current recursion depth
 * @returns The rewritten node
 *
 * @example
 * ```ts
 * import { rewriteTemplateNode } from '@orkestrel/template'
 *
 * rewriteTemplateNode({ syntax: 'text', value: 'hi' }, (node) => node, new Map(), 0)
 * ```
 */
export function rewriteTemplateNode(
	node: TemplateNode,
	rewrite: TemplateRewriteHandler,
	derivations: Map<TemplateNode, TemplateNode | undefined>,
	depth: number,
): TemplateNode {
	if (depth >= MAX_DEPTH) return node
	const next = depth + 1
	if (node.syntax === 'if') {
		const body = node.body.map((child) => rewriteTemplateNode(child, rewrite, derivations, next))
		const alternate = node.alternate?.map((child) =>
			rewriteTemplateNode(child, rewrite, derivations, next),
		)
		const bodyChanged = body.some((child, index) => child !== node.body[index])
		const alternateChanged =
			alternate !== undefined &&
			node.alternate !== undefined &&
			alternate.some((child, index) => child !== node.alternate?.[index])
		const rebuilt: TemplateNode =
			!bodyChanged && !alternateChanged
				? node
				: {
						syntax: 'if',
						condition: node.condition,
						body,
						...(alternate !== undefined ? { alternate } : {}),
					}
		const candidate = rewrite(rebuilt)
		const accepted = candidate.syntax === 'document' ? rebuilt : candidate
		if (accepted !== node) {
			derivations.set(accepted, derivations.has(accepted) ? undefined : node)
		}
		return accepted
	}
	if (node.syntax === 'for') {
		const body = node.body.map((child) => rewriteTemplateNode(child, rewrite, derivations, next))
		const changed = body.some((child, index) => child !== node.body[index])
		const rebuilt: TemplateNode = changed
			? { syntax: 'for', targets: node.targets, sequence: node.sequence, body }
			: node
		const candidate = rewrite(rebuilt)
		const accepted = candidate.syntax === 'document' ? rebuilt : candidate
		if (accepted !== node) {
			derivations.set(accepted, derivations.has(accepted) ? undefined : node)
		}
		return accepted
	}
	if (node.syntax === 'macro') {
		const body = node.body.map((child) => rewriteTemplateNode(child, rewrite, derivations, next))
		const changed = body.some((child, index) => child !== node.body[index])
		const rebuilt: TemplateNode = changed
			? { syntax: 'macro', name: node.name, parameters: node.parameters, body }
			: node
		const candidate = rewrite(rebuilt)
		const accepted = candidate.syntax === 'document' ? rebuilt : candidate
		if (accepted !== node) {
			derivations.set(accepted, derivations.has(accepted) ? undefined : node)
		}
		return accepted
	}
	const candidate = rewrite(node)
	const accepted = candidate.syntax === 'document' ? node : candidate
	if (accepted !== node) {
		derivations.set(accepted, derivations.has(accepted) ? undefined : node)
	}
	return accepted
}

/**
 * Rewrites a {@link TemplateDocument} bottom-up (copy-on-write) and returns the
 * rewritten document alongside its output-to-input derivation map.
 *
 * @param document - The document to rewrite
 * @param rewrite - The bottom-up node rewrite callback
 * @returns The rewritten document and its provenance derivations
 *
 * @example
 * ```ts
 * import { compileTemplate, mapTemplateDocument } from '@orkestrel/template'
 *
 * const [rewritten] = mapTemplateDocument(compileTemplate('hi'), (node) =>
 *   node.syntax === 'text' ? { syntax: 'text', value: node.value.toUpperCase() } : node,
 * )
 * rewritten.children[0] // { syntax: 'text', value: 'HI' }
 * ```
 */
export function mapTemplateDocument(
	document: TemplateDocument,
	rewrite: TemplateRewriteHandler,
): TemplateDerivation<TemplateDocument> {
	const derivations = new Map<TemplateNode, TemplateNode | undefined>()
	const children = document.children.map((child) =>
		rewriteTemplateNode(child, rewrite, derivations, 1),
	)
	const changed = children.some((child, index) => child !== document.children[index])
	if (!changed) return [document, derivations]
	const rebuilt: TemplateDocument = { syntax: 'document', children }
	derivations.set(rebuilt, document)
	return [rebuilt, derivations]
}

/**
 * Creates a fresh, pull-based `ReadableStream` over a {@link TemplateDocument}'s
 * direct top-level children in source order.
 *
 * @param document - The document whose top-level children to stream
 * @returns A pull-based stream yielding one top-level node per pull
 *
 * @example
 * ```ts
 * import { compileTemplate, streamTemplateNodes } from '@orkestrel/template'
 *
 * const reader = streamTemplateNodes(compileTemplate('Hi {{ name }}')).getReader()
 * ```
 */
export function streamTemplateNodes(document: TemplateDocument): ReadableStream<TemplateNode> {
	const children = document.children.values()
	return new ReadableStream<TemplateNode>({
		pull(controller) {
			const next = children.next()
			if (!next.done && next.value !== undefined) {
				controller.enqueue(next.value)
			} else {
				controller.close()
			}
		},
	})
}

/**
 * Renders a {@link TemplateExpression} back to canonical Jinja expression syntax
 * that compiles back to an equivalent AST.
 *
 * @param expression - The expression to render
 * @returns Canonical Jinja expression text
 *
 * @example
 * ```ts
 * import { renderTemplateExpression } from '@orkestrel/template'
 *
 * renderTemplateExpression({ term: 'name', name: 'messages' }) // 'messages'
 * ```
 */
export function renderTemplateExpression(expression: TemplateExpression): string {
	switch (expression.term) {
		case 'literal': {
			if (expression.value === null) return 'none'
			if (typeof expression.value === 'boolean') return expression.value ? 'true' : 'false'
			if (typeof expression.value === 'number') return renderTemplateNumber(expression.value)
			return JSON.stringify(expression.value)
		}
		case 'name':
			return expression.name
		case 'member': {
			const target =
				expression.object.term === 'name' ||
				expression.object.term === 'literal' ||
				expression.object.term === 'member' ||
				expression.object.term === 'slice' ||
				expression.object.term === 'call'
					? renderTemplateExpression(expression.object)
					: `(${renderTemplateExpression(expression.object)})`
			if (
				expression.key.term === 'literal' &&
				typeof expression.key.value === 'string' &&
				/^[\p{XID_Start}_]\p{XID_Continue}*$/u.test(expression.key.value)
			) {
				return `${target}.${expression.key.value}`
			}
			return `${target}[${renderTemplateExpression(expression.key)}]`
		}
		case 'slice': {
			const target =
				expression.object.term === 'name' ||
				expression.object.term === 'literal' ||
				expression.object.term === 'member' ||
				expression.object.term === 'slice' ||
				expression.object.term === 'call'
					? renderTemplateExpression(expression.object)
					: `(${renderTemplateExpression(expression.object)})`
			const start = expression.start === undefined ? '' : renderTemplateExpression(expression.start)
			const stop = expression.stop === undefined ? '' : renderTemplateExpression(expression.stop)
			const step =
				expression.step === undefined ? '' : `:${renderTemplateExpression(expression.step)}`
			return `${target}[${start}:${stop}${step}]`
		}
		case 'call': {
			const callee =
				expression.callee.term === 'name' || expression.callee.term === 'member'
					? renderTemplateExpression(expression.callee)
					: `(${renderTemplateExpression(expression.callee)})`
			const argumentsList = [
				...expression.values.map((value) => renderTemplateExpression(value)),
				...expression.keywords.map(
					(keyword) => `${keyword.name}=${renderTemplateExpression(keyword.value)}`,
				),
			]
			return `${callee}(${argumentsList.join(', ')})`
		}
		case 'filter': {
			const inner =
				expression.value.term === 'name' ||
				expression.value.term === 'literal' ||
				expression.value.term === 'member' ||
				expression.value.term === 'slice' ||
				expression.value.term === 'call' ||
				expression.value.term === 'filter'
					? renderTemplateExpression(expression.value)
					: `(${renderTemplateExpression(expression.value)})`
			return `${inner} | ${expression.name}`
		}
		case 'test': {
			const inner =
				expression.value.term === 'conditional' ||
				expression.value.term === 'test' ||
				(expression.value.term === 'unary' && expression.value.operator === 'not') ||
				(expression.value.term === 'binary' &&
					(expression.value.operator === 'and' ||
						expression.value.operator === 'or' ||
						expression.value.operator === 'in' ||
						expression.value.operator === 'not in' ||
						expression.value.operator === '==' ||
						expression.value.operator === '!=' ||
						expression.value.operator === '<' ||
						expression.value.operator === '>' ||
						expression.value.operator === '<=' ||
						expression.value.operator === '>='))
					? `(${renderTemplateExpression(expression.value)})`
					: renderTemplateExpression(expression.value)
			return expression.negated
				? `${inner} is not ${expression.name}`
				: `${inner} is ${expression.name}`
		}
		case 'unary': {
			if (expression.operator === 'not') {
				const inner =
					expression.value.term === 'conditional' ||
					(expression.value.term === 'binary' &&
						(expression.value.operator === 'and' || expression.value.operator === 'or'))
						? `(${renderTemplateExpression(expression.value)})`
						: renderTemplateExpression(expression.value)
				return `not ${inner}`
			}
			const inner =
				expression.value.term === 'name' ||
				expression.value.term === 'literal' ||
				expression.value.term === 'member' ||
				expression.value.term === 'slice' ||
				expression.value.term === 'call' ||
				expression.value.term === 'filter'
					? renderTemplateExpression(expression.value)
					: `(${renderTemplateExpression(expression.value)})`
			return `${expression.operator}${inner}`
		}
		case 'binary': {
			const left =
				expression.left.term === 'binary' ||
				expression.left.term === 'conditional' ||
				expression.left.term === 'test' ||
				(expression.left.term === 'unary' && expression.left.operator === 'not')
					? `(${renderTemplateExpression(expression.left)})`
					: renderTemplateExpression(expression.left)
			const right =
				expression.right.term === 'binary' ||
				expression.right.term === 'conditional' ||
				expression.right.term === 'test' ||
				(expression.right.term === 'unary' && expression.right.operator === 'not')
					? `(${renderTemplateExpression(expression.right)})`
					: renderTemplateExpression(expression.right)
			return `${left} ${expression.operator} ${right}`
		}
		case 'conditional':
			return `(${renderTemplateExpression(expression.consequent)} if ${renderTemplateExpression(expression.condition)} else ${renderTemplateExpression(expression.alternate)})`
	}
}

/**
 * Checks whether a trailing text node ends with a whitespace-only line that
 * Jinja's `lstrip_blocks` would strip before a following block or comment tag.
 *
 * @param node - The preceding sibling node, if any
 * @param atLineStart - Whether the text node itself opened at a line start
 * @returns True if a `+` marker is needed to keep the whitespace verbatim; false otherwise
 *
 * @example
 * ```ts
 * import { matchesTemplateIndent } from '@orkestrel/template'
 *
 * matchesTemplateIndent({ syntax: 'text', value: '  ' }, true) // true
 * ```
 */
export function matchesTemplateIndent(
	node: TemplateNode | undefined,
	atLineStart: boolean,
): boolean {
	if (node?.syntax !== 'text') return false
	const breakIndex = node.value.lastIndexOf('\n')
	const tail = node.value.slice(breakIndex + 1)
	const startsLine = breakIndex !== -1 || atLineStart
	return startsLine && new RegExp(`^${TEMPLATE_SPACE}+$`, 'u').test(tail)
}

/**
 * Renders an ordered list of sibling {@link TemplateNode}s into canonical source
 * text, preserving leading whitespace and trailing newlines against Jinja's
 * `lstrip_blocks` and `trim_blocks` rules with `+` markers where needed.
 *
 * @param nodes - The sibling nodes to render
 * @param precedingNewline - Whether the list opens at a line boundary
 * @returns The canonical template source for the node list
 *
 * @example
 * ```ts
 * import { renderTemplateNodes } from '@orkestrel/template'
 *
 * renderTemplateNodes([{ syntax: 'text', value: 'Hi' }], true) // 'Hi'
 * ```
 */
export function renderTemplateNodes(
	nodes: readonly TemplateNode[],
	precedingNewline: boolean,
): string {
	return nodes
		.map((node, index) => {
			const previous = nodes[index - 1]
			const next = nodes[index + 1]
			const needsOpenPlus = matchesTemplateIndent(previous, index === 1 && precedingNewline)
			const needsClosePlus = next?.syntax === 'text' && next.value.startsWith('\n')
			const openBlock = needsOpenPlus ? '{%+' : '{%'
			const closeBlock = needsClosePlus ? '+%}' : '%}'
			switch (node.syntax) {
				case 'document':
					return renderTemplateNodes(node.children, true)
				case 'text':
					return node.value
				case 'placeholder':
					return node.raw
				case 'output':
					return `{{ ${renderTemplateExpression(node.value)} }}`
				case 'comment': {
					const openComment = needsOpenPlus ? '{#+' : '{#'
					const closeComment = needsClosePlus ? '+#}' : '#}'
					return `${openComment}${node.value}${closeComment}`
				}
				case 'control':
					return `${openBlock} ${node.action} ${closeBlock}`
				case 'set': {
					const target =
						node.target.scope === 'local'
							? node.target.name
							: `${node.target.object}.${node.target.name}`
					return `${openBlock} set ${target} = ${renderTemplateExpression(node.value)} ${closeBlock}`
				}
				case 'html':
					return renderHTML(node.document)
				case 'markdown':
					return renderMarkdown(node.document)
				case 'for': {
					const bodyFirstNewline =
						node.body[0]?.syntax === 'text' && node.body[0].value.startsWith('\n')
					const endOpen = matchesTemplateIndent(node.body.at(-1), node.body.length === 1)
						? '{%+'
						: '{%'
					const headerClose = bodyFirstNewline ? '+%}' : '%}'
					return `${openBlock} for ${node.targets.join(', ')} in ${renderTemplateExpression(node.sequence)} ${headerClose}${renderTemplateNodes(node.body, false)}${endOpen} endfor ${closeBlock}`
				}
				case 'macro': {
					const parameters = node.parameters
						.map((parameter) =>
							parameter.fallback === undefined
								? parameter.name
								: `${parameter.name}=${renderTemplateExpression(parameter.fallback)}`,
						)
						.join(', ')
					const bodyFirstNewline =
						node.body[0]?.syntax === 'text' && node.body[0].value.startsWith('\n')
					const endOpen = matchesTemplateIndent(node.body.at(-1), node.body.length === 1)
						? '{%+'
						: '{%'
					const headerClose = bodyFirstNewline ? '+%}' : '%}'
					return `${openBlock} macro ${node.name}(${parameters}) ${headerClose}${renderTemplateNodes(node.body, false)}${endOpen} endmacro ${closeBlock}`
				}
				case 'if': {
					const bodyFirstNewline =
						node.body[0]?.syntax === 'text' && node.body[0].value.startsWith('\n')
					const branchOpen = matchesTemplateIndent(node.body.at(-1), node.body.length === 1)
						? '{%+'
						: '{%'
					const headerClose = bodyFirstNewline ? '+%}' : '%}'
					const bodyText = renderTemplateNodes(node.body, false)
					if (node.alternate === undefined) {
						return `${openBlock} if ${renderTemplateExpression(node.condition)} ${headerClose}${bodyText}${branchOpen} endif ${closeBlock}`
					}
					const altFirstNewline =
						node.alternate[0]?.syntax === 'text' && node.alternate[0].value.startsWith('\n')
					const endOpen = matchesTemplateIndent(node.alternate.at(-1), node.alternate.length === 1)
						? '{%+'
						: '{%'
					const elseClose = altFirstNewline ? '+%}' : '%}'
					return `${openBlock} if ${renderTemplateExpression(node.condition)} ${headerClose}${bodyText}${branchOpen} else ${elseClose}${renderTemplateNodes(node.alternate, false)}${endOpen} endif ${closeBlock}`
				}
			}
		})
		.join('')
}

/**
 * Renders a {@link TemplateNode} back to canonical template source text.
 *
 * @remarks
 * For every compiled pure-Jinja {@link TemplateDocument}, `compileTemplate(renderTemplate(doc))`
 * produces a structurally equal document and `renderTemplate(compileTemplate(renderTemplate(doc)))`
 * equals `renderTemplate(doc)`.
 *
 * @param node - The node or document to render
 * @returns The canonical template source text
 *
 * @example
 * ```ts
 * import { compileTemplate, renderTemplate } from '@orkestrel/template'
 *
 * renderTemplate(compileTemplate('Hi {{ name }}')) // 'Hi {{ name }}'
 * ```
 */
export function renderTemplate(node: TemplateNode): string {
	const rendered =
		node.syntax === 'document'
			? renderTemplateNodes(node.children, true)
			: renderTemplateNodes([node], true)
	return node.syntax === 'document' && rendered.endsWith('\n') ? `${rendered}\n` : rendered
}

// === Markdown sanitization and template projection leaves

/**
 * Sanitizes a fenced code block language info string to a single token free of
 * whitespace, line breaks, backticks, and tildes.
 *
 * @param lang - The raw fence info-string language value
 * @returns The sanitized single-token language tag, or `undefined` when empty
 *
 * @example
 * ```ts
 * import { sanitizeTemplateMarkdownLanguage } from '@orkestrel/template'
 *
 * sanitizeTemplateMarkdownLanguage('ts\n```\n[x](javascript:alert(1))') // 'ts'
 * sanitizeTemplateMarkdownLanguage('  ') // undefined
 * ```
 */
export function sanitizeTemplateMarkdownLanguage(lang: string): string | undefined {
	const token = /^[^\s`~]+/u.exec(lang.trim())?.[0]
	return token !== undefined && token.length > 0 ? token : undefined
}

/**
 * Collapses line breaks inside inline markdown text to single spaces so inline
 * spans stay on one line through round-trip parsing.
 *
 * @param value - The inline text string to normalize
 * @returns The single-line string with `\r\n`, `\r`, and `\n` replaced by `' '`
 *
 * @example
 * ```ts
 * import { normalizeTemplateMarkdownText } from '@orkestrel/template'
 *
 * normalizeTemplateMarkdownText('a\n\nb') // 'a  b'
 * ```
 */
export function normalizeTemplateMarkdownText(value: string): string {
	return value.replace(/\r\n?|\n/gu, ' ')
}

/**
 * Sanitizes inline `@orkestrel/markdown` nodes recursively by unwrapping unsafe
 * `LinkNode` elements, dropping unsafe `ImageNode` elements, and collapsing
 * line breaks inside `CodeSpanNode` values.
 *
 * @param nodes - The inline nodes to sanitize
 * @param options - Optional HTML sanitization allowlist settings
 * @param depth - Current recursion depth. Default: `0`
 * @returns The sanitized inline nodes
 *
 * @example
 * ```ts
 * import { parseInline } from '@orkestrel/markdown'
 * import { sanitizeTemplateMarkdownInlines } from '@orkestrel/template'
 *
 * sanitizeTemplateMarkdownInlines(parseInline('[x](javascript:alert(1))')) // [{ element: 'text', value: 'x' }]
 * ```
 */
export function sanitizeTemplateMarkdownInlines(
	nodes: readonly InlineNode[],
	options?: HTMLSanitizeOptions,
	depth = 0,
): readonly InlineNode[] {
	if (depth >= MAX_DEPTH) return []
	const schemes = options?.schemes ?? SAFE_URL_SCHEMES
	const sanitized: InlineNode[] = []
	for (const child of nodes) {
		if (child.element === 'code') {
			sanitized.push({
				element: 'code',
				value: normalizeTemplateMarkdownText(child.value),
			})
			continue
		}
		if (child.element === 'tag') {
			sanitized.push({
				element: 'tag',
				value: normalizeTemplateMarkdownText(child.value),
			})
			continue
		}
		if (child.element === 'link') {
			const children = sanitizeTemplateMarkdownInlines(child.children, options, depth + 1)
			const cleanHref = sanitizeURL(child.href, schemes)
			if (cleanHref === '') {
				for (const inner of children) sanitized.push(inner)
			} else {
				sanitized.push({
					element: 'link',
					href: cleanHref,
					...(child.title !== undefined ? { title: child.title } : {}),
					children,
				})
			}
			continue
		}
		if (child.element === 'image') {
			const cleanSrc = sanitizeURL(child.src, schemes)
			if (cleanSrc !== '') {
				sanitized.push({
					element: 'image',
					src: cleanSrc,
					...(child.title !== undefined ? { title: child.title } : {}),
					children: sanitizeTemplateMarkdownInlines(child.children, options, depth + 1),
				})
			}
			continue
		}
		if (child.element === 'emphasis') {
			sanitized.push({
				element: 'emphasis',
				strong: child.strong,
				children: sanitizeTemplateMarkdownInlines(child.children, options, depth + 1),
			})
			continue
		}
		sanitized.push(child)
	}
	return coalesceText(sanitized)
}

/**
 * Sanitizes block `@orkestrel/markdown` nodes recursively through
 * `sanitizeTemplateMarkdown`, dropping any node that sanitizes to `undefined`.
 *
 * @param nodes - The block nodes to sanitize
 * @param options - Optional HTML sanitization allowlist settings
 * @param depth - Current recursion depth. Default: `0`
 * @returns The sanitized block nodes
 *
 * @example
 * ```ts
 * import { parseMarkdown } from '@orkestrel/markdown'
 * import { sanitizeTemplateMarkdownBlocks } from '@orkestrel/template'
 *
 * sanitizeTemplateMarkdownBlocks(parseMarkdown('Hi').children).length // 1
 * ```
 */
export function sanitizeTemplateMarkdownBlocks(
	nodes: readonly BlockNode[],
	options?: HTMLSanitizeOptions,
	depth = 0,
): readonly BlockNode[] {
	if (depth >= MAX_DEPTH) return []
	const blocks: BlockNode[] = []
	for (const block of nodes) {
		const clean = sanitizeTemplateMarkdown(block, options, depth)
		if (clean !== undefined && isBlockNode(clean)) blocks.push(clean)
	}
	return blocks
}

/**
 * Sanitizes a `@orkestrel/markdown` node recursively by unwrapping any
 * `LinkNode` whose `href` fails `sanitizeURL`, dropping any `ImageNode` whose
 * `src` fails `sanitizeURL` or `DefinitionNode` whose `href` fails
 * `sanitizeURL`, collapsing `CodeSpanNode` and `HTMLTagNode` line breaks, and
 * sanitizing `CodeBlockNode` fence languages.
 *
 * @param node - The markdown AST node to sanitize
 * @param options - Optional HTML sanitization allowlist settings
 * @param depth - Current recursion depth. Default: `0`
 * @returns The sanitized node, or `undefined` when dropped
 *
 * @example
 * ```ts
 * import { parseMarkdown } from '@orkestrel/markdown'
 * import { sanitizeTemplateMarkdown } from '@orkestrel/template'
 *
 * sanitizeTemplateMarkdown(parseMarkdown('![x](javascript:alert(1))')) // { element: 'document', children: [{ element: 'paragraph', children: [] }] }
 * ```
 */
export function sanitizeTemplateMarkdown(
	node: MarkdownNode,
	options?: HTMLSanitizeOptions,
	depth = 0,
): MarkdownNode | undefined {
	if (depth >= MAX_DEPTH) return undefined
	const schemes = options?.schemes ?? SAFE_URL_SCHEMES
	switch (node.element) {
		case 'text':
		case 'break':
		case 'rule':
		case 'html':
			return node
		case 'code':
			return {
				element: 'code',
				value: normalizeTemplateMarkdownText(node.value),
			}
		case 'tag':
			return {
				element: 'tag',
				value: normalizeTemplateMarkdownText(node.value),
			}
		case 'definition': {
			const cleanHref = sanitizeURL(node.href, schemes)
			if (cleanHref === '') return undefined
			return {
				element: 'definition',
				label: node.label,
				href: cleanHref,
				...(node.title !== undefined ? { title: node.title } : {}),
			}
		}
		case 'fence': {
			const lang = node.lang !== undefined ? sanitizeTemplateMarkdownLanguage(node.lang) : undefined
			return {
				element: 'fence',
				...(lang !== undefined ? { lang } : {}),
				code: node.code,
			}
		}
		case 'image': {
			const cleanSrc = sanitizeURL(node.src, schemes)
			if (cleanSrc === '') return undefined
			return {
				element: 'image',
				src: cleanSrc,
				...(node.title !== undefined ? { title: node.title } : {}),
				children: sanitizeTemplateMarkdownInlines(node.children, options, depth + 1),
			}
		}
		case 'link': {
			const children = sanitizeTemplateMarkdownInlines(node.children, options, depth + 1)
			const cleanHref = sanitizeURL(node.href, schemes)
			if (cleanHref === '') {
				if (children.length === 0) return undefined
				if (children.length === 1) return children[0]
				return {
					element: 'text',
					value: children.map((child) => flattenText(child)).join(''),
				}
			}
			return {
				element: 'link',
				href: cleanHref,
				...(node.title !== undefined ? { title: node.title } : {}),
				children,
			}
		}
		case 'emphasis':
			return {
				element: 'emphasis',
				strong: node.strong,
				children: sanitizeTemplateMarkdownInlines(node.children, options, depth + 1),
			}
		case 'heading':
			return {
				element: 'heading',
				level: node.level,
				children: sanitizeTemplateMarkdownInlines(node.children, options, depth + 1),
			}
		case 'paragraph':
			return {
				element: 'paragraph',
				children: sanitizeTemplateMarkdownInlines(node.children, options, depth + 1),
			}
		case 'blockquote':
			return {
				element: 'blockquote',
				children: sanitizeTemplateMarkdownBlocks(node.children, options, depth + 1),
			}
		case 'entry':
			return {
				element: 'entry',
				children: sanitizeTemplateMarkdownBlocks(node.children, options, depth + 1),
			}
		case 'list': {
			const items: ListItemNode[] = node.items.map((item) => ({
				element: 'entry',
				children: sanitizeTemplateMarkdownBlocks(item.children, options, depth + 1),
			}))
			return { element: 'list', ordered: node.ordered, start: node.start, items }
		}
		case 'table':
			return {
				element: 'table',
				header: node.header.map((cell) =>
					sanitizeTemplateMarkdownInlines(cell, options, depth + 1),
				),
				rows: node.rows.map((row) =>
					row.map((cell) => sanitizeTemplateMarkdownInlines(cell, options, depth + 1)),
				),
				align: node.align,
			}
		case 'document':
			return {
				element: 'document',
				children: sanitizeTemplateMarkdownBlocks(node.children, options, depth + 1),
			}
	}
}

/**
 * Resolves a Private Use Area sentinel prefix absent from `combined`.
 *
 * @param combined - Concatenated template text and fill values in one markdown run
 * @returns The collision-free sentinel prefix
 *
 * @example
 * ```ts
 * import { resolveMarkdownMarker } from '@orkestrel/template'
 *
 * resolveMarkdownMarker('plain text') // '\uE000\uE001'
 * ```
 */
export function resolveMarkdownMarker(combined: string): string {
	for (let k = 0; k <= combined.length; k += 1) {
		const candidate = `\uE000${'\uE002'.repeat(k)}\uE001`
		if (!combined.includes(candidate)) return candidate
	}
	return `\uE000${'\uE002'.repeat(combined.length + 1)}\uE001`
}

/**
 * Replaces every sentinel slot in a parsed markdown leaf string with its
 * literal dynamic fill string in a single pass.
 *
 * @param text - Parsed leaf string possibly holding sentinel slots
 * @param pattern - RegExp matching sentinel slots for this run
 * @param fills - Indexed dynamic fill strings
 * @returns The restored literal string
 *
 * @example
 * ```ts
 * import { restoreMarkdownText } from '@orkestrel/template'
 *
 * restoreMarkdownText('\uE000\uE0010\uE003', /\uE000\uE001(\d+)\uE003/gu, ['Ada']) // 'Ada'
 * ```
 */
export function restoreMarkdownText(
	text: string,
	pattern: RegExp,
	fills: readonly string[],
): string {
	return text.replace(new RegExp(pattern.source, pattern.flags), (match, digits: string) => {
		const value = fills[Number(digits)]
		return value ?? match
	})
}

/**
 * Restores sentinel slots inside a list of parsed inline markdown nodes,
 * collapsing line breaks inside substituted dynamic fills and `CodeSpanNode`
 * values so inline content stays single-line across round-trips.
 *
 * @param nodes - Inline nodes parsed from sentinel-substituted markdown
 * @param pattern - RegExp matching sentinel slots
 * @param fills - Indexed dynamic fill strings
 * @param depth - Current recursion depth. Default: `0`
 * @returns The inline nodes with dynamic fills restored as literal leaves
 *
 * @example
 * ```ts
 * import { restoreMarkdownInlines } from '@orkestrel/template'
 *
 * restoreMarkdownInlines([{ element: 'text', value: 'hi' }], /\uE000\uE001(\d+)\uE003/gu, []) // [{ element: 'text', value: 'hi' }]
 * ```
 */
export function restoreMarkdownInlines(
	nodes: readonly InlineNode[],
	pattern: RegExp,
	fills: readonly string[],
	depth = 0,
): readonly InlineNode[] {
	if (depth >= MAX_DEPTH) return nodes
	const inlineFills = fills.some((fill) => /[\r\n]/u.test(fill))
		? fills.map((fill) => normalizeTemplateMarkdownText(fill))
		: fills
	return nodes.map((node) => {
		switch (node.element) {
			case 'text':
				return { element: 'text', value: restoreMarkdownText(node.value, pattern, inlineFills) }
			case 'code':
				return {
					element: 'code',
					value: normalizeTemplateMarkdownText(
						restoreMarkdownText(node.value, pattern, inlineFills),
					),
				}
			case 'tag':
				return {
					element: 'tag',
					value: normalizeTemplateMarkdownText(
						restoreMarkdownText(node.value, pattern, inlineFills),
					),
				}
			case 'break':
				return node
			case 'emphasis':
				return {
					element: 'emphasis',
					strong: node.strong,
					children: restoreMarkdownInlines(node.children, pattern, inlineFills, depth + 1),
				}
			case 'link': {
				const title =
					node.title !== undefined
						? normalizeTemplateMarkdownText(restoreMarkdownText(node.title, pattern, inlineFills))
						: undefined
				return {
					element: 'link',
					href: restoreMarkdownText(node.href, pattern, inlineFills),
					...(title !== undefined ? { title } : {}),
					children: restoreMarkdownInlines(node.children, pattern, inlineFills, depth + 1),
				}
			}
			case 'image': {
				const title =
					node.title !== undefined
						? normalizeTemplateMarkdownText(restoreMarkdownText(node.title, pattern, inlineFills))
						: undefined
				return {
					element: 'image',
					src: restoreMarkdownText(node.src, pattern, inlineFills),
					...(title !== undefined ? { title } : {}),
					children: restoreMarkdownInlines(node.children, pattern, inlineFills, depth + 1),
				}
			}
		}
	})
}

/**
 * Restores sentinel slots inside a parsed block markdown node, keeping
 * verbatim line breaks only inside `CodeBlockNode.code` and sanitizing
 * `CodeBlockNode.lang` to a single token.
 *
 * @param node - Block node parsed from sentinel-substituted markdown
 * @param pattern - RegExp matching sentinel slots
 * @param fills - Indexed dynamic fill strings
 * @param depth - Current recursion depth. Default: `0`
 * @returns The block node with dynamic fills restored as literal leaves
 *
 * @example
 * ```ts
 * import { restoreMarkdownBlock } from '@orkestrel/template'
 *
 * restoreMarkdownBlock({ element: 'rule' }, /\uE000\uE001(\d+)\uE003/gu, []) // { element: 'rule' }
 * ```
 */
export function restoreMarkdownBlock(
	node: BlockNode,
	pattern: RegExp,
	fills: readonly string[],
	depth = 0,
): BlockNode {
	if (depth >= MAX_DEPTH) return node
	switch (node.element) {
		case 'rule':
			return node
		case 'html':
			return {
				element: 'html',
				value: restoreMarkdownText(node.value, pattern, fills),
			}
		case 'definition': {
			const title =
				node.title !== undefined
					? normalizeTemplateMarkdownText(restoreMarkdownText(node.title, pattern, fills))
					: undefined
			return {
				element: 'definition',
				label: normalizeTemplateMarkdownText(restoreMarkdownText(node.label, pattern, fills)),
				href: normalizeTemplateMarkdownText(restoreMarkdownText(node.href, pattern, fills)),
				...(title !== undefined ? { title } : {}),
			}
		}
		case 'heading':
			return {
				element: 'heading',
				level: node.level,
				children: restoreMarkdownInlines(node.children, pattern, fills, depth + 1),
			}
		case 'paragraph':
			return {
				element: 'paragraph',
				children: restoreMarkdownInlines(node.children, pattern, fills, depth + 1),
			}
		case 'fence': {
			const lang =
				node.lang !== undefined
					? sanitizeTemplateMarkdownLanguage(restoreMarkdownText(node.lang, pattern, fills))
					: undefined
			return {
				element: 'fence',
				...(lang !== undefined ? { lang } : {}),
				code: restoreMarkdownText(node.code, pattern, fills),
			}
		}
		case 'blockquote':
			return {
				element: 'blockquote',
				children: node.children.map((child) =>
					restoreMarkdownBlock(child, pattern, fills, depth + 1),
				),
			}
		case 'list':
			return {
				element: 'list',
				ordered: node.ordered,
				start: node.start,
				items: node.items.map((item) => ({
					element: 'entry',
					children: item.children.map((child) =>
						restoreMarkdownBlock(child, pattern, fills, depth + 1),
					),
				})),
			}
		case 'table':
			return {
				element: 'table',
				header: node.header.map((cell) => restoreMarkdownInlines(cell, pattern, fills, depth + 1)),
				rows: node.rows.map((row) =>
					row.map((cell) => restoreMarkdownInlines(cell, pattern, fills, depth + 1)),
				),
				align: node.align,
			}
	}
}

/**
 * Builds sanitized markdown blocks from a contiguous run of template-authored
 * literal text (`true`) and dynamic scalar fill strings (`false`), keeping
 * dynamic scalars strictly literal leaf text.
 *
 * @param run - Ordered `[literal, text]` entries in the run
 * @param options - Optional HTML sanitization allowlist settings
 * @returns The sanitized block nodes produced from the run
 *
 * @example
 * ```ts
 * import { buildTemplateMarkdownBlocks } from '@orkestrel/template'
 *
 * buildTemplateMarkdownBlocks([[true, '# '], [false, 'Ada']])[0]?.element // 'heading'
 * ```
 */
export function buildTemplateMarkdownBlocks(
	run: ReadonlyArray<readonly [literal: boolean, text: string]>,
	options?: HTMLSanitizeOptions,
): readonly BlockNode[] {
	const hasFill = run.some(([literal, text]) => !literal && text.length > 0)
	if (!hasFill) {
		const parsed = parseMarkdown(run.map(([, text]) => text).join(''))
		const clean = sanitizeTemplateMarkdown(parsed, options)
		return clean !== undefined && clean.element === 'document' ? clean.children : []
	}
	const combined = run.map(([, text]) => text).join('')
	const prefix = resolveMarkdownMarker(combined)
	const fills: string[] = []
	const markedParts: string[] = []
	for (const [literal, text] of run) {
		if (literal || text.length === 0) {
			markedParts.push(text)
			continue
		}
		const slot = `${prefix}${fills.length}\uE003`
		fills.push(text)
		markedParts.push(slot)
	}
	const parsed = parseMarkdown(markedParts.join(''))
	const pattern = new RegExp(`${prefix}(\\d+)\uE003`, 'gu')
	const restored: MarkdownDocument = {
		element: 'document',
		children: parsed.children.map((block) => restoreMarkdownBlock(block, pattern, fills)),
	}
	const clean = sanitizeTemplateMarkdown(restored, options)
	return clean !== undefined && clean.element === 'document' ? clean.children : []
}
