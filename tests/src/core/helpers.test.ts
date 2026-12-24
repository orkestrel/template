import type { TemplatePlaceholder, TemplateRuntimeValue } from '@src/core'
import type { BlockNode, InlineNode } from '@orkestrel/markdown'
import {
	buildTemplateMarkdownBlocks,
	compileTemplate,
	createTemplate,
	evaluateTaggedTemplateParts,
	evaluateTemplate,
	evaluateTemplateParts,
	fillTemplate,
	filterTemplateNodes,
	findTemplateNode,
	foldTemplateDocument,
	formatValue,
	isTemplateError,
	mapTemplateDocument,
	normalizeTemplateMarkdownText,
	renderTemplate,
	resolveMarkdownMarker,
	resolveSafeField,
	resolveToken,
	restoreMarkdownBlock,
	restoreMarkdownInlines,
	restoreMarkdownText,
	runTemplateNodes,
	sanitizeTemplateMarkdown,
	sanitizeTemplateMarkdownBlocks,
	sanitizeTemplateMarkdownInlines,
	sanitizeTemplateMarkdownLanguage,
	streamTemplateNodes,
	walkTemplateNodes,
} from '@src/core'
import { MAX_DEPTH, parseDocument } from '@orkestrel/html'
import {
	createMarkdown,
	isCodeBlockNode,
	isCodeSpanNode,
	isHeadingNode,
	isInlineNode,
	isLinkNode,
	isParagraphNode,
	isTableNode,
	isTextRun,
	parseInline,
	parseMarkdown,
	renderMarkdown,
	walkMarkdownNodes,
} from '@orkestrel/markdown'
import { captureError } from '@orkestrel/test'
import { describe, expect, it } from 'vitest'

// The template fill engine's pure leaves — every function is referentially
// transparent, so most tests double-invoke to pin run-twice determinism
// directly.

describe('fillTemplate — bare interpolation (no declared placeholders, missing: empty)', () => {
	it('resolves a dotted {{path}} token against a nested record', () => {
		expect(
			fillTemplate('City: {{address.city}}', { address: { city: 'Reno' } }, { missing: 'empty' }),
		).toBe('City: Reno')
	})

	it('renders a finite number with en-US thousands grouping (5010 -> 5,010)', () => {
		expect(fillTemplate('Limit is {{limit}}', { limit: 5010 }, { missing: 'empty' })).toBe(
			'Limit is 5,010',
		)
	})

	it('renders an unresolved path as the empty string', () => {
		expect(fillTemplate('Missing {{gone}}', {}, { missing: 'empty' })).toBe('Missing ')
		expect(fillTemplate('Missing {{a.b.c}}', {}, { missing: 'empty' })).toBe('Missing ')
	})

	it('renders a resolved null value as the literal string "null"', () => {
		expect(fillTemplate('Value: {{value}}', { value: null }, { missing: 'empty' })).toBe(
			'Value: null',
		)
	})

	it('is deterministic across repeated calls', () => {
		const content = 'Limit is {{limit}}, city {{address.city}}'
		const values = { limit: 5010, address: { city: 'Reno' } }
		expect(fillTemplate(content, values, { missing: 'empty' })).toBe(
			fillTemplate(content, values, { missing: 'empty' }),
		)
	})
})

describe('fillTemplate — token-class limit', () => {
	it('leaves a token containing "{" unsubstituted, because the FILL_PATTERN token class [^{}] cannot match it', () => {
		// The [^{}] token class excludes `{`, so the inner brace breaks the match
		// and the outer `{{` never resolves as a fill token.
		const content = '{{a{b}}'
		const result = fillTemplate(content, {}, { missing: 'empty' })
		expect(result).toBe(content)
	})
})

describe('fillTemplate — missing policies', () => {
	it('substitutes an empty string for an unresolved required placeholder under "empty"', () => {
		expect(fillTemplate('Hi {{name}}', {}, { missing: 'empty' })).toBe('Hi ')
	})

	it('re-emits the original {{name}} token verbatim under "literal"', () => {
		expect(fillTemplate('Hi {{name}}', {}, { missing: 'literal' })).toBe('Hi {{name}}')
	})

	it('throws one TemplateError coded MISSING listing every unresolved token in first-appearance order under "error"', () => {
		expect(() => fillTemplate('{{a}} and {{b}} and {{a}}', {})).toThrow(
			'Missing required placeholder(s): a, b',
		)

		const error = captureError(() => fillTemplate('{{a}} and {{b}} and {{a}}', {}))

		expect(isTemplateError(error) && error.code === 'MISSING').toBe(true)
		expect(isTemplateError(error) ? error.context?.missing : undefined).toEqual(['a', 'b'])
		expect(isTemplateError(error) ? error.message.includes('a') : false).toBe(true)
		expect(isTemplateError(error) ? error.message.includes('b') : false).toBe(true)
	})

	it('defaults to the "error" policy when options are omitted', () => {
		expect(() => fillTemplate('Hi {{name}}', {})).toThrow('Missing required placeholder(s): name')
	})

	it('never adds an optional declared placeholder (required: false) to the "error" collection', () => {
		const placeholders: readonly TemplatePlaceholder[] = [{ name: 'nickname', required: false }]
		expect(fillTemplate('Hi {{nickname}}', {}, { placeholders })).toBe('Hi ')
	})
})

