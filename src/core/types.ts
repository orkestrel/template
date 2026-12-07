import type { FieldPath, JSONValue } from '@orkestrel/contract'
import type { EmitterErrorHandler, EmitterHooks, EmitterInterface } from '@orkestrel/emitter'
import type { HTMLDocument, HTMLNode, HTMLSanitizeOptions } from '@orkestrel/html'
import type { MarkdownDocument, MarkdownNode } from '@orkestrel/markdown'

// @orkestrel/template — named plain templates (`{{placeholder}}`) plus a full
// compiled Jinja AST, evaluator, canonical renderer, and safe HTML/Markdown
// projections. Types are the source of truth; every discriminant names its
// axis, never `kind` or `type`: `syntax` on nodes, `term` on expressions,
// `scope` on assignment targets, `code` on errors, and `missing` on fill policy.

// === Template data model — pure JSON-serializable, versionable

/**
 * Represents one placeholder a {@link TemplateDefinition}'s `content`
 * declares — its lookup name, an optional field path into the values record,
 * whether it is required, and a pure JSON-serializable literal fallback.
 *
 * @remarks
 * `name` is the `{{name}}` token as written in `content`. `path`, when
 * present, resolves the fill value through a (possibly nested)
 * {@link FieldPath} rather than a flat `name` lookup on the values record.
 * `required` defaults to `true` when omitted — an unresolved required
 * placeholder is governed by the active {@link MissingPolicy}. `fallback` is
 * a pure JSON-serializable literal substituted when the value is unresolved,
 * regardless of `required`.
 */
export interface TemplatePlaceholder {
	readonly name: string
	readonly path?: FieldPath
	readonly required?: boolean
	readonly fallback?: JSONValue
	readonly description?: string
}

/**
 * Represents a named, versionable template record — pure data, no behavior.
 *
 * @remarks
 * `content` is the raw string carrying `{{name}}` tokens (see
 * `FILL_PATTERN` in `constants.ts`); `placeholders` declares every token's
 * lookup rule. `category` and `tags` are the fields
 * `TemplateManagerInterface#find` filters on, alongside `name`. `summary` and
 * `description` are catalog metadata that `definition()` carries and no query
 * reads.
 */
export interface TemplateDefinition {
	readonly id: string
	readonly name: string
	readonly content: string
	readonly placeholders: readonly TemplatePlaceholder[]
	readonly summary?: string
	readonly description?: string
	readonly category?: string
	readonly tags?: readonly string[]
}

/**
 * Names how {@link TemplateInterface#fill} handles an unresolved required
 * placeholder.
 *
 * @remarks
 * `error` — throws a {@link TemplateError} coded `MISSING`. `empty` —
 * substitutes an empty string. `literal` — substitutes the placeholder's own
 * `{{name}}` token back into the output, unchanged.
 */
export type MissingPolicy = 'error' | 'empty' | 'literal'

/** Represents the values a {@link TemplateInterface#fill} / `#validate` call resolves placeholders against. */
export type TemplateFillValues = Readonly<Record<string, unknown>>

/** Carries the per-call options for `TemplateInterface#fill` / `TemplateManagerInterface#fill`. */
export interface TemplateFillOptions {
	readonly missing?: MissingPolicy
	readonly locale?: string
}

/**
 * Carries the full option bag `fillTemplate` takes — the per-call
 * {@link TemplateFillOptions} plus the declared placeholders tokens resolve
 * against.
 *
 * @remarks
 * `Template#fill` supplies `placeholders` from its own declaration; a direct
 * `fillTemplate` caller supplies them per call, and omitting them fills
 * against undeclared tokens alone.
 */
export interface TemplateFillContext extends TemplateFillOptions {
	readonly placeholders?: readonly TemplatePlaceholder[]
}

/**
 * Represents one `{{name}}` token's resolution — the single token rule
 * `fillTemplate` and `TemplateInterface#validate` share.
 *
 * @remarks
 * `value` is the resolved fill value, `undefined` when the path is
 * unresolved or refused by the prototype-pollution guard. `declared` is the
 * matching {@link TemplatePlaceholder}, `undefined` for an undeclared token.
 * `required` is `true` for an undeclared token and for a declared
 * placeholder whose `required` is not `false`. A declared `fallback` is left
 * on `declared` rather than applied here, because `fill` substitutes it and
 * `validate` only counts it.
 */
