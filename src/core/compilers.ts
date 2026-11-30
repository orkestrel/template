import type {
	TemplateDocument,
	TemplateExpression,
	TemplateKeyword,
	TemplateNode,
	TemplateOperator,
	TemplateParameter,
	TemplateParseResult,
	TemplateSpan,
	TemplateToken,
} from './types.js'
import { keyOf } from '@orkestrel/contract'
import {
	FILL_PATTERN,
	TEMPLATE_FILTERS,
	TEMPLATE_FUNCTIONS,
	TEMPLATE_LITERALS,
	TEMPLATE_OPERATOR_FEATURES,
	TEMPLATE_TESTS,
} from './constants.js'
import { TemplateError } from './errors.js'
import {
	buildTemplateFormatError,
	checkTemplateClose,
	checkTemplateDepth,
	checkTemplateLoopMember,
	checkTemplateTarget,
	checkTemplateToken,
	decodeTemplateNumber,
	decodeTemplateString,
	matchesTemplateToken,
	quoteTemplateText,
	readTemplateToken,
	renderTemplateToken,
	scanTemplateTokens,
} from './helpers.js'
import { isTemplateComparison } from './validators.js'

// Throwing template compilers: full Jinja AST compilation with provenance spans
// (`compileTemplate`, `compileTemplateProvenance`) plus plain `{{name}}`
// placeholder compilation (`compilePlainTemplate`).

/**
 * Compiles a Jinja template source string into a {@link TemplateDocument} AST
 * alongside its original-source {@link TemplateSpan} map.
 *
 * @param source - The template's Jinja source string
 * @returns The compiled document and its node-to-span map
 *
 * @example
 * ```ts
 * import { compileTemplateProvenance } from '@orkestrel/template'
 *
 * const [document, spans] = compileTemplateProvenance('Hi {{ name }}')
 * spans.get(document) // { start: 0, end: 13 }
 * ```
 */
export function compileTemplateProvenance(source: string): TemplateParseResult {
	if (typeof source !== 'string') {
		throw new TemplateError('INVALID', 'A template compiles from a string of Jinja source.')
	}
	const tokens = scanTemplateTokens(source)
	const spans = new Map<TemplateNode, TemplateSpan>()
	const [children] = compileTemplateStatements(tokens, 0, 0, [], false, spans)
	const document: TemplateDocument = { syntax: 'document', children }
	spans.set(document, { start: 0, end: source.length })
	return [document, spans]
}

/**
 * Compiles a Jinja template source string into a {@link TemplateDocument} AST.
 *
 * @param source - The template's Jinja source string
 * @returns The compiled document AST
 *
 * @example
 * ```ts
 * import { compileTemplate } from '@orkestrel/template'
 *
 * compileTemplate('{{ bos_token }}').children[0] // { syntax: 'output', value: { term: 'name', name: 'bos_token' } }
 * ```
 */
export function compileTemplate(source: string): TemplateDocument {
	return compileTemplateProvenance(source)[0]
}

/**
 * Compiles a plain `{{name}}` placeholder template into a {@link TemplateDocument}
 * AST of `text` and `placeholder` nodes alongside original-source UTF-16 spans.
 *
 * @param source - The plain placeholder template content
 * @returns The compiled document and its node-to-span map
 *
 * @example
 * ```ts
 * import { compilePlainTemplate } from '@orkestrel/template'
 *
 * const [document] = compilePlainTemplate('Hi {{name}}')
 * document.children[1] // { syntax: 'placeholder', name: 'name', raw: '{{name}}' }
 * ```
 */
export function compilePlainTemplate(source: string): TemplateParseResult {
	if (typeof source !== 'string') {
		throw new TemplateError('INVALID', 'A plain template compiles from a string.')
	}
	const children: TemplateNode[] = []
	const spans = new Map<TemplateNode, TemplateSpan>()
	const pattern = new RegExp(FILL_PATTERN.source, FILL_PATTERN.flags)
	const matches = Array.from(source.matchAll(pattern))
	let cursor = 0
	let pendingText = ''
	let pendingStart = 0
	for (let index = 0; index < matches.length; index += 1) {
		const match = matches[index]
		if (match === undefined) break
		const matchStart = match.index
		const matchText = match[0]
		const matchEnd = matchStart + matchText.length
		const rawToken = match[1]
		if (matchStart > cursor) {
			if (pendingText === '') pendingStart = cursor
			pendingText += source.slice(cursor, matchStart)
		}
		if (rawToken === undefined) {
			if (pendingText === '') pendingStart = matchStart
			pendingText += '{{'
			cursor = matchEnd
			continue
		}
		if (pendingText.length > 0) {
			const textNode: TemplateNode = { syntax: 'text', value: pendingText }
			children.push(textNode)
			spans.set(textNode, { start: pendingStart, end: matchStart })
			pendingText = ''
		}
		const placeholderNode: TemplateNode = {
			syntax: 'placeholder',
			name: rawToken.trim(),
			raw: matchText,
		}
		children.push(placeholderNode)
		spans.set(placeholderNode, { start: matchStart, end: matchEnd })
		cursor = matchEnd
	}
	const finalText = cursor < source.length ? pendingText + source.slice(cursor) : pendingText
	const finalStart = pendingText === '' ? cursor : pendingStart
	if (finalText.length > 0) {
		const textNode: TemplateNode = { syntax: 'text', value: finalText }
		children.push(textNode)
		spans.set(textNode, { start: finalStart, end: source.length })
	}
	const document: TemplateDocument = { syntax: 'document', children }
	spans.set(document, { start: 0, end: source.length })
	return [document, spans]
}

/**
 * Compiles a run of Jinja template statements up to end-of-source or one of the
 * closing block tag names in `ends`.
 *
 * @param tokens - The scanned token stream
 * @param start - The starting token index
 * @param depth - Current statement nesting depth
 * @param ends - Block tag names that terminate this statement run
 * @param loop - If `true`, admits `break` and `continue`; if `false`, refuses them
 * @param spans - Optional operation-owned span recorder
 * @returns The compiled statements, stopping token index, and maximum subtree height
 *
 * @example
 * ```ts
 * import { compileTemplateStatements, scanTemplateTokens } from '@orkestrel/template'
 *
 * compileTemplateStatements(scanTemplateTokens('Hi{% endif %}'), 0, 0, ['endif'], false)[1] // 1
 * ```
 */