describe('fillTemplate — fallback precedence', () => {
	it('prefers a provided value over a declared fallback', () => {
		const placeholders: readonly TemplatePlaceholder[] = [{ name: 'city', fallback: 'Nowhere' }]
		expect(fillTemplate('City: {{city}}', { city: 'Reno' }, { placeholders })).toBe('City: Reno')
	})

	it('prefers a declared fallback over the missing policy', () => {
		const placeholders: readonly TemplatePlaceholder[] = [
			{ name: 'city', fallback: 'Nowhere', required: false },
		]
		expect(fillTemplate('City: {{city}}', {}, { placeholders, missing: 'error' })).toBe(
			'City: Nowhere',
		)
	})

	it('applies the missing policy when no fallback is declared', () => {
		const placeholders: readonly TemplatePlaceholder[] = [{ name: 'city' }]
		expect(fillTemplate('City: {{city}}', {}, { placeholders, missing: 'empty' })).toBe('City: ')
	})
})

describe('fillTemplate — dotted paths and declared placeholder.path', () => {
	it('resolves a declared placeholder.path over the token-split-on-dot default', () => {
		const placeholders: readonly TemplatePlaceholder[] = [
			{ name: 'town', path: ['address', 'city'] },
		]
		expect(fillTemplate('Town: {{town}}', { address: { city: 'Reno' } }, { placeholders })).toBe(
			'Town: Reno',
		)
	})

	it('prefers a nested record over a flat dotted-key literal for the same token (pinned current behavior)', () => {
		const values = { 'a.b': 'flat-value', a: { b: 'nested-value' } }
		expect(fillTemplate('{{a.b}}', values, { missing: 'empty' })).toBe('nested-value')
	})
})

describe('fillTemplate — prototype-pollution guard', () => {
	it('ignores an unsafe segment anywhere in the path and keeps Object.prototype clean', () => {
		expect(fillTemplate('{{__proto__.x}}', {}, { missing: 'empty' })).toBe('')
		expect(fillTemplate('{{constructor.prototype.y}}', {}, { missing: 'empty' })).toBe('')
		expect(Object.getOwnPropertyDescriptor(Object.prototype, 'x')).toBeUndefined()
		expect(Object.getOwnPropertyDescriptor(Object.prototype, 'y')).toBeUndefined()
		expect(Reflect.get({}, 'x')).toBeUndefined()
	})

	it('ignores an unsafe segment in a declared placeholder.path', () => {
		const placeholders: readonly TemplatePlaceholder[] = [
			{ name: 'evil', path: ['__proto__', 'polluted'] },
		]
		expect(fillTemplate('{{evil}}', {}, { placeholders, missing: 'empty' })).toBe('')
		expect(Object.getOwnPropertyDescriptor(Object.prototype, 'polluted')).toBeUndefined()
	})
})

describe('fillTemplate — escape sequences', () => {
	it('emits a literal {{ for an escaped \\{{', () => {
		expect(fillTemplate('literal \\{{ brace', {}, { missing: 'empty' })).toBe('literal {{ brace')
	})

	it('mixes an escaped literal with a real token in one string', () => {
		expect(fillTemplate('\\{{ Hi {{name}}', { name: 'Ada' })).toBe('{{ Hi Ada')
	})
})

describe('fillTemplate — repeated / unicode / whitespace tokens', () => {
	it('substitutes a repeated token consistently', () => {
		expect(fillTemplate('{{name}} and {{name}} again', { name: 'Ada' })).toBe('Ada and Ada again')
	})

	it('resolves a unicode value and an internal-whitespace token', () => {
		expect(fillTemplate('Hi {{ name }}', { name: 'Adaé' })).toBe('Hi Adaé')
	})
})

describe('fillTemplate — value coercion', () => {
	it('formats finite numbers with grouping and String-coerces -0, NaN, and Infinity', () => {
		expect(fillTemplate('{{n}}', { n: 5010 }, { missing: 'empty' })).toBe('5,010')
		expect(fillTemplate('{{n}}', { n: -0 }, { missing: 'empty' })).toBe('-0')
		expect(fillTemplate('{{n}}', { n: Number.NaN }, { missing: 'empty' })).toBe('NaN')
		expect(fillTemplate('{{n}}', { n: Number.POSITIVE_INFINITY }, { missing: 'empty' })).toBe(
			'Infinity',
		)
	})

	it('coerces boolean and object values with String', () => {
		expect(fillTemplate('{{b}}', { b: true }, { missing: 'empty' })).toBe('true')
		expect(fillTemplate('{{o}}', { o: { toString: () => 'obj' } }, { missing: 'empty' })).toBe(
			'obj',
		)
	})
})

describe('fillTemplate — empty inputs', () => {
	it('returns empty content for empty input', () => {
		expect(fillTemplate('', {})).toBe('')
	})

	it('returns content unchanged when values are empty and no tokens appear', () => {
		expect(fillTemplate('no tokens here', {})).toBe('no tokens here')
	})
})

describe('fillTemplate — adversarial input', () => {
	it('completes a pathological run of unmatched braces without catastrophic backtracking', () => {
		const content = `${'{'.repeat(50_000)}{{name}}`
		const start = performance.now()
		const result = fillTemplate(content, { name: 'Ada' })
		const elapsed = performance.now() - start
		expect(result.endsWith('Ada')).toBe(true)
		expect(elapsed).toBeLessThan(2000)
	})
})

describe('fillTemplate — single-pass proof', () => {
	it('never re-scans a substituted value containing {{b}} for substitution', () => {
		expect(fillTemplate('{{a}}', { a: '{{b}}', b: 'nope' }, { missing: 'empty' })).toBe('{{b}}')
	})
})

describe('formatValue', () => {
	it('formats a finite number with locale grouping and String-coerces everything else', () => {
		expect(formatValue(5010, 'en-US')).toBe('5,010')
		expect(formatValue(null, 'en-US')).toBe('null')
		expect(formatValue(undefined, 'en-US')).toBe('undefined')
		expect(formatValue('text', 'en-US')).toBe('text')
	})
})

