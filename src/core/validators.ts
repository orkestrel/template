import type { Guard } from '@orkestrel/contract'
import type {
	TemplateComparison,
	TemplateDefinition,
	TemplateDocument,
	TemplateErrorCode,
	TemplateExpression,
	TemplateNamespace,
	TemplateNode,
	TemplateOperator,
	TemplatePlaceholder,
	TemplateSpan,
	TemplateTarget,
	TemplateUnaryOperator,
} from './types.js'
import {
	arrayOf,
	holds,
	isArray,
	isBoolean,
	isFiniteNumber,
	isJSONValue,
	isMap,
	isNonEmptyArray,
	isNonEmptyString,
	isNonNegativeInteger,
	isObject,
	isRecord,
	isString,
	recordOf,
	unionOf,
	whereOf,
} from '@orkestrel/contract'
import { isHTMLDocument, MAX_DEPTH } from '@orkestrel/html'
import { isMarkdownDocument } from '@orkestrel/markdown'
import { TEMPLATE_COMPARISONS, TEMPLATE_ERROR_CODES } from './constants.js'

// Total, class-free runtime guards for the template AST, expressions, spans,
// namespaces, and error codes. Every recursive guard tracks ancestors with a
// `WeakSet` and caps descent at `MAX_DEPTH` imported from `@orkestrel/html`.

/**
 * Checks whether an unknown value is a declared {@link TemplateErrorCode}.
 *
 * @param value - The value to test
 * @returns True if `value` is one of `TEMPLATE_ERROR_CODES`; false otherwise
 *
 * @example
 * ```ts
 * import { isTemplateErrorCode } from '@orkestrel/template'
 *
 * isTemplateErrorCode('FORMAT') // true
 * isTemplateErrorCode('OTHER') // false
 * ```
 */
export function isTemplateErrorCode(value: unknown): value is TemplateErrorCode {
	return holds(() => isString(value) && TEMPLATE_ERROR_CODES.some((code) => code === value))
}

/**
 * Checks whether an unknown value is a valid half-open {@link TemplateSpan}.
 *
 * @param value - The value to test
 * @returns True if `value` carries non-negative integer `start <= end`; false otherwise
 *
 * @example
 * ```ts
 * import { isTemplateSpan } from '@orkestrel/template'
 *
 * isTemplateSpan({ start: 0, end: 5 }) // true
 * isTemplateSpan({ start: 5, end: 2 }) // false
 * ```
 */
export function isTemplateSpan(value: unknown): value is TemplateSpan {
	return holds(() => {
		if (!isRecord(value)) return false
		const keys = Object.keys(value)
		if (keys.length !== 2) return false
		const start: unknown = value.start
		const end: unknown = value.end
		return isNonNegativeInteger(start) && isNonNegativeInteger(end) && start <= end
	})
}

/**
 * Checks whether a string token is one of the single-token {@link TemplateComparison} operators.
 *
 * @param value - The value to test
 * @returns True if `value` is in `TEMPLATE_COMPARISONS`; false otherwise
 *
 * @example
 * ```ts
 * import { isTemplateComparison } from '@orkestrel/template'
 *
 * isTemplateComparison('==') // true
 * isTemplateComparison('in') // false
 * ```
 */
export function isTemplateComparison(value: unknown): value is TemplateComparison {
	return holds(() => isString(value) && TEMPLATE_COMPARISONS.some((operator) => operator === value))
}

/**
 * Checks whether an unknown value is a runtime {@link TemplateNamespace} container.
 *
 * @param value - The value to test
 * @returns True if `value` is a namespace container with a `Map` of bindings; false otherwise
 *
 * @example
 * ```ts
 * import { isTemplateNamespace } from '@orkestrel/template'
 *
 * isTemplateNamespace({ namespace: true, values: new Map() }) // true
 * isTemplateNamespace(new Map()) // false
 * ```
 */