export interface TemplateTokenResolution {
	readonly value: unknown
	readonly declared: TemplatePlaceholder | undefined
	readonly required: boolean
}

/** Reports the outcome of `TemplateInterface#validate` — which required placeholders are unresolved, and which supplied values are unused. */
export interface TemplateValidationResult {
	readonly valid: boolean
	readonly missing: readonly string[]
	readonly extra: readonly string[]
}

/**
 * Carries the options for `createTemplate` / the `Template` constructor.
 *
 * @remarks
 * `id` defaults to a generated id when omitted. `placeholders` defaults to
 * an empty list. `missing` / `locale` seed the instance's default
 * {@link TemplateFillOptions}, overridable per-call.
 */
export interface TemplateOptions {
	readonly id?: string
	readonly name: string
	readonly content: string
	readonly placeholders?: readonly TemplatePlaceholder[]
	readonly summary?: string
	readonly description?: string
	readonly category?: string
	readonly tags?: readonly string[]
	readonly missing?: MissingPolicy
	readonly locale?: string
}

/**
 * Carries the options for `TemplateManagerInterface#register`.
 *
 * @remarks
 * `replace` overwrites an existing entry sharing the registered id instead of
 * throwing a {@link TemplateError} coded `CONFLICT`.
 */
export interface TemplateRegisterOptions {
	readonly replace?: boolean
}

/** Represents a query for `TemplateManagerInterface#find` — every supplied field must match. */
export interface TemplateQuery {
	readonly name?: string
	readonly category?: string
	readonly tag?: string
}

/**
 * Declares the template contract a consumer holds — the readonly template
 * record and the `definition`, `fill`, `validate`, `parameters`, and `tree`
 * calls over it.
 *
 * @remarks
 * `Template` implements this contract exactly, so the class exposes these
 * members and no other public behavior.
 */
export interface TemplateInterface {
	readonly id: string
	readonly name: string
	readonly content: string
	readonly placeholders: readonly TemplatePlaceholder[]
	readonly summary?: string
	readonly description?: string
	readonly category?: string
	readonly tags?: readonly string[]
	/** Returns the plain, JSON-serializable template data. */
	definition(): TemplateDefinition
	/**
	 * Substitutes every `{{name}}` token in `content` against `values`.
	 *
	 * @remarks
	 * `options.missing` governs an unresolved required placeholder, defaulting
	 * to the instance's own {@link MissingPolicy}.
	 */
	fill(values?: TemplateFillValues, options?: TemplateFillOptions): string
	/**
	 * Reports which required placeholders would stay unresolved, and which
	 * `values` keys go unused.
	 *
	 * @remarks
	 * The unresolved names arrive as `missing` and the unused keys as `extra`,
	 * and neither reading produces output.
	 */
	validate(values?: TemplateFillValues): TemplateValidationResult
	/**
	 * Projects the declared placeholders to the open tool-parameters record
	 * shape.
	 *
	 * @remarks
	 * The shape is `schemaToParameters`'s return type from
	 * `@orkestrel/contract`.
	 */
	parameters(): Readonly<Record<string, unknown>> | undefined
	/** Returns an immutable compiled tree handle over this template's plain placeholder content. */
	tree(): TemplateTreeInterface
}

// === Manager — event map, options, interface

/**
 * Declares the push observation surface of a {@link TemplateManagerInterface}
 * — an id-keyed registry, so `register` / `remove` are the events (never
 * ordered-list `append`/`prepend`).
 */
export type TemplateManagerEventMap = {
	/** Fires when a template is registered — carries the registered template. */
	readonly register: readonly [template: TemplateInterface]
	/** Fires when a template is removed — carries the removed template. */
	readonly remove: readonly [template: TemplateInterface]
	/** Fires when the registry is cleared. */
	readonly clear: readonly []
}

/**
 * Carries the options for `createTemplateManager` / the `TemplateManager`
 * constructor.
 *
 * @remarks
 * `templates` seeds the registry — either constructed {@link TemplateInterface}
 * instances or plain {@link TemplateOptions} bags. `missing` / `locale` are
 * the manager-wide default {@link TemplateFillOptions}, overridable per-call.
 * `on` — initial event listeners. `error` — the emitter's
 * listener-error handler.
 */