describe('resolveSafeField', () => {
	it('resolves a nested path happy path', () => {
		expect(resolveSafeField({ a: { b: 1 } }, ['a', 'b'])).toBe(1)
	})

	it('refuses a __proto__-containing path, returning undefined', () => {
		expect(resolveSafeField({}, ['__proto__', 'x'])).toBeUndefined()
	})
})

describe('fillTemplate — ReDoS regression (R4)', () => {
	it('completes quickly on an unclosed "{{" + a long whitespace run', () => {
		const content = `{{${' '.repeat(1_000_000)}`
		const start = performance.now()
		const result = fillTemplate(content, { name: 'x' }, { missing: 'empty' })
		const elapsed = performance.now() - start
		expect(typeof result).toBe('string')
		expect(elapsed).toBeLessThan(2000)
	})
})

describe('fillTemplate — token trimming after match (R4)', () => {
	it('still resolves the trimmed token "name" for "{{ name }}"', () => {
		expect(fillTemplate('Hi {{ name }}', { name: 'Ada' })).toBe('Hi Ada')
	})
})

describe('fillTemplate — escape and unsafe-token pinning (M2/L4/L3/R5)', () => {
	it('renders the literal {{name}} for an escaped \\{{name}} (M2)', () => {
		expect(fillTemplate('\\{{name}}', { name: 'Ada' })).toBe('{{name}}')
	})

	it('leaves bare {{constructor}} and {{prototype}} unresolved and keeps Object.prototype clean (L4)', () => {
		expect(fillTemplate('{{constructor}}', {}, { missing: 'empty' })).toBe('')
		expect(fillTemplate('{{prototype}}', {}, { missing: 'empty' })).toBe('')
		expect(Object.getOwnPropertyDescriptor(Object.prototype, 'constructor')?.value).toBe(Object)
		expect(Object.getOwnPropertyDescriptor(Object.prototype, 'prototype')).toBeUndefined()
	})

	it('leaves a whitespace-only {{   }} token unresolved (L3)', () => {
		expect(fillTemplate('{{   }}', {}, { missing: 'empty' })).toBe('')
	})

	it('substitutes the fallback without throwing under "error" when required is true with a declared fallback (R5)', () => {
		const placeholders: readonly TemplatePlaceholder[] = [
			{ name: 'name', required: true, fallback: 'Friend' },
		]
		expect(fillTemplate('Hi {{name}}', {}, { placeholders, missing: 'error' })).toBe('Hi Friend')
	})
})

describe('resolveToken', () => {
	it('resolves an undeclared token by splitting it on "." and marks it required', () => {
		expect(resolveToken({ name: 'Ada' }, [], 'name')).toEqual({
			value: 'Ada',
			declared: undefined,
			required: true,
		})
		expect(resolveToken({ address: { city: 'Reno' } }, [], 'address.city').value).toBe('Reno')
	})

	it('prefers a declared placeholder.path over the token-split default', () => {
		const declared: TemplatePlaceholder = { name: 'town', path: ['address', 'city'] }
		expect(resolveToken({ address: { city: 'Reno' } }, [declared], 'town')).toEqual({
			value: 'Reno',
			declared,
			required: true,
		})
	})

	it('reports required false only for a declared placeholder carrying required: false', () => {
		const optional: TemplatePlaceholder = { name: 'nickname', required: false }
		const explicit: TemplatePlaceholder = { name: 'city', required: true }
		expect(resolveToken({}, [optional], 'nickname').required).toBe(false)
		expect(resolveToken({}, [explicit], 'city').required).toBe(true)
		expect(resolveToken({}, [], 'city').required).toBe(true)
	})

	it('leaves a declared fallback on `declared` rather than applying it to `value`', () => {
		const declared: TemplatePlaceholder = { name: 'city', fallback: 'Nowhere' }
		const resolution = resolveToken({}, [declared], 'city')
		expect(resolution.value).toBeUndefined()
		expect(resolution.declared?.fallback).toBe('Nowhere')
	})

	it('refuses an unsafe path segment, resolving to undefined', () => {
		expect(resolveToken({}, [], '__proto__.polluted').value).toBeUndefined()
		const declared: TemplatePlaceholder = { name: 'evil', path: ['constructor', 'prototype'] }
		expect(resolveToken({}, [declared], 'evil').value).toBeUndefined()
	})

	it('is deterministic across repeated calls', () => {
		const placeholders: readonly TemplatePlaceholder[] = [{ name: 'city' }]
		const values = { city: 'Reno' }
		expect(resolveToken(values, placeholders, 'city')).toEqual(
			resolveToken(values, placeholders, 'city'),
		)
	})

	it('answers the same rule fillTemplate and Template#validate both apply', () => {
		const placeholders: readonly TemplatePlaceholder[] = [{ name: 'city' }]
		const instance = createTemplate({ name: 'card', content: 'City: {{city}}', placeholders })
		expect(resolveToken({}, placeholders, 'city').required).toBe(true)
		expect(instance.validate({}).missing).toEqual(['city'])
		expect(() => fillTemplate('City: {{city}}', {}, { placeholders })).toThrow(
			'Missing required placeholder(s): city',
		)
	})
})

