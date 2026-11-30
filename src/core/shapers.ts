import type { ContractShape } from '@orkestrel/contract'
import type { HTMLDocument, HTMLNode, HTMLSanitizeOptions } from '@orkestrel/html'
import type {
	BlockNode,
	InlineNode,
	ListItemNode,
	MarkdownDocument,
	MarkdownNode,
} from '@orkestrel/markdown'
import type {
	TemplateDocument,
	TemplateEvaluateOptions,
	TemplateFillValues,
	TemplateHTMLOptions,
	TemplatePlaceholder,
} from './types.js'
import { isArray, isString, objectShape, optionalShape, stringShape } from '@orkestrel/contract'
import {
	HTML,
	isHTMLDocument,
	isHTMLNode,
	MAX_DEPTH,
	mergeText,
	SAFE_URL_SCHEMES,
	sanitizeURL,
} from '@orkestrel/html'
import {
	coalesceText,
	htmlToMarkdown,
	isBlockNode,
	isInlineNode,
	markdownToHTML,
	parseMarkdown,
} from '@orkestrel/markdown'
import { compileTemplate } from './compilers.js'
import { TemplateError } from './errors.js'
import { evaluateTaggedTemplateParts, evaluateTemplateParts } from './helpers.js'
import { isTemplateDocument } from './validators.js'

// The templates shape and projection inventory — layers over `helpers.ts` and
// `validators.ts`, so constructing `@orkestrel/html`'s `HTML` sanitizer here
// keeps the leaf pair strictly class-free.

/**
 * Builds the `@orkestrel/contract` object shape describing a template's
 * declared placeholders.
 *
 * @remarks
 * Each placeholder becomes a `stringShape` carrying its `description`;
 * `required === false` wraps it in `optionalShape`. Used by `Template` to
 * compile its `parameters()` contract once per instance.
 *
 * @param placeholders - The declared placeholders to shape
 * @returns The contract shape for `createContract`
 *
 * @example
 * ```ts
 * import { placeholderShape } from '@orkestrel/template'
 * import { createContract } from '@orkestrel/contract'
 *
 * const contract = createContract(placeholderShape([{ name: 'city' }]))
 * ```
 */
export function placeholderShape(placeholders: readonly TemplatePlaceholder[]): ContractShape {
	const properties: Record<string, ContractShape> = {}
	for (const placeholder of placeholders) {
		const description = placeholder.description
		const field = stringShape({
			...(description !== undefined ? { description } : {}),
		})
		properties[placeholder.name] = placeholder.required === false ? optionalShape(field) : field
	}
	return objectShape(properties)
}

/**
 * Normalizes an `@orkestrel/html` node into a document and enforces
 * `@orkestrel/html`'s unlowerable sanitize floor, failing closed to an empty
 * document on off-shape input.
 *
 * @param node - The HTML document or node to sanitize
 * @param options - Optional allowlist overrides (cannot lower `@orkestrel/html`'s security floor)
 * @returns The sanitized {@link HTMLDocument}
 *
 * @example
 * ```ts
 * import { sanitizeTemplateHTML } from '@orkestrel/template'
 *
 * sanitizeTemplateHTML({ category: 'element', name: 'script', attributes: [], children: [] }).children // []
 * ```
 */
export function sanitizeTemplateHTML(node: HTMLNode, options?: HTMLSanitizeOptions): HTMLDocument {
	const document: HTMLDocument =
		node.category === 'document' ? node : { category: 'document', children: [node] }
	if (!isHTMLDocument(document)) return { category: 'document', children: [] }
	return new HTML(document).sanitize(options).document
}

/**
 * Projects a compiled template document or Jinja source into a sanitized
 * {@link HTMLDocument}.
 *
 * @remarks
 * Plain string template text and interpolated scalar values always become safe
 * `TextNode` leaves rather than raw HTML markup, eliminating XSS from fill
 * strings. Embedded `HTMLNode` leaves and fill values pass through
 * `sanitizeTemplateHTML`, and embedded `MarkdownNode` leaves and fill values
 * project through `markdownToHTML` then `sanitizeTemplateHTML`.
 *
 * @param source - A compiled {@link TemplateDocument} or Jinja source string
 * @param values - Optional runtime values record
 * @param options - Optional evaluation and HTML sanitization settings
 * @returns A sanitized {@link HTMLDocument}
 *
 * @example
 * ```ts
 * import { templateToHTML } from '@orkestrel/template'
 *
 * templateToHTML('Hi {{ name }}', { name: '<b>Ada</b>' }).children
 * // [{ category: 'text', value: 'Hi <b>Ada</b>' }]
 * ```
 */