export function isTemplateNamespace(value: unknown): value is TemplateNamespace {
	return holds(() => {
		if (!isObject(value) || isArray(value) || isMap(value)) return false
		return Reflect.get(value, 'namespace') === true && isMap(Reflect.get(value, 'values'))
	})
}

/**
 * Checks whether an unknown value is a valid {@link TemplateTarget} (`local` or `attribute`).
 *
 * @param value - The value to test
 * @returns True if `value` is a well-formed assignment target; false otherwise
 *
 * @example
 * ```ts
 * import { isTemplateTarget } from '@orkestrel/template'
 *
 * isTemplateTarget({ scope: 'local', name: 'x' }) // true
 * isTemplateTarget({ scope: 'attribute', object: 'ns', name: 'count' }) // true
 * ```
 */
export function isTemplateTarget(value: unknown): value is TemplateTarget {
	return holds(() => {
		if (!isRecord(value)) return false
		const scope: unknown = value.scope
		if (scope === 'local') {
			return Object.keys(value).length === 2 && isString(value.name) && value.name.length > 0
		}
		if (scope === 'attribute') {
			return (
				Object.keys(value).length === 3 &&
				isString(value.object) &&
				value.object.length > 0 &&
				isString(value.name) &&
				value.name.length > 0
			)
		}
		return false
	})
}

/**
 * Checks whether an unknown value is a valid {@link TemplateExpression} within `MAX_DEPTH` and free of cycles.
 *
 * @param value - The value to test
 * @param depth - Current recursion depth. Default: `0`
 * @param ancestors - Ancestor set used to refuse reference cycles
 * @returns True if `value` is a well-formed expression; false otherwise
 *
 * @example
 * ```ts
 * import { isTemplateExpression } from '@orkestrel/template'
 *
 * isTemplateExpression({ term: 'literal', value: 'Hi' }) // true
 * isTemplateExpression({ term: 'unknown' }) // false
 * ```
 */
export function isTemplateExpression(
	value: unknown,
	depth = 0,
	ancestors: WeakSet<object> = new WeakSet(),
): value is TemplateExpression {
	return holds(() => {
		if (depth > MAX_DEPTH || !isRecord(value) || ancestors.has(value)) return false
		const term: unknown = value.term
		if (!isString(term)) return false
		ancestors.add(value)
		try {
			const keys = Object.keys(value)
			const next = depth + 1
			switch (term) {
				case 'literal': {
					const literal: unknown = value.value
					return (
						keys.length === 2 &&
						(literal === null || isString(literal) || isBoolean(literal) || isFiniteNumber(literal))
					)
				}
				case 'name':
					return keys.length === 2 && isString(value.name) && value.name.length > 0
				case 'member':
					return (
						keys.length === 3 &&
						isTemplateExpression(value.object, next, ancestors) &&
						isTemplateExpression(value.key, next, ancestors)
					)
				case 'slice': {
					const allowed = keys.every(
						(key) =>
							key === 'term' ||
							key === 'object' ||
							key === 'start' ||
							key === 'stop' ||
							key === 'step',
					)
					return (
						allowed &&
						isTemplateExpression(value.object, next, ancestors) &&
						(value.start === undefined || isTemplateExpression(value.start, next, ancestors)) &&
						(value.stop === undefined || isTemplateExpression(value.stop, next, ancestors)) &&
						(value.step === undefined || isTemplateExpression(value.step, next, ancestors))
					)
				}
				case 'call': {
					const rawValues: unknown = value.values
					const rawKeywords: unknown = value.keywords
					return (
						keys.length === 4 &&
						isTemplateExpression(value.callee, next, ancestors) &&
						isArray(rawValues) &&
						rawValues.every((item) => isTemplateExpression(item, next, ancestors)) &&
						isArray(rawKeywords) &&
						rawKeywords.every(
							(keyword) =>
								isRecord(keyword) &&
								Object.keys(keyword).length === 2 &&
								isString(keyword.name) &&
								keyword.name.length > 0 &&
								isTemplateExpression(keyword.value, next, ancestors),
						)
					)
				}
				case 'filter':
					return (
						keys.length === 3 &&
						isString(value.name) &&
						value.name.length > 0 &&
						isTemplateExpression(value.value, next, ancestors)
					)
				case 'test':
					return (
						keys.length === 4 &&
						isString(value.name) &&
						value.name.length > 0 &&
						isBoolean(value.negated) &&
						isTemplateExpression(value.value, next, ancestors)
					)
				case 'unary': {
					const operator: unknown = value.operator
					const admittedUnary: readonly TemplateUnaryOperator[] = ['not', '-', '+']
					return (
						keys.length === 3 &&
						isString(operator) &&
						admittedUnary.some((candidate) => candidate === operator) &&
						isTemplateExpression(value.value, next, ancestors)
					)
				}
				case 'binary': {
					const operator: unknown = value.operator
					const admittedBinary: readonly TemplateOperator[] = [
						'+',
						'-',
						'~',
						'==',
						'!=',
						'<',
						'>',
						'<=',
						'>=',
						'in',
						'not in',
						'and',
						'or',
					]
					return (
						keys.length === 4 &&
						isString(operator) &&
						admittedBinary.some((candidate) => candidate === operator) &&
						isTemplateExpression(value.left, next, ancestors) &&
						isTemplateExpression(value.right, next, ancestors)
					)
				}
				case 'conditional':
					return (
						keys.length === 4 &&
						isTemplateExpression(value.condition, next, ancestors) &&
						isTemplateExpression(value.consequent, next, ancestors) &&
						isTemplateExpression(value.alternate, next, ancestors)
					)
				default:
					return false
			}
		} finally {
			ancestors.delete(value)
		}
	})
}