export function compileTemplateStatements(
	tokens: readonly TemplateToken[],
	start: number,
	depth: number,
	ends: readonly string[],
	loop: boolean,
	spans?: Map<TemplateNode, TemplateSpan>,
): readonly [statements: readonly TemplateNode[], end: number, height: number] {
	checkTemplateDepth(depth, readTemplateToken(tokens, start))
	const statements: TemplateNode[] = []
	const heights: number[] = []
	let index = start
	for (let step = 0; step < tokens.length; step += 1) {
		const token = readTemplateToken(tokens, index)
		if (token.token === 'end') {
			if (ends.length === 0) break
			throw buildTemplateFormatError(
				token,
				`ends before a ${ends.map((name) => `{% ${name} %}`).join(' or ')} tag closes the block`,
			)
		}
		if (token.token === 'text') {
			const node: TemplateNode = { syntax: 'text', value: token.text }
			statements.push(node)
			spans?.set(node, { start: token.start, end: token.end })
			heights.push(0)
			index += 1
			continue
		}
		if (token.token === 'comment') {
			const node: TemplateNode = { syntax: 'comment', value: token.text }
			statements.push(node)
			spans?.set(node, { start: token.start, end: token.end })
			heights.push(0)
			index += 1
			continue
		}
		if (token.token === 'variable') {
			const [value, next, height] = compileTemplateExpression(tokens, index + 1, depth + 1, true)
			checkTemplateDepth(height + 1, token)
			const after = checkTemplateClose(tokens, next, false)
			const closeToken = readTemplateToken(tokens, after - 1)
			const node: TemplateNode = { syntax: 'output', value }
			statements.push(node)
			spans?.set(node, { start: token.start, end: closeToken.end })
			heights.push(height + 1)
			index = after
			continue
		}
		if (token.token !== 'block') {
			throw buildTemplateFormatError(token, `holds ${renderTemplateToken(token)} outside a tag`)
		}
		const name = readTemplateToken(tokens, index + 1)
		if (name.token === 'name' && ends.includes(name.text)) break
		const [statement, next, height] = compileTemplateBlock(tokens, index + 1, depth, loop, spans)
		const closeToken = readTemplateToken(tokens, next - 1)
		spans?.set(statement, { start: token.start, end: closeToken.end })
		statements.push(statement)
		heights.push(height)
		index = next
	}
	return [statements, index, heights.reduce((top, height) => Math.max(top, height), 0)]
}

/**
 * Compiles one Jinja block tag (`if`, `for`, `set`, `macro`, `break`, or `continue`).
 *
 * @param tokens - The scanned token stream
 * @param index - The index of the tag name token
 * @param depth - Current statement nesting depth
 * @param loop - If `true`, admits `break` and `continue`; if `false`, refuses them
 * @param spans - Optional operation-owned span recorder
 * @returns The compiled node, token index after closing delimiter, and subtree height
 *
 * @example
 * ```ts
 * import { compileTemplateBlock, scanTemplateTokens } from '@orkestrel/template'
 *
 * compileTemplateBlock(scanTemplateTokens('{% set turn = 1 %}'), 1, 0, false)[0].syntax // 'set'
 * ```
 */
export function compileTemplateBlock(
	tokens: readonly TemplateToken[],
	index: number,
	depth: number,
	loop: boolean,
	spans?: Map<TemplateNode, TemplateSpan>,
): readonly [statement: TemplateNode, end: number, height: number] {
	const name = readTemplateToken(tokens, index)
	checkTemplateDepth(depth, name)
	if (name.token !== 'name') {
		throw buildTemplateFormatError(
			name,
			`expects a tag name and finds ${renderTemplateToken(name)}`,
		)
	}
	switch (name.text) {
		case 'if':
			return compileTemplateIf(tokens, index + 1, depth, loop, spans)
		case 'for':
			return compileTemplateFor(tokens, index + 1, depth, spans)
		case 'macro':
			return compileTemplateMacro(tokens, index + 1, depth, spans)
		case 'set': {
			const target = readTemplateToken(tokens, index + 1)
			checkTemplateTarget(target)
			const after = readTemplateToken(tokens, index + 2)
			if (matchesTemplateToken(after, 'operator', '.')) {
				const property = readTemplateToken(tokens, index + 3)
				checkTemplateTarget(property)
				checkTemplateToken(tokens, index + 4, 'operator', '=')
				const [value, next, height] = compileTemplateExpression(tokens, index + 5, depth + 1, true)
				checkTemplateDepth(height + 1, name)
				return [
					{
						syntax: 'set',
						target: { scope: 'attribute', object: target.text, name: property.text },
						value,
					},
					checkTemplateClose(tokens, next, false),
					height + 1,
				]
			}
			const feature = matchesTemplateToken(after, 'operator', ',')
				? 'tuple target'
				: matchesTemplateToken(after, 'operator', '=')
					? target.text === 'loop'
						? 'loop assignment'
						: undefined
					: 'set block'
			if (feature !== undefined) {
				throw buildTemplateFormatError(
					name,
					`writes a ${quoteTemplateText(feature)} form of {% set %}, which the subset does not admit`,
					{ feature },
				)
			}
			const [value, next, height] = compileTemplateExpression(tokens, index + 3, depth + 1, true)
			checkTemplateDepth(height + 1, name)
			return [
				{ syntax: 'set', target: { scope: 'local', name: target.text }, value },
				checkTemplateClose(tokens, next, false),
				height + 1,
			]
		}
		case 'break':
		case 'continue': {
			if (!loop)
				throw buildTemplateFormatError(name, `writes {% ${name.text} %} outside a for loop`)
			return [
				{ syntax: 'control', action: name.text },
				checkTemplateClose(tokens, index + 1, false),
				0,
			]
		}
		case 'elif':
		case 'else':
		case 'endif':
		case 'endfor':
		case 'endmacro':
			throw buildTemplateFormatError(name, `writes {% ${name.text} %}, which closes no open block`)
		default:
			throw buildTemplateFormatError(
				name,
				`uses the tag ${quoteTemplateText(name.text)}, which the subset does not admit`,
				{ feature: name.text },
			)
	}
}

