import type { TemplateDocument } from './types.js'
import { attempt, isString } from '@orkestrel/contract'
import { compileTemplate } from './compilers.js'
import { isTemplateDocument } from './validators.js'

// Total, non-throwing coercers for template sources and AST documents.

/**
 * Parses an unknown input into a {@link TemplateDocument}, returning `undefined`
 * on malformed syntax, unadmitted constructs, exceeded depth, or off-shape input
 * without throwing.
 *
 * @param source - A Jinja template string or an already-built {@link TemplateDocument}
 * @returns A validated {@link TemplateDocument}, or `undefined` when invalid
 *
 * @example
 * ```ts
 * import { parseTemplate } from '@orkestrel/template'
 *
 * parseTemplate('Hi {{ name }}')?.syntax // 'document'
 * parseTemplate('{% if unclosed %}') // undefined
 * ```
 */
export function parseTemplate(source: unknown): TemplateDocument | undefined {
	if (isTemplateDocument(source)) return source
	if (!isString(source)) return undefined
	const outcome = attempt(() => compileTemplate(source))
	return outcome.success ? outcome.value : undefined
}