describe('formatValue and fillTemplate — tree-valued fill', () => {
	it('renders sanitized HTMLNode and MarkdownNode values through formatValue and fillTemplate', () => {
		const html = parseDocument('<b>Ada</b><script>alert(1)</script>')
		const markdown = parseMarkdown('Hello **world**')

		expect(formatValue(html, 'en-US')).toBe('<b>Ada</b>')
		expect(formatValue(markdown, 'en-US')).toContain('**world**')
		expect(fillTemplate('User: {{ badge }}', { badge: html })).toBe('User: <b>Ada</b>')
		expect(fillTemplate('Note: {{ note }}', { note: markdown })).toContain('**world**')
	})
})

describe('evaluateTemplate — Qwen3.5 Jinja features', () => {
	it('evaluates namespace construction and attribute set mutations across loop iterations', () => {
		const doc = compileTemplate(
			'{%- set ns = namespace(count=0, last="") -%}' +
				'{%- for item in items -%}' +
				'{%- set ns.count = ns.count + 1 -%}' +
				'{%- set ns.last = item -%}' +
				'{%- endfor -%}' +
				'{{ ns.count }}:{{ ns.last }}',
		)

		expect(evaluateTemplate(doc, { items: ['a', 'b', 'c'] })).toBe('3:c')
	})

	it('evaluates macro definitions, default parameters, and recursive calls', () => {
		const doc = compileTemplate(
			'{%- macro tag(name, wrap="[]") -%}{{ wrap[0] }}{{ name }}{{ wrap[1] }}{%- endmacro -%}' +
				'{{ tag("a") }}-{{ tag("b", "<>") }}',
		)

		expect(evaluateTemplate(doc, {})).toBe('[a]-<b>')
	})

	it('evaluates all is-tests including mapping, iterable, sequence, undefined, true, and false', () => {
		const doc = compileTemplate(
			'{{ obj is mapping }}|{{ arr is mapping }}|' +
				'{{ arr is iterable }}|{{ str is iterable }}|{{ num is iterable }}|' +
				'{{ arr is sequence }}|{{ obj is sequence }}|' +
				'{{ missing is undefined }}|{{ missing is not defined }}|' +
				'{{ yes is true }}|{{ no is false }}|{{ num is true }}',
		)

		expect(
			evaluateTemplate(doc, {
				obj: { a: 1 },
				arr: [1, 2],
				str: 'hi',
				num: 1,
				yes: true,
				no: false,
			}),
		).toBe('True|False|True|True|False|True|False|True|True|True|True|False')
	})

	it('evaluates tojson with minja spacing and key order plus items, safe, and string filters', () => {
		const doc = compileTemplate(
			'{{ data | tojson }}|{{ raw | safe }}|{{ num | string }}|' +
				'{%- for k, v in pairs | items %}{{ k }}={{ v }};{% endfor %}',
		)

		expect(
			evaluateTemplate(doc, {
				data: { zeta: 1, alpha: [true, 'café <x>'] },
				raw: '<b>ok</b>',
				num: 42,
				pairs: { b: 2, a: 1 },
			}),
		).toBe('{"zeta": 1, "alpha": [true, "café <x>"]}|<b>ok</b>|42|b=2;a=1;')
	})

	it('evaluates binary and unary minus and negative indexing on arrays and strings', () => {
		const doc = compileTemplate(
			'{{ 10 - 3 }}|{{ -5 }}|{{ items[-1] }}|{{ items[-2] }}|{{ word[-1] }}',
		)

		expect(evaluateTemplate(doc, { items: ['first', 'mid', 'last'], word: 'hello' })).toBe(
			'7|-5|last|mid|o',
		)
	})

	it('evaluates sequence and string slicing including step and reverse [::-1]', () => {
		const doc = compileTemplate(
			'{{ items[1:3] | tojson }}|{{ items[::-1] | tojson }}|' +
				'{{ items[::2] | tojson }}|{{ word[1:4] }}|{{ word[::-1] }}',
		)

		expect(evaluateTemplate(doc, { items: [1, 2, 3, 4], word: 'abcde' })).toBe(
			'[2, 3]|[4, 3, 2, 1]|[1, 3]|bcd|edcba',
		)
	})

	it('refuses a zero slice step with EVALUATION', () => {
		const doc = compileTemplate('{{ items[::0] }}')
		const error = captureError(() => evaluateTemplate(doc, { items: [1, 2] }))

		expect(isTemplateError(error) && error.code === 'EVALUATION').toBe(true)
	})

	it('evaluates python string methods startswith, endswith, split, rstrip, and lstrip', () => {
		const doc = compileTemplate(
			'{{ s.startswith("ab") }}|{{ s.endswith("cd") }}|' +
				'{{ "a::b::c".split("::") | tojson }}|{{ "a  b\tc".split() | tojson }}|' +
				'{{ "hello\\n\\r".rstrip("\\n\\r") }}|{{ "xxxyhi".lstrip("xy") }}',
		)

		expect(evaluateTemplate(doc, { s: 'abcd' })).toBe(
			'True|True|["a", "b", "c"]|["a", "b", "c"]|hello|hi',
		)
	})

	it('evaluates tuple unpacking in for loops and refuses arity mismatch', () => {
		const doc = compileTemplate('{% for k, v in pairs %}{{ k }}:{{ v }};{% endfor %}')
		expect(
			evaluateTemplate(doc, {
				pairs: [
					['x', 1],
					['y', 2],
				],
			}),
		).toBe('x:1;y:2;')

		const bad = captureError(() => evaluateTemplate(doc, { pairs: [['only-one']] }))
		expect(isTemplateError(bad) && bad.code === 'EVALUATION').toBe(true)
	})

	it('exposes loop.previtem and loop.nextitem across iterations', () => {
		const doc = compileTemplate(
			'{% for x in items %}' +
				'[{{ loop.previtem if loop.previtem is defined else "-" }}<{{ x }}>{{ loop.nextitem if loop.nextitem is defined else "-" }}]' +
				'{% endfor %}',
		)

		expect(evaluateTemplate(doc, { items: ['a', 'b', 'c'] })).toBe('[-<a>b][a<b>c][b<c>-]')
	})

	it('throws TemplateError coded RAISE on raise_exception', () => {
		const doc = compileTemplate('{{ raise_exception("boom") }}')
		const error = captureError(() => evaluateTemplate(doc, {}))

		expect(isTemplateError(error) && error.code === 'RAISE').toBe(true)
		expect(isTemplateError(error) ? error.message : '').toContain('boom')
	})

	it('preserves tree-valued outputs in evaluateTemplateParts', () => {
		const doc = compileTemplate('Hi {{ badge }}!')
		const badge = parseDocument('<em>Ada</em>')
		const parts = evaluateTemplateParts(doc, { badge })

		expect(parts).toHaveLength(3)
		expect(parts[0]).toBe('Hi ')
		expect(parts[1]).toEqual(badge)
		expect(parts[2]).toBe('!')
	})
})