/**
 * Compiles a Jinja `if` / `elif` / `else` / `endif` conditional block.
 *
 * @param tokens - The scanned token stream
 * @param index - The token index after `if` or `elif`
 * @param depth - Current statement nesting depth
 * @param loop - If `true`, inside a `for` loop; if `false`, outside
 * @param spans - Optional operation-owned span recorder
 * @returns The compiled `if` node, token index after `{% endif %}`, and subtree height
 *
 * @example
 * ```ts
 * import { compileTemplateIf, scanTemplateTokens } from '@orkestrel/template'
 *
 * compileTemplateIf(scanTemplateTokens('{% if x %}A{% endif %}'), 2, 0, false)[0].syntax // 'if'
 * ```
 */
export function compileTemplateIf(
	tokens: readonly TemplateToken[],
	index: number,
	depth: number,
	loop: boolean,
	spans?: Map<TemplateNode, TemplateSpan>,
): readonly [statement: TemplateNode, end: number, height: number] {
	const start = readTemplateToken(tokens, index)
	checkTemplateDepth(depth, start)
	const [condition, next, conditionHeight] = compileTemplateExpression(
		tokens,
		index,
		depth + 1,
		false,
	)
	const [body, end, bodyHeight] = compileTemplateStatements(
		tokens,
		checkTemplateClose(tokens, next, true),
		depth + 1,
		['elif', 'else', 'endif'],
		loop,
		spans,
	)
	const branchOpen = readTemplateToken(tokens, end)
	const branch = readTemplateToken(tokens, end + 1)
	if (branch.text === 'elif') {
		const [alternate, after, alternateHeight] = compileTemplateIf(
			tokens,
			end + 2,
			depth + 1,
			loop,
			spans,
		)
		const closeToken = readTemplateToken(tokens, after - 1)
		spans?.set(alternate, { start: branchOpen.start, end: closeToken.end })
		const height = 1 + Math.max(conditionHeight, bodyHeight, alternateHeight)
		checkTemplateDepth(height, start)
		return [{ syntax: 'if', condition, body, alternate: [alternate] }, after, height]
	}
	if (branch.text === 'else') {
		const [alternate, close, alternateHeight] = compileTemplateStatements(
			tokens,
			checkTemplateClose(tokens, end + 2, true),
			depth + 1,
			['endif'],
			loop,
			spans,
		)
		const height = 1 + Math.max(conditionHeight, bodyHeight, alternateHeight)
		checkTemplateDepth(height, start)
		return [
			{ syntax: 'if', condition, body, alternate },
			checkTemplateClose(tokens, close + 2, false),
			height,
		]
	}
	const height = 1 + Math.max(conditionHeight, bodyHeight)
	checkTemplateDepth(height, start)
	return [{ syntax: 'if', condition, body }, checkTemplateClose(tokens, end + 2, false), height]
}

/**
 * Compiles a Jinja `for` loop supporting single targets and multi-target tuple
 * unpacking through `{% endfor %}`.
 *
 * @param tokens - The scanned token stream
 * @param index - The token index after `for`
 * @param depth - Current statement nesting depth
 * @param spans - Optional operation-owned span recorder
 * @returns The compiled `for` node, token index after `{% endfor %}`, and subtree height
 *
 * @example
 * ```ts
 * import { compileTemplateFor, scanTemplateTokens } from '@orkestrel/template'
 *
 * compileTemplateFor(scanTemplateTokens('{% for k, v in d|items %}{% endfor %}'), 2, 0)[0]
 * ```
 */
export function compileTemplateFor(
	tokens: readonly TemplateToken[],
	index: number,
	depth: number,
	spans?: Map<TemplateNode, TemplateSpan>,
): readonly [statement: TemplateNode, end: number, height: number] {
	const firstTarget = readTemplateToken(tokens, index)
	checkTemplateDepth(depth, firstTarget)
	const targets: string[] = []
	let position = index
	for (let step = 0; step < tokens.length; step += 1) {
		const target = readTemplateToken(tokens, position)
		checkTemplateTarget(target)
		if (target.text === 'loop') {
			throw buildTemplateFormatError(
				target,
				'names "loop" as a for loop\'s target, which Jinja refuses',
			)
		}
		if (targets.includes(target.text)) {
			throw buildTemplateFormatError(
				target,
				`duplicates the for loop target ${quoteTemplateText(target.text)}`,
			)
		}
		targets.push(target.text)
		position += 1
		if (!matchesTemplateToken(readTemplateToken(tokens, position), 'operator', ',')) break
		position += 1
	}
	checkTemplateToken(tokens, position, 'name', 'in')
	const [sequence, next, sequenceHeight] = compileTemplateExpression(
		tokens,
		position + 1,
		depth + 1,
		false,
	)
	const following = readTemplateToken(tokens, next)
	const feature = matchesTemplateToken(following, 'name', 'if')
		? 'loop filter'
		: matchesTemplateToken(following, 'name', 'recursive')
			? 'recursive loop'
			: undefined
	if (feature !== undefined) {
		throw buildTemplateFormatError(
			following,
			`writes a ${feature}, which the subset does not admit`,
			{
				feature,
			},
		)
	}
	const [body, end, bodyHeight] = compileTemplateStatements(
		tokens,
		checkTemplateClose(tokens, next, true),
		depth + 1,
		['endfor', 'else'],
		true,
		spans,
	)
	const branch = readTemplateToken(tokens, end + 1)
	if (branch.text === 'else') {
		throw buildTemplateFormatError(
			branch,
			'writes {% else %} on a for loop, which the subset does not admit',
			{ feature: 'for else' },
		)
	}
	const height = 1 + Math.max(sequenceHeight, bodyHeight)
	checkTemplateDepth(height, firstTarget)
	return [
		{ syntax: 'for', targets, sequence, body },
		checkTemplateClose(tokens, end + 2, false),
		height,
	]
}