export interface TemplateManagerOptions {
	readonly templates?: ReadonlyArray<TemplateInterface | TemplateOptions>
	readonly missing?: MissingPolicy
	readonly locale?: string
	readonly on?: EmitterHooks<TemplateManagerEventMap>
	readonly error?: EmitterErrorHandler
}

/**
 * Declares the registry contract a consumer holds — a self-owning, id-keyed
 * record-holder with singular and plural accessors over the templates it
 * registers.
 *
 * @remarks
 * `TemplateManager` implements this contract exactly, so the class exposes
 * these members and no other public behavior. The by-id calls split on what
 * an unknown id means to each: `template` reports its absence as `undefined`,
 * while `fill`, `validate`, and `parameters` throw a {@link TemplateError}
 * coded `NOTFOUND`, because each needs a template to proceed.
 */
export interface TemplateManagerInterface {
	readonly emitter: EmitterInterface<TemplateManagerEventMap>
	readonly count: number
	/**
	 * Registers one template, or overwrites the entry sharing its id when
	 * `options.replace` is `true`, and emits `register`.
	 *
	 * @remarks
	 * The template arrives as a constructed {@link TemplateInterface} or as a
	 * plain {@link TemplateOptions} bag, which is constructed internally. A
	 * duplicate id without `options.replace` throws a {@link TemplateError}
	 * coded `CONFLICT`.
	 */
	register(
		template: TemplateInterface | TemplateOptions,
		options?: TemplateRegisterOptions,
	): TemplateInterface
	/** Returns one registered template by id, or `undefined` when the id is unregistered. */
	template(id: string): TemplateInterface | undefined
	/** Lists every registered template. */
	templates(): readonly TemplateInterface[]
	/** Filters registered templates by `name`, `category`, and `tag` — every supplied field must match. */
	find(query?: TemplateQuery): readonly TemplateInterface[]
	/** Reports whether a template with the given id is registered. */
	has(id: string): boolean
	/**
	 * Removes the listed templates by id, one template by id, or every
	 * registered template, emitting `remove` once per removed template.
	 *
	 * @remarks
	 * The batch form removes every present id and reports `true` only when
	 * every listed id was present, so one absent id turns the answer `false`
	 * while the present ids still remove. The no-argument form removes every
	 * registered template and reports nothing.
	 */
	remove(ids: readonly string[]): boolean
	remove(id: string): boolean
	remove(): void
	/** Removes every registered template, emitting `clear`. */
	clear(): void
	/**
	 * Tears the registry down: drops every registered template and destroys the
	 * owned emitter. Idempotent.
	 *
	 * @remarks
	 * Teardown emits nothing, because the emitter is being released.
	 */
	destroy(): void
	/** Fills a registered template by id. */
	fill(id: string, values?: TemplateFillValues, options?: TemplateFillOptions): string
	/** Validates values against a registered template by id. */
	validate(id: string, values?: TemplateFillValues): TemplateValidationResult
	/** Projects a registered template's parameters by id. */
	parameters(id: string): Readonly<Record<string, unknown>> | undefined
}

// === Compiled AST, provenance spans, expressions, and runtime values

/**
 * Represents a half-open region of the original template source in UTF-16 code
 * units, with `start` inclusive and `end` exclusive.
 */
export interface TemplateSpan {
	readonly start: number
	readonly end: number
}

/**
 * Carries a compiled {@link TemplateDocument} alongside its original-source
 * {@link TemplateSpan} map.
 */
export type TemplateParseResult = readonly [
	document: TemplateDocument,
	spans: ReadonlyMap<TemplateNode, TemplateSpan>,
]

/**
 * Carries a rewritten value alongside the map linking each rebuilt node back to
 * its direct source node.
 */
export type TemplateDerivation<T> = readonly [
	value: T,
	derivations: ReadonlyMap<TemplateNode, TemplateNode | undefined>,
]

/**
 * Names a compiled template assignment target, discriminated by `scope`:
 * `'local'` binds a frame variable and `'attribute'` updates a
 * {@link TemplateNamespace} property.
 */