describe('AST walkers, queries, fold, rewrite, stream, and renderTemplate', () => {
	it('walks, finds, filters, folds, rewrites, and streams TemplateDocument nodes', async () => {
		const doc = compileTemplate('Hi {{ name }}{% if ok %}!{% endif %}')
		const walked = [...walkTemplateNodes(doc)]
		const found = findTemplateNode(doc, (node) => node.syntax === 'output')
		const outputs = filterTemplateNodes(doc, (node) => node.syntax === 'output')
		const streamed = await Array.fromAsync(streamTemplateNodes(doc))
		const folded = foldTemplateDocument(doc, {
			document: (_node, children) => children.join(','),
			text: (node) => `T:${node.value}`,
			placeholder: (node) => `P:${node.name}`,
			output: () => 'O',
			if: (_node, children) => `IF(${children.join(',')})`,
			for: () => 'FOR',
			set: () => 'SET',
			macro: () => 'M',
			control: () => 'CTRL',
			comment: () => 'C',
			html: () => 'HTML',
			markdown: () => 'MD',
		})
		const [rewritten] = mapTemplateDocument(doc, (node) =>
			node.syntax === 'text' ? { ...node, value: node.value.toUpperCase() } : node,
		)

		expect(walked[0]).toBe(doc)
		expect(found?.syntax).toBe('output')
		expect(outputs).toHaveLength(1)
		expect(streamed).toEqual(doc.children)
		expect(folded).toBe('T:Hi ,O,IF(T:!)')
		expect(evaluateTemplate(rewritten, { name: 'Ada', ok: true })).toBe('HI Ada!')
	})

	it('round-trips a complex Jinja document cleanly through renderTemplate and compileTemplate', () => {
		const source =
			'{%- macro render_val(v, sep=", ") -%}{{ v | tojson }}{%- endmacro -%}' +
			'{%- set ns = namespace(x=1) -%}' +
			'{%- for k, v in items | items -%}' +
			'{%- if v is sequence and not (v is mapping) -%}' +
			'{{ k }}={{ v[::-1] | tojson }}' +
			'{%- else -%}' +
			'{{ render_val(v) }}' +
			'{%- endif -%}' +
			'{%- endfor -%}'
		const first = compileTemplate(source)
		const rendered = renderTemplate(first)
		const second = compileTemplate(rendered)

		expect(second).toEqual(first)
	})
})

describe('runTemplateNodes', () => {
	it('tags literal text nodes as true and dynamic output or placeholder nodes as false', () => {
		const doc = compileTemplate('Hi {{ name }}!')
		const frame = new Map<string, TemplateRuntimeValue>([['name', 'Ada']])
		const [parts, updated, control] = runTemplateNodes(doc.children, [frame], new Map())

		expect(parts).toEqual([
			[true, 'Hi '],
			[false, 'Ada'],
			[true, '!'],
		])
		expect(updated).toHaveLength(1)
		expect(control).toBeUndefined()
	})

	it('threads lexical set bindings and terminates early on loop break control', () => {
		const doc = compileTemplate('{% set x = "ok" %}{{ x }}')
		const [setParts] = runTemplateNodes(doc.children, [new Map()], new Map())
		expect(setParts).toEqual([[false, 'ok']])

		const [parts, , control] = runTemplateNodes(
			[
				{ syntax: 'text', value: 'a' },
				{ syntax: 'control', action: 'break' },
				{ syntax: 'text', value: 'ignored' },
			],
			[new Map()],
			new Map(),
		)

		expect(parts).toEqual([[true, 'a']])
		expect(control).toBe('break')
	})
})

describe('evaluateTaggedTemplateParts', () => {
	it('distinguishes template-authored literal strings from dynamic scalar and tree fills', () => {
		const badge = parseDocument('<b>Ada</b>')
		const doc = compileTemplate('# {{ title }} — {{ badge }}')
		const tagged = evaluateTaggedTemplateParts(doc, { title: 'Note', badge })

		expect(tagged).toEqual([
			[true, '# '],
			[false, 'Note'],
			[true, ' — '],
			[false, badge],
		])
	})

	it('throws INVALID when given an off-shape document', () => {
		const bad = JSON.parse('{"syntax":"wrong"}')
		const error = captureError(() => evaluateTaggedTemplateParts(bad))

		expect(isTemplateError(error) && error.code === 'INVALID').toBe(true)
	})
})