/**
 * Checks whether an unknown value is a valid {@link TemplateNode} within `MAX_DEPTH` and free of cycles.
 *
 * @param value - The value to test
 * @param depth - Current recursion depth. Default: `0`
 * @param ancestors - Ancestor set used to refuse reference cycles
 * @returns True if `value` is a structurally valid template AST node; false otherwise
 *
 * @example
 * ```ts
 * import { isTemplateNode } from '@orkestrel/template'
 *
 * isTemplateNode({ syntax: 'text', value: 'Hello' }) // true
 * isTemplateNode({ syntax: 'unknown' }) // false
 * ```
 */
export function isTemplateNode(
	value: unknown,
	depth = 0,
	ancestors: WeakSet<object> = new WeakSet(),
): value is TemplateNode {
	return holds(() => {
		if (depth > MAX_DEPTH || !isRecord(value) || ancestors.has(value)) return false
		const syntax: unknown = value.syntax
		if (!isString(syntax)) return false
		ancestors.add(value)
		try {
			const keys = Object.keys(value)
			const next = depth + 1
			switch (syntax) {
				case 'document': {
					const children: unknown = value.children
					return (
						keys.length === 2 &&
						isArray(children) &&
						children.every(
							(child) => isTemplateNode(child, next, ancestors) && child.syntax !== 'document',
						)
					)
				}
				case 'text':
					return keys.length === 2 && isString(value.value)
				case 'placeholder':
					return keys.length === 3 && isString(value.name) && isString(value.raw)
				case 'output':
					return keys.length === 2 && isTemplateExpression(value.value, next, ancestors)
				case 'if': {
					const body: unknown = value.body
					const alternate: unknown = value.alternate
					const allowed = keys.every(
						(key) =>
							key === 'syntax' || key === 'condition' || key === 'body' || key === 'alternate',
					)
					return (
						allowed &&
						isTemplateExpression(value.condition, next, ancestors) &&
						isArray(body) &&
						body.every(
							(child) => isTemplateNode(child, next, ancestors) && child.syntax !== 'document',
						) &&
						(alternate === undefined ||
							(isArray(alternate) &&
								alternate.every(
									(child) => isTemplateNode(child, next, ancestors) && child.syntax !== 'document',
								)))
					)
				}
				case 'for': {
					const targets: unknown = value.targets
					const body: unknown = value.body
					return (
						keys.length === 4 &&
						isArray(targets) &&
						targets.length > 0 &&
						targets.every((target) => isString(target) && target.length > 0) &&
						isTemplateExpression(value.sequence, next, ancestors) &&
						isArray(body) &&
						body.every(
							(child) => isTemplateNode(child, next, ancestors) && child.syntax !== 'document',
						)
					)
				}
				case 'set':
					return (
						keys.length === 3 &&
						isTemplateTarget(value.target) &&
						isTemplateExpression(value.value, next, ancestors)
					)
				case 'macro': {
					const parameters: unknown = value.parameters
					const body: unknown = value.body
					return (
						keys.length === 4 &&
						isString(value.name) &&
						value.name.length > 0 &&
						isArray(parameters) &&
						parameters.every(
							(parameter) =>
								isRecord(parameter) &&
								Object.keys(parameter).every((key) => key === 'name' || key === 'fallback') &&
								isString(parameter.name) &&
								parameter.name.length > 0 &&
								(parameter.fallback === undefined ||
									isTemplateExpression(parameter.fallback, next, ancestors)),
						) &&
						isArray(body) &&
						body.every(
							(child) => isTemplateNode(child, next, ancestors) && child.syntax !== 'document',
						)
					)
				}
				case 'control':
					return keys.length === 2 && (value.action === 'break' || value.action === 'continue')
				case 'comment':
					return keys.length === 2 && isString(value.value)
				case 'html':
					return keys.length === 2 && isHTMLDocument(value.document)
				case 'markdown':
					return keys.length === 2 && isMarkdownDocument(value.document)
				default:
					return false
			}
		} finally {
			ancestors.delete(value)
		}
	})
}