export type TemplateTarget =
	| { readonly scope: 'local'; readonly name: string }
	| { readonly scope: 'attribute'; readonly object: string; readonly name: string }

/**
 * Describes one formal parameter of a {@link TemplateMacroNode}, carrying its
 * name and optional default expression.
 */
export interface TemplateParameter {
	readonly name: string
	readonly fallback?: TemplateExpression
}

/**
 * Describes one named keyword argument in a template call expression.
 */
export interface TemplateKeyword {
	readonly name: string
	readonly value: TemplateExpression
}

/** Names the single-token comparison operators admitted in template expressions. */
export type TemplateComparison = '==' | '!=' | '<' | '>' | '<=' | '>='

/** Names the unary operators admitted in template expressions. */
export type TemplateUnaryOperator = 'not' | '-' | '+'

/** Names the binary operators admitted in template expressions. */
export type TemplateOperator = '+' | '-' | '~' | TemplateComparison | 'in' | 'not in' | 'and' | 'or'

/**
 * Represents one compiled template expression node, discriminated by `term`.
 */
export type TemplateExpression =
	| { readonly term: 'literal'; readonly value: string | number | boolean | null }
	| { readonly term: 'name'; readonly name: string }
	| {
			readonly term: 'member'
			readonly object: TemplateExpression
			readonly key: TemplateExpression
	  }
	| {
			readonly term: 'slice'
			readonly object: TemplateExpression
			readonly start?: TemplateExpression
			readonly stop?: TemplateExpression
			readonly step?: TemplateExpression
	  }
	| {
			readonly term: 'call'
			readonly callee: TemplateExpression
			readonly values: readonly TemplateExpression[]
			readonly keywords: readonly TemplateKeyword[]
	  }
	| { readonly term: 'filter'; readonly name: string; readonly value: TemplateExpression }
	| {
			readonly term: 'test'
			readonly name: string
			readonly value: TemplateExpression
			readonly negated: boolean
	  }
	| {
			readonly term: 'unary'
			readonly operator: TemplateUnaryOperator
			readonly value: TemplateExpression
	  }
	| {
			readonly term: 'binary'
			readonly operator: TemplateOperator
			readonly left: TemplateExpression
			readonly right: TemplateExpression
	  }
	| {
			readonly term: 'conditional'
			readonly condition: TemplateExpression
			readonly consequent: TemplateExpression
			readonly alternate: TemplateExpression
	  }

/** Represents the root document node of a compiled template AST. */
export interface TemplateDocument {
	readonly syntax: 'document'
	readonly children: readonly TemplateNode[]
}

/** Represents literal character text in a compiled template AST. */
export interface TemplateTextNode {
	readonly syntax: 'text'
	readonly value: string
}

/** Represents one plain `{{name}}` placeholder token in a compiled plain template AST. */
export interface TemplatePlaceholderNode {
	readonly syntax: 'placeholder'
	readonly name: string
	readonly raw: string
}

/** Represents one Jinja `{{ expression }}` output tag in a compiled template AST. */
export interface TemplateOutputNode {
	readonly syntax: 'output'
	readonly value: TemplateExpression
}

/** Represents one Jinja `{% if %}` branch node in a compiled template AST. */
export interface TemplateIfNode {
	readonly syntax: 'if'
	readonly condition: TemplateExpression
	readonly body: readonly TemplateNode[]
	readonly alternate?: readonly TemplateNode[]
}

/** Represents one Jinja `{% for %}` loop node in a compiled template AST. */
export interface TemplateForNode {
	readonly syntax: 'for'
	readonly targets: readonly string[]
	readonly sequence: TemplateExpression
	readonly body: readonly TemplateNode[]
}

/** Represents one Jinja `{% set %}` assignment node in a compiled template AST. */
export interface TemplateSetNode {
	readonly syntax: 'set'
	readonly target: TemplateTarget
	readonly value: TemplateExpression
}

/** Represents one Jinja `{% macro %}` definition node in a compiled template AST. */
export interface TemplateMacroNode {
	readonly syntax: 'macro'
	readonly name: string
	readonly parameters: readonly TemplateParameter[]
	readonly body: readonly TemplateNode[]
}