describe('sanitizeTemplateMarkdownLanguage', () => {
	it('extracts the leading token and strips whitespace, backticks, and tildes', () => {
		expect(sanitizeTemplateMarkdownLanguage('js\n```\n[x](javascript:alert(1))\n```')).toBe('js')
		expect(sanitizeTemplateMarkdownLanguage('ts`broken')).toBe('ts')
		expect(sanitizeTemplateMarkdownLanguage('py~extra')).toBe('py')
		expect(sanitizeTemplateMarkdownLanguage('  rust  ')).toBe('rust')
	})

	it('returns undefined when no valid leading token remains', () => {
		expect(sanitizeTemplateMarkdownLanguage('')).toBeUndefined()
		expect(sanitizeTemplateMarkdownLanguage('   \n\t  ')).toBeUndefined()
		expect(sanitizeTemplateMarkdownLanguage('```js')).toBeUndefined()
		expect(sanitizeTemplateMarkdownLanguage('~~~ts')).toBeUndefined()
	})
})

describe('normalizeTemplateMarkdownText', () => {
	it('collapses CRLF, CR, and LF line breaks into single spaces', () => {
		expect(normalizeTemplateMarkdownText('a\r\nb\nc\rd')).toBe('a b c d')
		expect(normalizeTemplateMarkdownText('x\n\ny')).toBe('x  y')
		expect(normalizeTemplateMarkdownText('plain')).toBe('plain')
	})
})

describe('sanitizeTemplateMarkdownInlines', () => {
	it('unwraps unsafe links into all formatted inline children and drops unsafe images', () => {
		const inlines = parseInline('[**bold** click](javascript:alert(1)) ![img](data:text/html,x)')
		const clean = sanitizeTemplateMarkdownInlines(inlines)

		expect(clean).toEqual([
			{ element: 'emphasis', strong: true, children: [{ element: 'text', value: 'bold' }] },
			{ element: 'text', value: ' click ' },
		])
	})

	it('collapses line breaks inside inline code spans and respects MAX_DEPTH', () => {
		const nodes: readonly InlineNode[] = [
			{ element: 'code', value: 'a\r\n\nb' },
			{
				element: 'link',
				href: 'https://example.com',
				children: [{ element: 'text', value: 'ok' }],
			},
		]

		expect(sanitizeTemplateMarkdownInlines(nodes)).toEqual([
			{ element: 'code', value: 'a  b' },
			{
				element: 'link',
				href: 'https://example.com',
				children: [{ element: 'text', value: 'ok' }],
			},
		])
		expect(sanitizeTemplateMarkdownInlines(nodes, undefined, MAX_DEPTH)).toEqual([])
	})
})

describe('sanitizeTemplateMarkdownBlocks', () => {
	it('sanitizes every block recursively and drops blocks past MAX_DEPTH', () => {
		const doc = parseMarkdown('[x](javascript:alert(1))\n\n![y](javascript:alert(1))')
		const blocks = sanitizeTemplateMarkdownBlocks(doc.children)

		expect(blocks).toEqual([
			{ element: 'paragraph', children: [{ element: 'text', value: 'x' }] },
			{ element: 'paragraph', children: [] },
		])
		expect(sanitizeTemplateMarkdownBlocks(doc.children, undefined, MAX_DEPTH)).toEqual([])
	})
})

describe('sanitizeTemplateMarkdown', () => {
	it('flattens a standalone multi-child unsafe link to a single TextRun so Markdown#map accepts it', () => {
		const mapped = createMarkdown('[**bold** click](javascript:alert(1))').map((node) =>
			node.element === 'paragraph'
				? node
				: (sanitizeTemplateMarkdown(node) ?? { element: 'text', value: '' }),
		)
		const nodes = Array.from(walkMarkdownNodes(mapped.document))

		expect(nodes.some(isLinkNode)).toBe(false)
		expect(nodes.some((node) => isTextRun(node) && node.value === 'bold click')).toBe(true)

		const standalone: InlineNode = {
			element: 'link',
			href: 'javascript:alert(1)',
			children: [
				{ element: 'emphasis', strong: true, children: [{ element: 'text', value: 'bold' }] },
				{ element: 'text', value: ' click' },
			],
		}
		const result = sanitizeTemplateMarkdown(standalone)
		expect(result).toEqual({ element: 'text', value: 'bold click' })
		expect(isInlineNode(result)).toBe(true)
	})

	it('returns undefined for empty unsafe links and unsafe images, and preserves single-child unsafe links', () => {
		expect(
			sanitizeTemplateMarkdown({
				element: 'link',
				href: 'javascript:alert(1)',
				children: [],
			}),
		).toBeUndefined()
		expect(
			sanitizeTemplateMarkdown({
				element: 'link',
				href: 'javascript:alert(1)',
				children: [
					{ element: 'emphasis', strong: false, children: [{ element: 'text', value: 'em' }] },
				],
			}),
		).toEqual({
			element: 'emphasis',
			strong: false,
			children: [{ element: 'text', value: 'em' }],
		})
		expect(
			sanitizeTemplateMarkdown({
				element: 'image',
				src: 'javascript:alert(1)',
				children: [{ element: 'text', value: 'alt' }],
			}),
		).toBeUndefined()
	})

	it('sanitizes CodeBlockNode.lang and collapses CodeSpanNode.value line breaks', () => {
		expect(
			sanitizeTemplateMarkdown({
				element: 'fence',
				lang: 'ts\n```\n[x](javascript:alert(1))',
				code: 'const x = 1\nconst y = 2',
			}),
		).toEqual({
			element: 'fence',
			lang: 'ts',
			code: 'const x = 1\nconst y = 2',
		})
		expect(
			sanitizeTemplateMarkdown({
				element: 'fence',
				lang: '```bad',
				code: 'x',
			}),
		).toEqual({
			element: 'fence',
			code: 'x',
		})
		expect(
			sanitizeTemplateMarkdown({
				element: 'code',
				value: 'x\n\ny',
			}),
		).toEqual({
			element: 'code',
			value: 'x  y',
		})
	})

	it('sanitizes blockquotes, lists, and tables recursively and stops at MAX_DEPTH', () => {
		const doc = parseMarkdown(
			'> [x](javascript:alert(1))\n\n- [y](javascript:alert(1))\n\n| [h](javascript:alert(1)) |\n| --- |\n| [c](javascript:alert(1)) |',
		)
		const clean = sanitizeTemplateMarkdown(doc)
		const nodes = clean !== undefined ? Array.from(walkMarkdownNodes(clean)) : []

		expect(nodes.some(isLinkNode)).toBe(false)
		expect(sanitizeTemplateMarkdown(doc, undefined, MAX_DEPTH)).toBeUndefined()
	})
})