export function templateToHTML(
	source: TemplateDocument | string,
	values?: TemplateFillValues,
	options?: TemplateHTMLOptions,
): HTMLDocument {
	const document = isString(source) ? compileTemplate(source) : source
	if (!isTemplateDocument(document)) {
		throw new TemplateError(
			'INVALID',
			'templateToHTML requires a valid TemplateDocument or source string.',
		)
	}
	const parts = evaluateTemplateParts(document, values, options)
	const children: HTMLNode[] = []
	for (const part of parts) {
		if (typeof part === 'string') {
			if (part.length > 0) children.push({ category: 'text', value: part })
			continue
		}
		if (isHTMLNode(part)) {
			const clean = sanitizeTemplateHTML(part, options?.sanitize)
			for (const child of clean.children) children.push(child)
			continue
		}
		const projected = markdownToHTML(part)
		const clean = sanitizeTemplateHTML(projected, options?.sanitize)
		for (const child of clean.children) children.push(child)
	}
	return { category: 'document', children: mergeText(children) }
}

/**
 * Sanitizes inline `@orkestrel/markdown` nodes recursively by unwrapping unsafe
 * `LinkNode` elements and dropping unsafe `ImageNode` elements.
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
		if (child.element === 'link') {
			const children = sanitizeTemplateMarkdownInlines(child.children, options, depth + 1)
			const cleanHref = sanitizeURL(child.href, schemes)
			if (cleanHref === '') {
				for (const inner of children) sanitized.push(inner)
			} else {
				sanitized.push({ element: 'link', href: cleanHref, children })
			}
			continue
		}
		if (child.element === 'image') {
			const cleanSrc = sanitizeURL(child.src, schemes)
			if (cleanSrc !== '') {
				sanitized.push({
					element: 'image',
					src: cleanSrc,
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
 * `LinkNode` whose `href` fails `sanitizeURL` and dropping any `ImageNode`
 * whose `src` fails `sanitizeURL`.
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
		case 'codeSpan':
		case 'break':
		case 'thematicBreak':
		case 'codeBlock':
			return node
		case 'image': {
			const cleanSrc = sanitizeURL(node.src, schemes)
			if (cleanSrc === '') return undefined
			return {
				element: 'image',
				src: cleanSrc,
				children: sanitizeTemplateMarkdownInlines(node.children, options, depth + 1),
			}
		}
		case 'link': {
			const children = sanitizeTemplateMarkdownInlines(node.children, options, depth + 1)
			const cleanHref = sanitizeURL(node.href, schemes)
			if (cleanHref === '') {
				if (children.length === 0) return undefined
				if (children.length === 1) return children[0]
				return { element: 'paragraph', children }
			}
			return { element: 'link', href: cleanHref, children }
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
		case 'listItem':
			return {
				element: 'listItem',
				children: sanitizeTemplateMarkdownBlocks(node.children, options, depth + 1),
			}
		case 'list': {
			const items: ListItemNode[] = node.items.map((item) => ({
				element: 'listItem',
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
 * Resolves a Private Use Area sentinel prefix guaranteed absent from `combined`.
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
 * Restores sentinel slots inside a list of parsed inline markdown nodes.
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
	return nodes.map((node) => {
		switch (node.element) {
			case 'text':
				return { element: 'text', value: restoreMarkdownText(node.value, pattern, fills) }
			case 'codeSpan':
				return { element: 'codeSpan', value: restoreMarkdownText(node.value, pattern, fills) }
			case 'break':
				return node
			case 'emphasis':
				return {
					element: 'emphasis',
					strong: node.strong,
					children: restoreMarkdownInlines(node.children, pattern, fills, depth + 1),
				}
			case 'link':
				return {
					element: 'link',
					href: restoreMarkdownText(node.href, pattern, fills),
					children: restoreMarkdownInlines(node.children, pattern, fills, depth + 1),
				}
			case 'image':
				return {
					element: 'image',
					src: restoreMarkdownText(node.src, pattern, fills),
					children: restoreMarkdownInlines(node.children, pattern, fills, depth + 1),
				}
		}
	})
}

/**
 * Restores sentinel slots inside a parsed block markdown node.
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
 * restoreMarkdownBlock({ element: 'thematicBreak' }, /\uE000\uE001(\d+)\uE003/gu, []) // { element: 'thematicBreak' }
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
		case 'thematicBreak':
			return node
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
		case 'codeBlock':
			return {
				element: 'codeBlock',
				...(node.lang !== undefined
					? { lang: restoreMarkdownText(node.lang, pattern, fills) }
					: {}),
				code: restoreMarkdownText(node.code, pattern, fills),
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
					element: 'listItem',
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
 * Parses a contiguous run of template-authored literal text (`true`) and
 * dynamic scalar fill strings (`false`) into sanitized markdown blocks while
 * keeping dynamic scalars strictly literal leaf text.
 *
 * @param run - Ordered `[literal, text]` entries in the run
 * @param options - Optional HTML sanitization allowlist settings
 * @returns The sanitized block nodes produced from the run
 *
 * @example
 * ```ts
 * import { parseTemplateMarkdownRun } from '@orkestrel/template'
 *
 * parseTemplateMarkdownRun([[true, '# '], [false, 'Ada']])[0]?.element // 'heading'
 * ```
 */
