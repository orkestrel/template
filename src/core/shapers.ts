import type { ContractShape } from '@orkestrel/contract'
import type { HTMLDocument, HTMLNode, HTMLSanitizeOptions } from '@orkestrel/html'
import type { BlockNode, MarkdownDocument, MarkdownNode } from '@orkestrel/markdown'
import type {
	TemplateDocument,
	TemplateEvaluateOptions,
	TemplateFillValues,
	TemplateHTMLOptions,
	TemplatePlaceholder,
} from './types.js'
import {
	arrayShape,
	booleanShape,
	isArray,
	isString,
	jsonShape,
	objectShape,
	optionalShape,
	stringShape,
	unionShape,
} from '@orkestrel/contract'
import { HTML, isHTMLDocument, isHTMLNode, mergeText } from '@orkestrel/html'
import { htmlToMarkdown, isBlockNode, isInlineNode, markdownToHTML } from '@orkestrel/markdown'
import { compileTemplate } from './compilers.js'
import { TemplateError } from './errors.js'
import {
	buildTemplateMarkdownBlocks,
	evaluateTaggedTemplateParts,
	evaluateTemplateParts,
	sanitizeTemplateMarkdown,
} from './helpers.js'
import { isTemplateDocument } from './validators.js'

// The templates shape and projection inventory — layers over `helpers.ts` and
// `validators.ts`, so constructing `@orkestrel/html`'s `HTML` sanitizer here
// keeps the leaf pair strictly class-free.

/**
 * Shapes a {@link TemplatePlaceholder} record in lockstep with `isTemplatePlaceholder`.
 *
 * @example
 * ```ts
 * import { createContract } from '@orkestrel/contract'
 * import { templatePlaceholderShape } from '@orkestrel/template'
 *
 * createContract(templatePlaceholderShape).is({ name: 'city' }) // true
 * ```
 */
export const templatePlaceholderShape: ContractShape = objectShape({
	name: stringShape({ min: 1 }),
	path: optionalShape(
		unionShape(stringShape({ min: 1 }), arrayShape(stringShape({ min: 1 }), { min: 1 })),
	),
	required: optionalShape(booleanShape()),
	fallback: optionalShape(jsonShape()),
	description: optionalShape(stringShape()),
})

/**
 * Shapes a {@link TemplateDefinition} record in lockstep with `isTemplateDefinition`.
 *
 * @example
 * ```ts
 * import { createContract } from '@orkestrel/contract'
 * import { templateDefinitionShape } from '@orkestrel/template'
 *
 * createContract(templateDefinitionShape).is({
 * 	id: 'greeting',
 * 	name: 'greeting',
 * 	content: 'Hi {{name}}',
 * 	placeholders: [{ name: 'name' }],
 * }) // true
 * ```
 */
export const templateDefinitionShape: ContractShape = objectShape({
	id: stringShape({ min: 1 }),
	name: stringShape({ min: 1 }),
	content: stringShape(),
	placeholders: arrayShape(templatePlaceholderShape),
	summary: optionalShape(stringShape()),
	description: optionalShape(stringShape()),
	category: optionalShape(stringShape()),
	tags: optionalShape(arrayShape(stringShape())),
})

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
 * Projects a compiled template document or Jinja source into a canonical
 * {@link MarkdownDocument}.
 *
 * @remarks
 * Template-authored literal text parses through `parseMarkdown`, while dynamic
 * scalar fill values stay literal leaves and are never parsed as Markdown
 * syntax. Inline dynamic fills and `CodeSpanNode` values collapse line breaks
 * (`\r\n`, `\r`, `\n`) to single spaces so round-tripping through
 * `renderMarkdown` and `parseMarkdown` never splits headings, table rows,
 * code spans, or paragraphs; `CodeBlockNode.lang` sanitizes to a single token
 * free of whitespace, backticks, and tildes; and `CodeBlockNode.code` preserves
 * line breaks verbatim inside dynamically sized fences. Embedded `HTMLNode`
 * values sanitize through `sanitizeTemplateHTML`, project through
 * `htmlToMarkdown`, and sanitize URL schemes; embedded `MarkdownNode` values
 * sanitize URL schemes by unwrapping unsafe `LinkNode` elements and dropping
 * unsafe `ImageNode` and `DefinitionNode` elements. `markdownToHTML` projects
 * `HTMLBlockNode` and `HTMLTagNode` as escaped text rather than HTML elements,
 * while `renderMarkdown` emits them and `TextRun` text verbatim, so callers
 * targeting a third-party raw-HTML Markdown renderer must use `templateToHTML`
 * or sanitize at that HTML boundary.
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
			for (const block of buildTemplateMarkdownBlocks(part, options?.sanitize)) blocks.push(block)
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
		if (sanitized.element === 'document' || sanitized.element === 'entry') {
			for (const block of sanitized.children) blocks.push(block)
		} else if (isBlockNode(sanitized)) {
			blocks.push(sanitized)
		} else if (isInlineNode(sanitized)) {
			blocks.push({ element: 'paragraph', children: [sanitized] })
		}
	}
	return { element: 'document', children: blocks }
}