/**
 * Compiles a Jinja `{% macro name(a, b=default) %} ... {% endmacro %}` block.
 *
 * @param tokens - The scanned token stream
 * @param index - The token index after `macro`
 * @param depth - Current statement nesting depth
 * @param spans - Optional operation-owned span recorder
 * @returns The compiled `macro` node, token index after `{% endmacro %}`, and subtree height
 *
 * @example
 * ```ts
 * import { compileTemplateMacro, scanTemplateTokens } from '@orkestrel/template'
 *
 * compileTemplateMacro(scanTemplateTokens('{% macro greet(name="Ada") %}{{ name }}{% endmacro %}'), 2, 0)[0].syntax // 'macro'
 * ```
 */
export function compileTemplateMacro(
	tokens: readonly TemplateToken[],
	index: number,
	depth: number,
	spans?: Map<TemplateNode, TemplateSpan>,
): readonly [statement: TemplateNode, end: number, height: number] {
	const macroName = readTemplateToken(tokens, index)
	checkTemplateDepth(depth, macroName)
	checkTemplateTarget(macroName)
	if (macroName.text === 'loop') {
		throw buildTemplateFormatError(macroName, 'names "loop" as a macro, which Jinja refuses')
	}
	checkTemplateToken(tokens, index + 1, 'operator', '(')
	const parameters: TemplateParameter[] = []
	const heights: number[] = []
	let position = index + 2
	let seenDefault = false
	for (let step = 0; step < tokens.length; step += 1) {
		if (matchesTemplateToken(readTemplateToken(tokens, position), 'operator', ')')) break
		const later = parameters.length > 0
		if (later) {
			checkTemplateToken(tokens, position, 'operator', ',')
			position += 1
		}
		const head = readTemplateToken(tokens, position)
		if (later && matchesTemplateToken(head, 'operator', ')')) break
		if (
			matchesTemplateToken(head, 'operator', '*') ||
			matchesTemplateToken(head, 'operator', '**')
		) {
			throw buildTemplateFormatError(
				head,
				'writes parameter unpacking in a macro, which the subset does not admit',
				{ feature: 'argument unpacking' },
			)
		}
		checkTemplateTarget(head)
		if (parameters.some((parameter) => parameter.name === head.text)) {
			throw buildTemplateFormatError(
				head,
				`duplicates the macro parameter ${quoteTemplateText(head.text)}`,
			)
		}
		if (matchesTemplateToken(readTemplateToken(tokens, position + 1), 'operator', '=')) {
			seenDefault = true
			const [fallback, next, fallbackHeight] = compileTemplateExpression(
				tokens,
				position + 2,
				depth + 1,
				true,
			)
			parameters.push({ name: head.text, fallback })
			heights.push(fallbackHeight)
			position = next
		} else {
			if (seenDefault) {
				throw buildTemplateFormatError(
					head,
					`places non-default parameter ${quoteTemplateText(head.text)} after a default parameter`,
				)
			}
			parameters.push({ name: head.text })
			position += 1
		}
	}
	checkTemplateToken(tokens, position, 'operator', ')')
	const [body, end, bodyHeight] = compileTemplateStatements(
		tokens,
		checkTemplateClose(tokens, position + 1, true),
		depth + 1,
		['endmacro'],
		false,
		spans,
	)
	const height =
		1 +
		Math.max(
			bodyHeight,
			heights.reduce((top, value) => Math.max(top, value), 0),
		)
	checkTemplateDepth(height, macroName)
	return [
		{ syntax: 'macro', name: macroName.text, parameters, body },
		checkTemplateClose(tokens, end + 2, false),
		height,
	]
}

/**
 * Compiles one Jinja expression (`or` / `and` / `not` / comparisons / tests /
 * arithmetic / postfix / filters), plus inline `if ... else ...` when admitted.
 *
 * @param tokens - The scanned token stream
 * @param index - Starting token index
 * @param depth - Current expression depth
 * @param conditional - If `true`, admits inline `x if c else y`; if `false`, stops before `if`
 * @returns The compiled expression, next token index, and expression height
 *
 * @example
 * ```ts
 * import { compileTemplateExpression, scanTemplateTokens } from '@orkestrel/template'
 *
 * compileTemplateExpression(scanTemplateTokens("{{ 'a' if x else 'b' }}"), 1, 1, true)[0].term // 'conditional'
 * ```
 */
export function compileTemplateExpression(
	tokens: readonly TemplateToken[],
	index: number,
	depth: number,
	conditional: boolean,
): readonly [expression: TemplateExpression, end: number, height: number] {
	const start = readTemplateToken(tokens, index)
	checkTemplateDepth(depth, start)
	const [value, next, height] = compileTemplateChain(
		tokens,
		index,
		depth,
		['or'],
		(inner, at, level) => compileTemplateChain(inner, at, level, ['and'], compileTemplateNegation),
	)
	const branch = readTemplateToken(tokens, next)
	if (!conditional || !matchesTemplateToken(branch, 'name', 'if')) return [value, next, height]
	const [condition, after, conditionHeight] = compileTemplateChain(
		tokens,
		next + 1,
		depth + 1,
		['or'],
		(inner, at, level) => compileTemplateChain(inner, at, level, ['and'], compileTemplateNegation),
	)
	if (!matchesTemplateToken(readTemplateToken(tokens, after), 'name', 'else')) {
		throw buildTemplateFormatError(
			branch,
			'writes an inline if without else, which the subset does not admit',
			{ feature: 'conditional without else' },
		)
	}
	const [alternate, end, alternateHeight] = compileTemplateExpression(
		tokens,
		after + 1,
		depth + 1,
		true,
	)
	const total = 1 + Math.max(height, conditionHeight, alternateHeight)
	checkTemplateDepth(total, start)
	return [{ term: 'conditional', condition, consequent: value, alternate }, end, total]
}