export function parseTemplateMarkdownRun(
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

/**
 * Projects a compiled template document or Jinja source into a canonical
 * {@link MarkdownDocument}.
 *
 * @remarks
 * Template-authored literal text parses through `parseMarkdown`, while dynamic
 * scalar fill values stay literal `TextRun` leaves and are never parsed as
 * Markdown syntax. Embedded `HTMLNode` values sanitize through
 * `sanitizeTemplateHTML`, project through `htmlToMarkdown`, and sanitize URL
 * schemes; embedded `MarkdownNode` values sanitize URL schemes by unwrapping
 * unsafe `LinkNode` elements and dropping unsafe `ImageNode` elements.
 * `@orkestrel/markdown` has no raw-HTML AST node and emits `TextRun` text
 * verbatim in `renderMarkdown`, so callers targeting a third-party raw-HTML
 * Markdown renderer must use `templateToHTML` or sanitize at that HTML boundary.
 *
 * @param source - A compiled {@link TemplateDocument} or Jinja source string
 * @param values - Optional runtime values record
 * @param options - Optional evaluation and HTML sanitization settings
 * @returns A {@link MarkdownDocument}
 *
 * @example
 * ```ts
 * import { templateToMarkdown } from '@orkestrel/template'
 *
 * templateToMarkdown('# Hello {{ name }}', { name: 'Ada' }).children[0]?.element // 'heading'
 * ```
 */
export function templateToMarkdown(
	source: TemplateDocument | string,
	values?: TemplateFillValues,
	options?: TemplateEvaluateOptions,
): MarkdownDocument {
	const document = isString(source) ? compileTemplate(source) : source
	if (!isTemplateDocument(document)) {
		throw new TemplateError(
			'INVALID',
			'templateToMarkdown requires a valid TemplateDocument or source string.',
		)
	}
	const parts = evaluateTaggedTemplateParts(document, values, options)
	const grouped = parts.reduce<
		Array<ReadonlyArray<readonly [literal: boolean, text: string]> | HTMLNode | MarkdownNode>
	>((runs, [literal, part]) => {
		if (typeof part !== 'string') return [...runs, part]
		const previous = runs.at(-1)
		if (isArray(previous)) {
			const entry: readonly [boolean, string] = [literal, part]
			return [...runs.slice(0, -1), [...previous, entry]]
		}
		return [...runs, [[literal, part]]]
	}, [])
	const blocks: BlockNode[] = []
	for (const part of grouped) {
		if (isArray(part)) {
			for (const block of parseTemplateMarkdownRun(part, options?.sanitize)) blocks.push(block)
			continue
		}
		if (isHTMLNode(part)) {
			const clean = sanitizeTemplateHTML(part, options?.sanitize)
			const projected = htmlToMarkdown(clean)
			const sanitized = sanitizeTemplateMarkdown(projected, options?.sanitize)
			if (sanitized !== undefined && sanitized.element === 'document') {
				for (const block of sanitized.children) blocks.push(block)
			}
			continue
		}
		const sanitized = sanitizeTemplateMarkdown(part, options?.sanitize)
		if (sanitized === undefined) continue
		if (sanitized.element === 'document' || sanitized.element === 'listItem') {
			for (const block of sanitized.children) blocks.push(block)
		} else if (isBlockNode(sanitized)) {
			blocks.push(sanitized)
		} else if (isInlineNode(sanitized)) {
			blocks.push({ element: 'paragraph', children: [sanitized] })
		}
	}
	return { element: 'document', children: blocks }
}