/** Represents one Jinja `{% break %}` or `{% continue %}` loop-control node. */
export interface TemplateControlNode {
	readonly syntax: 'control'
	readonly action: 'break' | 'continue'
}

/** Represents one Jinja `{# comment #}` node preserved for canonical round-trip fidelity. */
export interface TemplateCommentNode {
	readonly syntax: 'comment'
	readonly value: string
}

/** Represents an embedded `@orkestrel/html` document leaf inside a template AST. */
export interface TemplateHTMLNode {
	readonly syntax: 'html'
	readonly document: HTMLDocument
}

/** Represents an embedded `@orkestrel/markdown` document leaf inside a template AST. */
export interface TemplateMarkdownNode {
	readonly syntax: 'markdown'
	readonly document: MarkdownDocument
}

/**
 * Represents any node in a compiled template AST, discriminated by `syntax`.
 */
export type TemplateNode =
	| TemplateDocument
	| TemplateTextNode
	| TemplatePlaceholderNode
	| TemplateOutputNode
	| TemplateIfNode
	| TemplateForNode
	| TemplateSetNode
	| TemplateMacroNode
	| TemplateControlNode
	| TemplateCommentNode
	| TemplateHTMLNode
	| TemplateMarkdownNode

/** Names the lexical token categories produced while scanning template tags. */
export type TemplateTokenForm =
	| 'text'
	| 'comment'
	| 'block'
	| 'variable'
	| 'close'
	| 'name'
	| 'string'
	| 'integer'
	| 'float'
	| 'operator'
	| 'fault'
	| 'end'

/** Describes one scanned template token with its 1-based line/column and UTF-16 source offsets. */
export interface TemplateToken {
	readonly token: TemplateTokenForm
	readonly text: string
	readonly line: number
	readonly column: number
	readonly start: number
	readonly end: number
}

/** Describes the Jinja `loop` state exposed inside each iteration of a `for` loop. */
export interface TemplateLoop {
	readonly index0: number
	readonly length: number
	readonly previtem: TemplateRuntimeValue
	readonly nextitem: TemplateRuntimeValue
}

/**
 * Represents a mutable Jinja `namespace(...)` container whose properties
 * persist across `for` loop and `macro` boundaries.
 */
export interface TemplateNamespace {
	readonly namespace: true
	readonly values: ReadonlyMap<string, TemplateRuntimeValue>
}

/** Represents a compiled Jinja macro closure bound at runtime. */
export interface TemplateMacro {
	readonly macro: true
	readonly name: string
	readonly parameters: readonly TemplateParameter[]
	readonly body: readonly TemplateNode[]
	readonly closure: TemplateScope
}

/** Represents any value handled during template expression evaluation. */
export type TemplateRuntimeValue =
	| undefined
	| null
	| boolean
	| number
	| string
	| HTMLNode
	| MarkdownNode
	| TemplateLoop
	| TemplateNamespace
	| TemplateMacro
	| readonly TemplateRuntimeValue[]
	| ReadonlyMap<string, TemplateRuntimeValue>

/** Represents one lexical scope stack of runtime variable frames, outermost first. */
export type TemplateScope = ReadonlyArray<ReadonlyMap<string, TemplateRuntimeValue>>

/** Represents one emitted part of a tree-valued template evaluation. */
export type TemplatePart = string | HTMLNode | MarkdownNode

/** Carries optional evaluation settings for `evaluateTemplate`, `evaluateTemplateParts`, and `TemplateTree#evaluate`. */
export interface TemplateEvaluateOptions extends TemplateFillContext {
	readonly sanitize?: HTMLSanitizeOptions
}

/** Carries optional evaluation and HTML sanitization settings for `templateToHTML`. */
export type TemplateHTMLOptions = TemplateEvaluateOptions

/** Represents a bottom-up fold handler for one template AST syntax variant. */
export type TemplateHandler<TNode, T> = (node: TNode, children: readonly T[]) => T

/**
 * Declares the total catamorphism handler table for `foldTemplateDocument` and
 * `TemplateTreeInterface#fold`, keyed by every `TemplateNode` `syntax` variant.
 */