/**
 * Compiles a left-associative binary operator chain at one precedence level.
 *
 * @param tokens - The scanned token stream
 * @param index - Starting token index
 * @param depth - Current expression depth
 * @param operators - Operators admitted at this precedence level
 * @param operand - Compiler for the next tighter precedence level
 * @returns The compiled expression, next token index, and expression height
 *
 * @example
 * ```ts
 * import { compileTemplateChain, compileTemplateUnary, scanTemplateTokens } from '@orkestrel/template'
 *
 * compileTemplateChain(scanTemplateTokens("{{ 'a' ~ 'b' }}"), 1, 1, ['~'], compileTemplateUnary)[0].term // 'binary'
 * ```
 */
export function compileTemplateChain(
	tokens: readonly TemplateToken[],
	index: number,
	depth: number,
	operators: readonly TemplateOperator[],
	operand: (
		tokens: readonly TemplateToken[],
		index: number,
		depth: number,
	) => readonly [expression: TemplateExpression, end: number, height: number],
): readonly [expression: TemplateExpression, end: number, height: number] {
	const start = readTemplateToken(tokens, index)
	checkTemplateDepth(depth, start)
	const [first, after, firstHeight] = operand(tokens, index, depth)
	let expression = first
	let height = firstHeight
	let position = after
	for (let step = 0; step < tokens.length; step += 1) {
		const token = readTemplateToken(tokens, position)
		const operator = operators.find(
			(candidate) =>
				(token.token === 'name' || token.token === 'operator') && token.text === candidate,
		)
		if (operator === undefined) break
		const [right, next, rightHeight] = operand(tokens, position + 1, depth + 1)
		expression = { term: 'binary', operator, left: expression, right }
		height = 1 + Math.max(height, rightHeight)
		checkTemplateDepth(height, start)
		position = next
	}
	return [expression, position, height]
}

/**
 * Compiles logical `not` negation over comparisons.
 *
 * @param tokens - The scanned token stream
 * @param index - Starting token index
 * @param depth - Current expression depth
 * @returns The compiled expression, next token index, and expression height
 *
 * @example
 * ```ts
 * import { compileTemplateNegation, scanTemplateTokens } from '@orkestrel/template'
 *
 * compileTemplateNegation(scanTemplateTokens('{{ not x }}'), 1, 1)[0].term // 'unary'
 * ```
 */
export function compileTemplateNegation(
	tokens: readonly TemplateToken[],
	index: number,
	depth: number,
): readonly [expression: TemplateExpression, end: number, height: number] {
	const token = readTemplateToken(tokens, index)
	checkTemplateDepth(depth, token)
	if (!matchesTemplateToken(token, 'name', 'not')) {
		return compileTemplateComparison(tokens, index, depth)
	}
	const [value, next, height] = compileTemplateNegation(tokens, index + 1, depth + 1)
	checkTemplateDepth(height + 1, token)
	return [{ term: 'unary', operator: 'not', value }, next, height + 1]
}

/**
 * Compiles chained Python-style comparisons (`==`, `!=`, `<`, `>`, `<=`, `>=`,
 * `in`, `not in`) over test expressions.
 *
 * @param tokens - The scanned token stream
 * @param index - Starting token index
 * @param depth - Current expression depth
 * @returns The compiled expression, next token index, and expression height
 *
 * @example
 * ```ts
 * import { compileTemplateComparison, scanTemplateTokens } from '@orkestrel/template'
 *
 * compileTemplateComparison(scanTemplateTokens("{{ role not in 'system' }}"), 1, 1)[0].term // 'binary'
 * ```
 */
export function compileTemplateComparison(
	tokens: readonly TemplateToken[],
	index: number,
	depth: number,
): readonly [expression: TemplateExpression, end: number, height: number] {
	const start = readTemplateToken(tokens, index)
	checkTemplateDepth(depth, start)
	const [first, after, firstHeight] = compileTemplateTest(tokens, index, depth)
	const links: Array<
		readonly [operator: TemplateOperator, operand: TemplateExpression, height: number]
	> = []
	let position = after
	for (let step = 0; step < tokens.length; step += 1) {
		const token = readTemplateToken(tokens, position)
		const negated =
			matchesTemplateToken(token, 'name', 'not') &&
			matchesTemplateToken(readTemplateToken(tokens, position + 1), 'name', 'in')
		const operator: TemplateOperator | undefined =
			token.token === 'operator' && isTemplateComparison(token.text)
				? token.text
				: matchesTemplateToken(token, 'name', 'in')
					? 'in'
					: negated
						? 'not in'
						: undefined
		if (operator === undefined) break
		const [operand, next, height] = compileTemplateTest(
			tokens,
			position + (negated ? 2 : 1),
			depth + 1,
		)
		links.push([operator, operand, height])
		position = next
	}
	const pairs = links.map(
		([operator, operand, height], link): readonly [TemplateExpression, number] => {
			const left = links[link - 1]
			return [
				{ term: 'binary', operator, left: left?.[1] ?? first, right: operand },
				1 + Math.max(left?.[2] ?? firstHeight, height),
			]
		},
	)
	const [joined, joinedHeight] = pairs
		.slice(1)
		.reduce(
			(left, right): readonly [TemplateExpression, number] => [
				{ term: 'binary', operator: 'and', left: left[0], right: right[0] },
				1 + Math.max(left[1], right[1]),
			],
			pairs[0] ?? [first, firstHeight],
		)
	checkTemplateDepth(joinedHeight, start)
	return [joined, position, joinedHeight]
}

/**
 * Compiles an additive expression optionally followed by a Jinja `is` or
 * `is not` test (`defined`, `undefined`, `none`, `string`, `mapping`,
 * `iterable`, `sequence`, `true`, `false`).
 *
 * @param tokens - The scanned token stream
 * @param index - Starting token index
 * @param depth - Current expression depth
 * @returns The compiled expression, next token index, and expression height
 *
 * @example
 * ```ts
 * import { compileTemplateTest, scanTemplateTokens } from '@orkestrel/template'
 *
 * compileTemplateTest(scanTemplateTokens('{{ x is not mapping }}'), 1, 1)[0].term // 'test'
 * ```
 */
