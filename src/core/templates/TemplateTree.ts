import type {
	TemplateDocument,
	TemplateEvaluateOptions,
	TemplateFillValues,
	TemplateHandlerMap,
	TemplateNode,
	TemplateRewriteHandler,
	TemplateSpan,
	TemplateTreeInterface,
	TemplateTreeOptions,
} from '../types.js'
import { isMap, isObject, isString } from '@orkestrel/contract'
import { compileTemplateProvenance } from '../compilers.js'
import { TemplateError } from '../errors.js'
import {
	evaluateTemplate,
	foldTemplateDocument,
	mapTemplateDocument,
	renderTemplate,
	streamTemplateNodes,
	walkTemplateNodes,
} from '../helpers.js'
import { isTemplateDocument, isTemplateNode, isTemplateSpan } from '../validators.js'

/**
 * Wraps a compiled {@link TemplateDocument} AST as an immutable handle
 * exposing provenance lookup, depth-first traversal, queries, copy-on-write
 * rewrites, total folds, shallow streaming, evaluation, and canonical source
 * rendering.
 *
 * @remarks
 * Construct with `{ source }` to compile Jinja source with original UTF-16
 * provenance spans, or `{ document, spans? }` to adopt an existing validated
 * {@link TemplateDocument}. Every query and rewrite preserves immutability.
 *
 * @example
 * ```ts
 * import { TemplateTree } from '@orkestrel/template'
 *
 * const tree = new TemplateTree({ source: 'Hi {{ name }}' })
 * tree.evaluate({ name: 'Ada' }) // 'Hi Ada'
 * ```
 */
export class TemplateTree implements TemplateTreeInterface {
	readonly #document: TemplateDocument
	readonly #spans: Map<TemplateNode, TemplateSpan>

	constructor(options: TemplateTreeOptions) {
		const given: unknown = options
		if (!isObject(given)) {
			throw new TemplateError('INVALID', 'TemplateTree requires an options object.')
		}
		if ('source' in given) {
			const source: unknown = Reflect.get(given, 'source')
			if (!isString(source)) {
				throw new TemplateError('INVALID', 'TemplateTree source must be a string.')
			}
			const [document, spans] = compileTemplateProvenance(source)
			this.#document = document
			this.#spans = new Map(spans)
			return
		}
		const document: unknown = Reflect.get(given, 'document')
		if (!isTemplateDocument(document)) {
			throw new TemplateError('INVALID', 'TemplateTree document must be a valid TemplateDocument.')
		}
		const spans: unknown = Reflect.get(given, 'spans')
		if (spans !== undefined && !isMap(spans)) {
			throw new TemplateError('INVALID', 'TemplateTree spans must be a Map when provided.')
		}
		this.#document = document
		const copied = new Map<TemplateNode, TemplateSpan>()
		if (spans !== undefined) {
			for (const [node, span] of spans.entries()) {
				if (isTemplateNode(node) && isTemplateSpan(span)) {
					copied.set(node, { start: span.start, end: span.end })
				}
			}
		}
		this.#spans = copied
	}

	/** Exposes the stored {@link TemplateDocument} AST root. */
	get document(): TemplateDocument {
		return this.#document
	}

	/**
	 * Returns the half-open original-source region for a node, or `undefined`
	 * when this handle holds no provenance for that node.
	 *
	 * @param node - The node whose provenance to read
	 * @returns A fresh {@link TemplateSpan}, or `undefined`
	 */
	span(node: TemplateNode): TemplateSpan | undefined {
		const span = this.#spans.get(node)
		return span === undefined ? undefined : { start: span.start, end: span.end }
	}

	/**
	 * Walks every node in the document depth-first in pre-order, root first.
	 *
	 * @returns A lazy generator over every node in the document
	 */
	*walk(): Generator<TemplateNode> {
		yield* walkTemplateNodes(this.#document)
	}

	find<T extends TemplateNode>(guard: (node: TemplateNode) => node is T): T | undefined
	find(predicate: (node: TemplateNode) => boolean): TemplateNode | undefined
	find(predicate: (node: TemplateNode) => boolean): TemplateNode | undefined {
		for (const node of this.walk()) {
			if (predicate(node)) return node
		}
		return undefined
	}

	filter<T extends TemplateNode>(guard: (node: TemplateNode) => node is T): readonly T[]
	filter(predicate: (node: TemplateNode) => boolean): readonly TemplateNode[]
	filter(predicate: (node: TemplateNode) => boolean): readonly TemplateNode[] {
		return this.walk()
			.filter((node) => predicate(node))
			.toArray()
	}

	/**
	 * Rewrites the document bottom-up with copy-on-write provenance preservation
	 * and returns a derived {@link TemplateTreeInterface}.
	 *
	 * @param rewrite - The bottom-up node rewrite callback
	 * @returns A derived handle over the rewritten document
	 */
	map(rewrite: TemplateRewriteHandler): TemplateTreeInterface {
		const [document, derivations] = mapTemplateDocument(this.#document, rewrite)
		return this.#derive(document, derivations)
	}

	/**
	 * Reduces the document depth-first in pre-order into one accumulated value.
	 *
	 * @param callback - The reducer step combining value and node
	 * @param initial - The initial accumulated value
	 * @returns The final accumulated value
	 */
	reduce<T>(callback: (value: T, node: TemplateNode) => T, initial: T): T {
		return this.walk().reduce((value, node) => callback(value, node), initial)
	}

	/**
	 * Folds the document bottom-up through a total handler table covering every
	 * syntax variant.
	 *
	 * @param handlers - Total handler map keyed by `syntax`
	 * @returns The folded value of the document root
	 */
	fold<T>(handlers: TemplateHandlerMap<T>): T {
		return foldTemplateDocument(this.#document, handlers)
	}

	/**
	 * Returns a fresh, pull-based stream over the document's top-level children
	 * in source order.
	 *
	 * @returns A pull-based {@link ReadableStream} over top-level nodes
	 */
	stream(): ReadableStream<TemplateNode> {
		return streamTemplateNodes(this.#document)
	}

	/**
	 * Evaluates the template document against runtime values and returns rendered
	 * text.
	 *
	 * @param values - Optional runtime values record
	 * @param options - Optional evaluation, placeholder, and sanitize settings
	 * @returns The rendered text
	 */
	evaluate(values?: TemplateFillValues, options?: TemplateEvaluateOptions): string {
		return evaluateTemplate(this.#document, values, options)
	}

	/**
	 * Renders the template document back to canonical template source text.
	 *
	 * @returns The canonical template source string
	 */
	render(): string {
		return renderTemplate(this.#document)
	}

	// Builds a derived handle carrying each output node's original-source span.
	#derive(
		document: TemplateDocument,
		derivations: ReadonlyMap<TemplateNode, TemplateNode | undefined>,
	): TemplateTree {
		const spans = new Map<TemplateNode, TemplateSpan>()
		for (const node of walkTemplateNodes(document)) {
			const own = this.#spans.get(node)
			if (own !== undefined) {
				spans.set(node, own)
				continue
			}
			const source = derivations.get(node)
			if (source === undefined) continue
			const span = this.#spans.get(source)
			if (span !== undefined) spans.set(node, span)
		}
		return new TemplateTree({ document, spans })
	}
}