export interface TemplateHandlerMap<T> {
	readonly document: TemplateHandler<TemplateDocument, T>
	readonly text: TemplateHandler<TemplateTextNode, T>
	readonly placeholder: TemplateHandler<TemplatePlaceholderNode, T>
	readonly output: TemplateHandler<TemplateOutputNode, T>
	readonly if: TemplateHandler<TemplateIfNode, T>
	readonly for: TemplateHandler<TemplateForNode, T>
	readonly set: TemplateHandler<TemplateSetNode, T>
	readonly macro: TemplateHandler<TemplateMacroNode, T>
	readonly control: TemplateHandler<TemplateControlNode, T>
	readonly comment: TemplateHandler<TemplateCommentNode, T>
	readonly html: TemplateHandler<TemplateHTMLNode, T>
	readonly markdown: TemplateHandler<TemplateMarkdownNode, T>
}

/** Represents a bottom-up copy-on-write rewrite callback for `mapTemplateDocument` and `TemplateTreeInterface#map`. */
export type TemplateRewriteHandler = (node: TemplateNode) => TemplateNode

/**
 * Carries the constructor options for `TemplateTree` and `createTemplateTree`:
 * either raw Jinja `source` text to compile or an already-built `document`
 * with optional provenance `spans`.
 */
export type TemplateTreeOptions =
	| { readonly source: string }
	| {
			readonly document: TemplateDocument
			readonly spans?: ReadonlyMap<TemplateNode, TemplateSpan>
	  }

/**
 * Declares the immutable AST handle contract over a compiled template document
 * — exposing provenance lookup, traversal, queries, copy-on-write rewrites,
 * total folds, shallow streaming, evaluation, and canonical source rendering.
 */
export interface TemplateTreeInterface {
	readonly document: TemplateDocument
	/** Returns the half-open original-source region for a node, or `undefined` when none is recorded. */
	span(node: TemplateNode): TemplateSpan | undefined
	/** Walks every node in the document depth-first in pre-order, root first. */
	walk(): Generator<TemplateNode>
	/** Finds the first node matching a type guard or predicate in walk order. */
	find<T extends TemplateNode>(guard: (node: TemplateNode) => node is T): T | undefined
	find(predicate: (node: TemplateNode) => boolean): TemplateNode | undefined
	/** Collects every node matching a type guard or predicate in walk order. */
	filter<T extends TemplateNode>(guard: (node: TemplateNode) => node is T): readonly T[]
	filter(predicate: (node: TemplateNode) => boolean): readonly TemplateNode[]
	/** Rewrites the document bottom-up with copy-on-write provenance preservation and returns a derived handle. */
	map(rewrite: TemplateRewriteHandler): TemplateTreeInterface
	/** Reduces the document depth-first in pre-order into one accumulated value. */
	reduce<T>(callback: (value: T, node: TemplateNode) => T, initial: T): T
	/** Folds the document bottom-up through a total handler table covering every syntax variant. */
	fold<T>(handlers: TemplateHandlerMap<T>): T
	/** Returns a fresh, pull-based stream over the document's top-level children in source order. */
	stream(): ReadableStream<TemplateNode>
	/** Evaluates the template document against runtime values and returns rendered text. */
	evaluate(values?: TemplateFillValues, options?: TemplateEvaluateOptions): string
	/** Renders the template document back to canonical template source text. */
	render(): string
}

// === Errors

/**
 * Names the coded misuse and failure conditions thrown as a {@link TemplateError}.
 *
 * @remarks
 * `MISSING` — a required placeholder stayed unresolved under the `error`
 * {@link MissingPolicy}. `NOTFOUND` — `TemplateManagerInterface#fill`,
 * `#validate`, or `#parameters` received an unknown id. `INVALID` — invalid
 * construction or AST data. `CONFLICT` — duplicate registration id without
 * `options.replace`. `FORMAT` — malformed template syntax, unadmitted
 * feature, or depth exceeding `MAX_DEPTH`. `EVALUATION` — runtime operation
 * failure. `RAISE` — template-authored `raise_exception(message)`.
 */
export type TemplateErrorCode =
	| 'MISSING'
	| 'NOTFOUND'
	| 'INVALID'
	| 'CONFLICT'
	| 'FORMAT'
	| 'EVALUATION'
	| 'RAISE'