export function compileTemplateTest(
	tokens: readonly TemplateToken[],
	index: number,
	depth: number,
): readonly [expression: TemplateExpression, end: number, height: number] {
	const start = readTemplateToken(tokens, index)
	checkTemplateDepth(depth, start)
	const [value, next, valueHeight] = compileTemplateSum(tokens, index, depth)
	const marker = readTemplateToken(tokens, next)
	if (!matchesTemplateToken(marker, 'name', 'is')) return [value, next, valueHeight]
	const negated = matchesTemplateToken(readTemplateToken(tokens, next + 1), 'name', 'not')
	const at = next + (negated ? 2 : 1)
	const name = readTemplateToken(tokens, at)
	if (name.token !== 'name') {
		throw buildTemplateFormatError(
			name,
			`expects a test name and finds ${renderTemplateToken(name)}`,
		)
	}
	const dotted = matchesTemplateToken(readTemplateToken(tokens, at + 1), 'operator', '.')
	if (dotted || !TEMPLATE_TESTS.some((admitted) => admitted === name.text)) {
		const spelled = dotted ? `${name.text}.${readTemplateToken(tokens, at + 2).text}` : name.text
		throw buildTemplateFormatError(
			name,
			`uses the test ${quoteTemplateText(spelled)}, which the subset does not admit`,
			{ feature: spelled },
		)
	}
	const following = readTemplateToken(tokens, at + 1)
	const empty =
		matchesTemplateToken(following, 'operator', '(') &&
		matchesTemplateToken(readTemplateToken(tokens, at + 2), 'operator', ')')
	const argued =
		!empty &&
		(matchesTemplateToken(following, 'operator', '(') ||
			matchesTemplateToken(following, 'operator', '[') ||
			matchesTemplateToken(following, 'operator', '{') ||
			['string', 'integer', 'float'].includes(following.token) ||
			(following.token === 'name' && !['else', 'or', 'and', 'in', 'not'].includes(following.text)))
	if (matchesTemplateToken(following, 'name', 'is')) {
		throw buildTemplateFormatError(following, 'chains two tests with "is", which Jinja refuses')
	}
	if (argued) {
		throw buildTemplateFormatError(
			following,
			'passes test arguments, which the subset does not admit',
			{ feature: 'test arguments' },
		)
	}
	const cursor = at + (empty ? 3 : 1)
	if (matchesTemplateToken(readTemplateToken(tokens, cursor), 'name', 'is')) {
		throw buildTemplateFormatError(
			readTemplateToken(tokens, cursor),
			'chains two tests with "is", which Jinja refuses',
		)
	}
	const height = valueHeight + 1
	checkTemplateDepth(height, start)
	return [{ term: 'test', name: name.text, value, negated }, cursor, height]
}

/**
 * Compiles a left-associative `+` / `-` chain over `~` concatenations.
 *
 * @param tokens - The scanned token stream
 * @param index - Starting token index
 * @param depth - Current expression depth
 * @returns The compiled expression, next token index, and expression height
 *
 * @example
 * ```ts
 * import { compileTemplateSum, scanTemplateTokens } from '@orkestrel/template'
 *
 * compileTemplateSum(scanTemplateTokens('{{ n - 1 }}'), 1, 1)[0].term // 'binary'
 * ```
 */
export function compileTemplateSum(
	tokens: readonly TemplateToken[],
	index: number,
	depth: number,
): readonly [expression: TemplateExpression, end: number, height: number] {
	return compileTemplateChain(tokens, index, depth, ['+', '-'], (inner, at, level) =>
		compileTemplateChain(inner, at, level, ['~'], compileTemplateUnary),
	)
}

/**
 * Compiles unary `-`/`+`, primaries, member reads, sequence slices, function
 * and string method calls, and `|` filter chains.
 *
 * @param tokens - The scanned token stream
 * @param index - Starting token index
 * @param depth - Current expression depth
 * @returns The compiled expression, next token index, and expression height
 *
 * @example
 * ```ts
 * import { compileTemplateUnary, scanTemplateTokens } from '@orkestrel/template'
 *
 * compileTemplateUnary(scanTemplateTokens('{{ messages[::-1] }}'), 1, 1)[0].term // 'slice'
 * ```
 */
