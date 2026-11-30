import type { TemplateErrorCode } from './types.js'
import { holds, INTRINSICS, isFunction, isObject } from '@orkestrel/contract'
import { TEMPLATE_ERROR_CODES } from './constants.js'

// Misuse and compilation/evaluation failures in the template layer throw a
// self-branded `TemplateError` carrying a machine-readable `code`, so callers
// narrow safely through `isTemplateError` and branch on `error.code`.

/**
 * Represents an error thrown by the template layer — a machine-readable
 * {@link TemplateErrorCode} and an optional `context` record naming the
 * offending id, placeholder name, source position, or feature.
 *
 * @remarks
 * Thrown for: an unresolved required placeholder under `'error'` (`MISSING`),
 * an unknown registry id (`NOTFOUND`), invalid construction or AST input
 * (`INVALID`), a duplicate registration id without `options.replace`
 * (`CONFLICT`), malformed or unadmitted template syntax or exceeded nesting
 * depth (`FORMAT`), a runtime operation error (`EVALUATION`), and a
 * template-authored `raise_exception(message)` call (`RAISE`).
 */
export class TemplateError extends Error {
	readonly code: TemplateErrorCode
	readonly context?: Readonly<Record<string, unknown>>

	constructor(
		code: TemplateErrorCode,
		message: string,
		context?: Readonly<Record<string, unknown>>,
	) {
		super(message)
		INTRINSICS.define(this, Symbol.for('@orkestrel/template.TemplateError'), { value: this })
		this.name = 'TemplateError'
		this.code = code
		if (context !== undefined) this.context = context
	}
}

/**
 * Narrows an unknown caught value to a {@link TemplateError}.
 *
 * @remarks
 * Recognizes self-branded errors from other package copies and subclasses, and
 * refuses transparent proxies and unbranded look-alikes.
 *
 * @param value - The value to test (typically a `catch` binding)
 * @returns True if `value` is a {@link TemplateError}; false otherwise
 *
 * @example
 * ```ts
 * import { isTemplateError, TemplateError } from '@orkestrel/template'
 *
 * try {
 * 	throw new TemplateError('NOTFOUND', 'Unknown template id: missing', { id: 'missing' })
 * } catch (error) {
 * 	if (isTemplateError(error) && error.code === 'NOTFOUND') return
 * }
 * ```
 */
export function isTemplateError(value: unknown): value is TemplateError {
	return holds(() => {
		if (!(value instanceof Error) || INTRINSICS.prototype(value) === Error.prototype) return false
		if (
			INTRINSICS.describe(value, Symbol.for('@orkestrel/template.TemplateError'))?.value !== value
		)
			return false
		const code: unknown = INTRINSICS.reflect.read(value, 'code')
		const context: unknown = INTRINSICS.reflect.read(value, 'context')
		return (
			TEMPLATE_ERROR_CODES.some((admitted) => admitted === code) &&
			(context === undefined || isObject(context) || isFunction(context))
		)
	})
}