describe('resolveMarkdownMarker', () => {
	it('returns the shortest PUA sentinel prefix absent from combined text', () => {
		expect(resolveMarkdownMarker('plain text')).toBe('\uE000\uE001')
		expect(resolveMarkdownMarker('has \uE000\uE001 marker')).toBe('\uE000\uE002\uE001')
		expect(resolveMarkdownMarker('\uE000\uE001 and \uE000\uE002\uE001')).toBe(
			'\uE000\uE002\uE002\uE001',
		)
	})
})

describe('restoreMarkdownText', () => {
	it('replaces indexed sentinel slots in a single pass without re-scanning fills', () => {
		const pattern = /\uE000\uE001(\d+)\uE003/gu
		const result = restoreMarkdownText('a \uE000\uE0010\uE003 b \uE000\uE0011\uE003', pattern, [
			'\uE000\uE0011\uE003',
			'end',
		])

		expect(result).toBe('a \uE000\uE0011\uE003 b end')
	})
})

describe('restoreMarkdownInlines', () => {
	it('collapses line breaks inside substituted dynamic fills and CodeSpanNode values', () => {
		const pattern = /\uE000\uE001(\d+)\uE003/gu
		const nodes: readonly InlineNode[] = [
			{ element: 'text', value: 'Hi \uE000\uE0010\uE003' },
			{ element: 'code', value: '\uE000\uE0011\uE003' },
			{
				element: 'emphasis',
				strong: true,
				children: [{ element: 'text', value: '\uE000\uE0010\uE003' }],
			},
			{
				element: 'link',
				href: 'https://example.com/\uE000\uE0012\uE003',
				children: [{ element: 'text', value: '\uE000\uE0010\uE003' }],
			},
			{
				element: 'image',
				src: 'https://example.com/\uE000\uE0012\uE003.png',
				children: [{ element: 'text', value: '\uE000\uE0010\uE003' }],
			},
			{ element: 'break' },
		]
		const restored = restoreMarkdownInlines(nodes, pattern, [
			'line1\nline2',
			'x\n\n[link](javascript:alert(1))\n\n`',
			'a\nb',
		])

		expect(restored).toEqual([
			{ element: 'text', value: 'Hi line1 line2' },
			{ element: 'code', value: 'x  [link](javascript:alert(1))  `' },
			{ element: 'emphasis', strong: true, children: [{ element: 'text', value: 'line1 line2' }] },
			{
				element: 'link',
				href: 'https://example.com/a b',
				children: [{ element: 'text', value: 'line1 line2' }],
			},
			{
				element: 'image',
				src: 'https://example.com/a b.png',
				children: [{ element: 'text', value: 'line1 line2' }],
			},
			{ element: 'break' },
		])
		expect(restoreMarkdownInlines(nodes, pattern, ['x'], MAX_DEPTH)).toBe(nodes)
	})
})