export function compileTemplateUnary(
	tokens: readonly TemplateToken[],
	index: number,
	depth: number,
): readonly [expression: TemplateExpression, end: number, height: number] {
	const start = readTemplateToken(tokens, index)
	checkTemplateDepth(depth, start)
	if (
		matchesTemplateToken(start, 'operator', '-') ||
		matchesTemplateToken(start, 'operator', '+')
	) {
		const operator: '-' | '+' = start.text === '-' ? '-' : '+'
		const [value, next, height] = compileTemplateUnary(tokens, index + 1, depth + 1)
		checkTemplateDepth(height + 1, start)
		return [{ term: 'unary', operator, value }, next, height + 1]
	}
	const [primary, after, primaryHeight] = compileTemplatePrimary(tokens, index, depth)
	let expression = primary
	let height = primaryHeight
	let position = after
	for (let step = 0; step < tokens.length; step += 1) {
		const token = readTemplateToken(tokens, position)
		if (matchesTemplateToken(token, 'operator', '.')) {
			const name = readTemplateToken(tokens, position + 1)
			if (name.token !== 'name' && name.token !== 'integer') {
				throw buildTemplateFormatError(
					name,
					`expects a name or an integer after "." and finds ${renderTemplateToken(name)}`,
				)
			}
			const key: TemplateExpression = {
				term: 'literal',
				value: name.token === 'name' ? name.text : decodeTemplateNumber(name),
			}
			checkTemplateLoopMember(expression, key, name)
			expression = { term: 'member', object: expression, key }
			height = 1 + Math.max(height, 0)
			position += 2
		} else if (matchesTemplateToken(token, 'operator', '[')) {
			const [subscripted, next, subscriptHeight] = compileTemplateSubscript(
				tokens,
				position,
				depth + 1,
				expression,
			)
			expression = subscripted
			height = 1 + Math.max(height, subscriptHeight)
			position = next
		} else if (matchesTemplateToken(token, 'operator', '(')) {
			if (expression.term !== 'name' && expression.term !== 'member') {
				throw buildTemplateFormatError(token, 'writes a call, which the subset does not admit', {
					feature: 'call',
				})
			}
			const [values, keywords, next, valuesHeight] = compileTemplateArguments(
				tokens,
				position,
				depth + 1,
			)
			expression = { term: 'call', callee: expression, values, keywords }
			height = 1 + Math.max(height, valuesHeight)
			position = next
		} else {
			break
		}
		checkTemplateDepth(height, start)
	}
	let filtered = expression
	let filteredHeight = height
	let cursor = position
	for (let step = 0; step < tokens.length; step += 1) {
		const token = readTemplateToken(tokens, cursor)
		if (!matchesTemplateToken(token, 'operator', '|')) {
			if (matchesTemplateToken(token, 'operator', '(')) {
				throw buildTemplateFormatError(token, 'calls a filter, which the subset does not admit', {
					feature: 'call',
				})
			}
			break
		}
		const name = readTemplateToken(tokens, cursor + 1)
		if (name.token !== 'name') {
			throw buildTemplateFormatError(
				name,
				`expects a filter name and finds ${renderTemplateToken(name)}`,
			)
		}
		const dotted = matchesTemplateToken(readTemplateToken(tokens, cursor + 2), 'operator', '.')
		if (dotted || !TEMPLATE_FILTERS.some((admitted) => admitted === name.text)) {
			const spelled = dotted
				? `${name.text}.${readTemplateToken(tokens, cursor + 3).text}`
				: name.text
			throw buildTemplateFormatError(
				name,
				`uses the filter ${quoteTemplateText(spelled)}, which the subset does not admit`,
				{ feature: spelled },
			)
		}
		const following = readTemplateToken(tokens, cursor + 2)
		const empty =
			matchesTemplateToken(following, 'operator', '(') &&
			matchesTemplateToken(readTemplateToken(tokens, cursor + 3), 'operator', ')')
		if (!empty && matchesTemplateToken(following, 'operator', '(')) {
			throw buildTemplateFormatError(
				following,
				'passes filter arguments, which the subset does not admit',
				{ feature: 'filter arguments' },
			)
		}
		filtered = { term: 'filter', name: name.text, value: filtered }
		filteredHeight += 1
		cursor = cursor + (empty ? 4 : 2)
		checkTemplateDepth(filteredHeight, start)
	}
	const following = readTemplateToken(tokens, cursor)
	const arithmetic =
		following.token === 'operator' && keyOf(TEMPLATE_OPERATOR_FEATURES)(following.text)
			? TEMPLATE_OPERATOR_FEATURES[following.text]
			: undefined
	if (arithmetic !== undefined) {
		throw buildTemplateFormatError(
			following,
			`writes ${arithmetic}, which the subset does not admit`,
			{ feature: arithmetic },
		)
	}
	return [filtered, cursor, filteredHeight]
}

/**
 * Compiles one primary template expression: a literal, name, adjacent string
 * concatenation, or parenthesized sub-expression.
 *
 * @param tokens - The scanned token stream
 * @param index - Token index of the primary
 * @param depth - Current expression depth
 * @returns The compiled expression, next token index, and expression height
 *
 * @example
 * ```ts
 * import { compileTemplatePrimary, scanTemplateTokens } from '@orkestrel/template'
 *
 * compileTemplatePrimary(scanTemplateTokens("{{ 'a' 'b' }}"), 1, 1)[0] // { term: 'literal', value: 'ab' }
 * ```
 */
export function compileTemplatePrimary(
	tokens: readonly TemplateToken[],
	index: number,
	depth: number,
): readonly [expression: TemplateExpression, end: number, height: number] {
	const token = readTemplateToken(tokens, index)
	checkTemplateDepth(depth, token)
	switch (token.token) {
		case 'name': {
			if (keyOf(TEMPLATE_LITERALS)(token.text)) {
				return [{ term: 'literal', value: TEMPLATE_LITERALS[token.text] }, index + 1, 0]
			}
			const called =
				(token.text === 'raise_exception' || token.text === 'namespace') &&
				matchesTemplateToken(readTemplateToken(tokens, index + 1), 'operator', '(')
			if (!called && TEMPLATE_FUNCTIONS.some((name) => name === token.text)) {
				throw buildTemplateFormatError(
					token,
					`uses the function ${quoteTemplateText(token.text)}, which the subset does not admit`,
					{ feature: token.text },
				)
			}
			return [{ term: 'name', name: token.text }, index + 1, 0]
		}
		case 'string': {
			const parts: string[] = []
			let position = index
			for (let step = 0; step < tokens.length; step += 1) {
				const part = readTemplateToken(tokens, position)
				if (part.token !== 'string') break
				parts.push(decodeTemplateString(part))
				position += 1
			}
			return [{ term: 'literal', value: parts.join('') }, position, 0]
		}
		case 'integer':
		case 'float':
			return [{ term: 'literal', value: decodeTemplateNumber(token) }, index + 1, 0]
		case 'operator': {
			if (token.text === '(') {
				if (matchesTemplateToken(readTemplateToken(tokens, index + 1), 'operator', ')')) {
					throw buildTemplateFormatError(
						token,
						'writes an empty tuple, which the subset does not admit',
						{ feature: 'tuple' },
					)
				}
				const [inner, next, height] = compileTemplateExpression(tokens, index + 1, depth + 1, true)
				if (matchesTemplateToken(readTemplateToken(tokens, next), 'operator', ',')) {
					throw buildTemplateFormatError(token, 'writes a tuple, which the subset does not admit', {
						feature: 'tuple',
					})
				}
				checkTemplateToken(tokens, next, 'operator', ')')
				return [inner, next + 1, height]
			}
			if (token.text === '[' || token.text === '{') {
				const feature = token.text === '[' ? 'list literal' : 'dict literal'
				throw buildTemplateFormatError(
					token,
					`writes a ${feature}, which the subset does not admit`,
					{
						feature,
					},
				)
			}
			throw buildTemplateFormatError(
				token,
				`expects a value and finds ${renderTemplateToken(token)}`,
			)
		}
		default:
			throw buildTemplateFormatError(
				token,
				`expects a value and finds ${renderTemplateToken(token)}`,
			)
	}
}