/**
 * Checks whether an unknown value is a structurally valid root {@link TemplateDocument}.
 *
 * @param value - The value to test
 * @returns True if `value` is a complete, cycle-free document within `MAX_DEPTH`; false otherwise
 *
 * @example
 * ```ts
 * import { isTemplateDocument } from '@orkestrel/template'
 *
 * isTemplateDocument({ syntax: 'document', children: [] }) // true
 * isTemplateDocument({ syntax: 'text', value: 'Hi' }) // false
 * ```
 */
export function isTemplateDocument(value: unknown): value is TemplateDocument {
	return isTemplateNode(value) && value.syntax === 'document'
}

/**
 * Checks whether an unknown value is a valid {@link TemplatePlaceholder} record.
 *
 * @example
 * ```ts
 * import { isTemplatePlaceholder } from '@orkestrel/template'
 *
 * isTemplatePlaceholder({ name: 'city' }) // true
 * isTemplatePlaceholder({ name: '' }) // false
 * ```
 */
export const isTemplatePlaceholder: Guard<TemplatePlaceholder> = recordOf(
	{
		name: isNonEmptyString,
		path: unionOf(isNonEmptyString, whereOf(arrayOf(isNonEmptyString), isNonEmptyArray)),
		required: isBoolean,
		fallback: isJSONValue,
		description: isString,
	},
	['path', 'required', 'fallback', 'description'],
)

/**
 * Checks whether an unknown value is a valid {@link TemplateDefinition} record.
 *
 * @example
 * ```ts
 * import { isTemplateDefinition } from '@orkestrel/template'
 *
 * isTemplateDefinition({ id: 'greeting', name: 'greeting', content: 'Hi {{name}}', placeholders: [{ name: 'name' }] }) // true
 * isTemplateDefinition({ id: '', name: 'greeting', content: 'Hi', placeholders: [] }) // false
 * ```
 */
export const isTemplateDefinition: Guard<TemplateDefinition> = recordOf(
	{
		id: isNonEmptyString,
		name: isNonEmptyString,
		content: isString,
		placeholders: arrayOf(isTemplatePlaceholder),
		summary: isString,
		description: isString,
		category: isString,
		tags: arrayOf(isString),
	},
	['summary', 'description', 'category', 'tags'],
)