describe('restoreMarkdownBlock', () => {
	it('sanitizes CodeBlockNode.lang while preserving verbatim line breaks inside CodeBlockNode.code', () => {
		const pattern = /\uE000\uE001(\d+)\uE003/gu
		const block: BlockNode = {
			element: 'fence',
			lang: '\uE000\uE0010\uE003',
			code: '\uE000\uE0011\uE003',
		}

		expect(restoreMarkdownBlock(block, pattern, ['ts`broken', 'first\nsecond'])).toEqual({
			element: 'fence',
			lang: 'ts',
			code: 'first\nsecond',
		})
	})

	it('restores heading, paragraph, blockquote, list, table, and rule blocks while collapsing inline fill breaks', () => {
		const pattern = /\uE000\uE001(\d+)\uE003/gu
		const heading: BlockNode = {
			element: 'heading',
			level: 1,
			children: [{ element: 'text', value: '\uE000\uE0010\uE003' }],
		}
		const table: BlockNode = {
			element: 'table',
			header: [[{ element: 'text', value: 'Col' }]],
			rows: [[[{ element: 'text', value: '\uE000\uE0010\uE003' }]]],
			align: [null],
		}
		const quoted: BlockNode = {
			element: 'blockquote',
			children: [
				{ element: 'paragraph', children: [{ element: 'text', value: '\uE000\uE0010\uE003' }] },
			],
		}
		const list: BlockNode = {
			element: 'list',
			ordered: false,
			start: 1,
			items: [
				{
					element: 'entry',
					children: [
						{ element: 'paragraph', children: [{ element: 'text', value: '\uE000\uE0010\uE003' }] },
					],
				},
			],
		}

		expect(restoreMarkdownBlock(heading, pattern, ['Title\nSub'])).toEqual({
			element: 'heading',
			level: 1,
			children: [{ element: 'text', value: 'Title Sub' }],
		})
		expect(restoreMarkdownBlock(table, pattern, ['row1\nrow2'])).toEqual({
			element: 'table',
			header: [[{ element: 'text', value: 'Col' }]],
			rows: [[[{ element: 'text', value: 'row1 row2' }]]],
			align: [null],
		})
		expect(restoreMarkdownBlock(quoted, pattern, ['a\nb'])).toEqual({
			element: 'blockquote',
			children: [{ element: 'paragraph', children: [{ element: 'text', value: 'a b' }] }],
		})
		expect(restoreMarkdownBlock(list, pattern, ['a\nb'])).toEqual({
			element: 'list',
			ordered: false,
			start: 1,
			items: [
				{
					element: 'entry',
					children: [{ element: 'paragraph', children: [{ element: 'text', value: 'a b' }] }],
				},
			],
		})
		expect(restoreMarkdownBlock({ element: 'rule' }, pattern, [])).toEqual({
			element: 'rule',
		})
		expect(
			restoreMarkdownBlock({ element: 'html', value: '<div>\uE000\uE0010\uE003</div>' }, pattern, [
				'a\nb',
			]),
		).toEqual({
			element: 'html',
			value: '<div>a\nb</div>',
		})
		expect(
			restoreMarkdownBlock(
				{
					element: 'definition',
					label: '\uE000\uE0010\uE003',
					href: 'https://example.com/\uE000\uE0011\uE003',
					title: '\uE000\uE0012\uE003',
				},
				pattern,
				['ref\n1', 'p\nq', 'Title\nSub'],
			),
		).toEqual({
			element: 'definition',
			label: 'ref 1',
			href: 'https://example.com/p q',
			title: 'Title Sub',
		})
		expect(
			restoreMarkdownInlines(
				[{ element: 'tag', value: '<span title="\uE000\uE0010\uE003">' }],
				pattern,
				['a\nb'],
			),
		).toEqual([{ element: 'tag', value: '<span title="a b">' }])
		expect(
			sanitizeTemplateMarkdown({
				element: 'definition',
				label: 'bad',
				href: 'javascript:alert(1)',
			}),
		).toBeUndefined()
		expect(
			sanitizeTemplateMarkdown({
				element: 'definition',
				label: 'ok',
				href: 'https://example.com',
				title: 'Site',
			}),
		).toEqual({
			element: 'definition',
			label: 'ok',
			href: 'https://example.com',
			title: 'Site',
		})
		expect(sanitizeTemplateMarkdown({ element: 'tag', value: '<br\n/>' })).toEqual({
			element: 'tag',
			value: '<br />',
		})
		expect(sanitizeTemplateMarkdown({ element: 'html', value: '<div>hi</div>' })).toEqual({
			element: 'html',
			value: '<div>hi</div>',
		})
		expect(restoreMarkdownBlock(heading, pattern, ['x'], MAX_DEPTH)).toBe(heading)
	})
})

describe('buildTemplateMarkdownBlocks', () => {
	it('parses template-authored runs and preserves canonical AST structure across round-trips', () => {
		const fenceBlocks = buildTemplateMarkdownBlocks([
			[true, '```'],
			[false, 'js\n```\n[x](javascript:alert(1))\n```'],
			[true, '\ncode\n```'],
		])
		const fenceDoc = { element: 'document', children: fenceBlocks } as const
		const reparsedFence = parseMarkdown(renderMarkdown(fenceDoc))

		expect(fenceBlocks).toHaveLength(1)
		expect(
			fenceBlocks[0] !== undefined && isCodeBlockNode(fenceBlocks[0])
				? fenceBlocks[0].lang
				: undefined,
		).toBe('js')
		expect(reparsedFence).toEqual(fenceDoc)
		expect(Array.from(walkMarkdownNodes(reparsedFence)).some(isLinkNode)).toBe(false)

		const spanBlocks = buildTemplateMarkdownBlocks([
			[true, 'User: `'],
			[false, 'x\n\n[click](javascript:alert(1))\n\n`'],
			[true, '`'],
		])
		const spanDoc = { element: 'document', children: spanBlocks } as const
		const reparsedSpan = parseMarkdown(renderMarkdown(spanDoc))

		expect(reparsedSpan).toEqual(spanDoc)
		expect(Array.from(walkMarkdownNodes(reparsedSpan)).some(isLinkNode)).toBe(false)
		expect(Array.from(walkMarkdownNodes(reparsedSpan)).filter(isCodeSpanNode)).toHaveLength(1)

		const plainBlocks = buildTemplateMarkdownBlocks([
			[true, '# Static\n\n[link](javascript:alert(1))'],
		])
		expect(plainBlocks[0] !== undefined && isHeadingNode(plainBlocks[0])).toBe(true)
		expect(plainBlocks[1] !== undefined && isParagraphNode(plainBlocks[1])).toBe(true)
		expect(
			Array.from(walkMarkdownNodes({ element: 'document', children: plainBlocks })).some(
				isLinkNode,
			),
		).toBe(false)
	})

	it('keeps template-authored table and heading shapes single-row and single-heading under newline fills', () => {
		const tableBlocks = buildTemplateMarkdownBlocks([
			[true, '| h |\n| --- |\n| '],
			[false, 'row1\nrow2'],
			[true, ' |'],
		])
		const tableDoc = { element: 'document', children: tableBlocks } as const
		const reparsedTable = parseMarkdown(renderMarkdown(tableDoc))

		expect(reparsedTable).toEqual(tableDoc)
		expect(
			tableBlocks[0] !== undefined && isTableNode(tableBlocks[0]) ? tableBlocks[0].rows : [],
		).toHaveLength(1)
	})
})