/**
 * Compiles positional and named keyword arguments of a call from `(` through `)`.
 *
 * @param tokens - The scanned token stream
 * @param index - Token index of the opening `(`
 * @param depth - Current expression depth
 * @returns Positional arguments, keyword arguments, next token index, and max height
 *
 * @example
 * ```ts
 * import { compileTemplateArguments, scanTemplateTokens } from '@orkestrel/template'
 *
 * compileTemplateArguments(scanTemplateTokens('{{ namespace(value=0) }}'), 2, 1)[1][0]?.name // 'value'
 * ```
 */
export function compileTemplateArguments(
	tokens: readonly TemplateToken[],
	index: number,
	depth: number,
): readonly [
	values: readonly TemplateExpression[],
	keywords: readonly TemplateKeyword[],
	end: number,
	height: number,
] {
	checkTemplateDepth(depth, readTemplateToken(tokens, index))
	checkTemplateToken(tokens, index, 'operator', '(')
	const values: TemplateExpression[] = []
	const keywords: TemplateKeyword[] = []
	const heights: number[] = []
	let position = index + 1
	for (let step = 0; step < tokens.length; step += 1) {
		if (matchesTemplateToken(readTemplateToken(tokens, position), 'operator', ')')) break
		const later = position > index + 1
		if (later) checkTemplateToken(tokens, position, 'operator', ',')
		const at = later ? position + 1 : position
		const head = readTemplateToken(tokens, at)
		if (later && matchesTemplateToken(head, 'operator', ')')) {
			position = at
			break
		}
		if (
			matchesTemplateToken(head, 'operator', '*') ||
			matchesTemplateToken(head, 'operator', '**')
		) {
			throw buildTemplateFormatError(
				head,
				'passes argument unpacking, which the subset does not admit',
				{ feature: 'argument unpacking' },
			)
		}
		if (
			head.token === 'name' &&
			matchesTemplateToken(readTemplateToken(tokens, at + 1), 'operator', '=')
		) {
			if (keywords.some((keyword) => keyword.name === head.text)) {
				throw buildTemplateFormatError(
					head,
					`duplicates the keyword argument ${quoteTemplateText(head.text)}`,
				)
			}
			const [value, next, height] = compileTemplateExpression(tokens, at + 2, depth + 1, true)
			keywords.push({ name: head.text, value })
			heights.push(height)
			position = next
			continue
		}
		if (keywords.length > 0) {
			throw buildTemplateFormatError(head, 'places a positional argument after a keyword argument')
		}
		const [value, next, height] = compileTemplateExpression(tokens, at, depth + 1, true)
		values.push(value)
		heights.push(height)
		position = next
	}
	checkTemplateToken(tokens, position, 'operator', ')')
	return [values, keywords, position + 1, heights.reduce((top, height) => Math.max(top, height), 0)]
}

/**
 * Compiles one `[key]` member lookup or `[start:stop:step]` slice subscript
 * starting at `[` and ending after `]`.
 *
 * @param tokens - The scanned token stream
 * @param index - Token index of the opening `[`
 * @param depth - Current expression depth
 * @param object - The target expression being indexed or sliced
 * @returns The compiled member or slice expression, next token index, and argument height
 *
 * @example
 * ```ts
 * import { compileTemplateSubscript, scanTemplateTokens } from '@orkestrel/template'
 *
 * compileTemplateSubscript(scanTemplateTokens('{{ a[::-1] }}'), 2, 1, { term: 'name', name: 'a' })[0].term // 'slice'
 * ```
 */
export function compileTemplateSubscript(
	tokens: readonly TemplateToken[],
	index: number,
	depth: number,
	object: TemplateExpression,
): readonly [expression: TemplateExpression, end: number, height: number] {
	checkTemplateDepth(depth, readTemplateToken(tokens, index))
	const first = readTemplateToken(tokens, index + 1)
	if (matchesTemplateToken(first, 'operator', ']')) {
		throw buildTemplateFormatError(first, 'writes an empty subscript')
	}
	const [sliceStart, afterStart, startHeight] = matchesTemplateToken(first, 'operator', ':')
		? ([undefined, index + 1, 0] as const)
		: compileTemplateExpression(tokens, index + 1, depth, true)
	const separator = readTemplateToken(tokens, afterStart)
	if (matchesTemplateToken(separator, 'operator', ',')) {
		throw buildTemplateFormatError(
			separator,
			'writes a tuple subscript, which the subset does not admit',
			{ feature: 'tuple' },
		)
	}
	if (!matchesTemplateToken(separator, 'operator', ':')) {
		checkTemplateToken(tokens, afterStart, 'operator', ']')
		if (sliceStart === undefined) {
			throw buildTemplateFormatError(first, 'writes an empty subscript')
		}
		checkTemplateLoopMember(object, sliceStart, first)
		return [{ term: 'member', object, key: sliceStart }, afterStart + 1, startHeight]
	}
	const stopToken = readTemplateToken(tokens, afterStart + 1)
	const [sliceStop, afterStop, stopHeight] =
		matchesTemplateToken(stopToken, 'operator', ':') ||
		matchesTemplateToken(stopToken, 'operator', ']')
			? ([undefined, afterStart + 1, 0] as const)
			: compileTemplateExpression(tokens, afterStart + 1, depth, true)
	const hasStepColon = matchesTemplateToken(readTemplateToken(tokens, afterStop), 'operator', ':')
	const stepToken = hasStepColon ? readTemplateToken(tokens, afterStop + 1) : undefined
	const [sliceStep, afterStep, stepHeight] =
		!hasStepColon || (stepToken !== undefined && matchesTemplateToken(stepToken, 'operator', ']'))
			? ([undefined, hasStepColon ? afterStop + 1 : afterStop, 0] as const)
			: compileTemplateExpression(tokens, afterStop + 1, depth, true)
	checkTemplateToken(tokens, afterStep, 'operator', ']')
	return [
		{
			term: 'slice',
			object,
			...(sliceStart !== undefined ? { start: sliceStart } : {}),
			...(sliceStop !== undefined ? { stop: sliceStop } : {}),
			...(sliceStep !== undefined ? { step: sliceStep } : {}),
		},
		afterStep + 1,
		Math.max(startHeight, stopHeight, stepHeight),
	]
}
