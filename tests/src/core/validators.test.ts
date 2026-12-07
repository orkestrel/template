import type { TemplateDocument, TemplateExpression, TemplateNode } from '@src/core'
import {
	compileTemplate,
	isTemplateComparison,
	isTemplateDefinition,
	isTemplateDocument,
	isTemplateErrorCode,
	isTemplateExpression,
	isTemplateNamespace,
	isTemplateNode,
	isTemplatePlaceholder,
	isTemplateSpan,
	isTemplateTarget,
	TEMPLATE_ERROR_CODES,
} from '@src/core'
import { MAX_DEPTH } from '@orkestrel/html'
import { describe, expect, it } from 'vitest'

describe('isTemplateErrorCode', () => {
	it('accepts every declared template error code', () => {
		for (const code of TEMPLATE_ERROR_CODES) {
			expect(isTemplateErrorCode(code)).toBe(true)
		}
	})

	it('rejects unknown strings and non-string values', () => {
		expect(isTemplateErrorCode('OTHER')).toBe(false)
		expect(isTemplateErrorCode('')).toBe(false)
		expect(isTemplateErrorCode(42)).toBe(false)
		expect(isTemplateErrorCode(null)).toBe(false)
	})
})

describe('isTemplateSpan', () => {
	it('accepts non-negative half-open integer spans', () => {
		expect(isTemplateSpan({ start: 0, end: 0 })).toBe(true)
		expect(isTemplateSpan({ start: 2, end: 9 })).toBe(true)
	})

	it('rejects reversed, negative, fractional, or extra-key spans', () => {
		expect(isTemplateSpan({ start: 5, end: 2 })).toBe(false)
		expect(isTemplateSpan({ start: -1, end: 2 })).toBe(false)
		expect(isTemplateSpan({ start: 0.5, end: 2 })).toBe(false)
		expect(isTemplateSpan({ start: 0, end: 2, extra: true })).toBe(false)
	})
})

describe('isTemplateComparison', () => {
	it('accepts the six single-token comparison operators', () => {
		for (const operator of ['==', '!=', '<', '>', '<=', '>=']) {
			expect(isTemplateComparison(operator)).toBe(true)
		}
	})

	it('rejects keyword operators and unrelated tokens', () => {
		expect(isTemplateComparison('in')).toBe(false)
		expect(isTemplateComparison('not in')).toBe(false)
		expect(isTemplateComparison('=')).toBe(false)
		expect(isTemplateComparison(null)).toBe(false)
	})
})

describe('isTemplateNamespace', () => {
	it('accepts a namespace container carrying a Map', () => {
		expect(isTemplateNamespace({ namespace: true, values: new Map([['n', 1]]) })).toBe(true)
	})

	it('rejects plain maps, records, and arrays', () => {
		expect(isTemplateNamespace(new Map())).toBe(false)
		expect(isTemplateNamespace({ namespace: false, values: new Map() })).toBe(false)
		expect(isTemplateNamespace({ namespace: true, values: {} })).toBe(false)
		expect(isTemplateNamespace([])).toBe(false)
	})
})

describe('isTemplateTarget', () => {
	it('accepts local and attribute targets', () => {
		expect(isTemplateTarget({ scope: 'local', name: 'x' })).toBe(true)
		expect(isTemplateTarget({ scope: 'attribute', object: 'ns', name: 'value' })).toBe(true)
	})

	it('rejects malformed or unknown target scopes', () => {
		expect(isTemplateTarget({ scope: 'local', name: '' })).toBe(false)
		expect(isTemplateTarget({ scope: 'attribute', object: 'ns' })).toBe(false)
		expect(isTemplateTarget({ scope: 'global', name: 'x' })).toBe(false)
	})
})

describe('isTemplateExpression', () => {
	it('accepts every expression term variant', () => {
		const samples: readonly TemplateExpression[] = [
			{ term: 'literal', value: 'hi' },
			{ term: 'literal', value: 42 },
			{ term: 'literal', value: true },
			{ term: 'literal', value: null },
			{ term: 'name', name: 'messages' },
			{
				term: 'member',
				object: { term: 'name', name: 'm' },
				key: { term: 'literal', value: 'role' },
			},
			{
				term: 'slice',
				object: { term: 'name', name: 'messages' },
				step: { term: 'unary', operator: '-', value: { term: 'literal', value: 1 } },
			},
			{
				term: 'call',
				callee: { term: 'name', name: 'namespace' },
				values: [],
				keywords: [{ name: 'value', value: { term: 'literal', value: 0 } }],
			},
			{ term: 'filter', name: 'tojson', value: { term: 'name', name: 'tool' } },
			{ term: 'test', name: 'mapping', value: { term: 'name', name: 'x' }, negated: true },
			{ term: 'unary', operator: 'not', value: { term: 'name', name: 'x' } },
			{
				term: 'binary',
				operator: '-',
				left: { term: 'literal', value: 5 },
				right: { term: 'literal', value: 1 },
			},
			{
				term: 'conditional',
				condition: { term: 'name', name: 'flag' },
				consequent: { term: 'literal', value: 'yes' },
				alternate: { term: 'literal', value: 'no' },
			},
		]
		for (const sample of samples) {
			expect(isTemplateExpression(sample)).toBe(true)
		}
	})

	it('rejects cyclic expressions, non-finite numbers, and excessive depth without throwing', () => {
		const cyclic: Record<string, unknown> = { term: 'unary', operator: 'not' }
		cyclic.value = cyclic
		expect(isTemplateExpression(cyclic)).toBe(false)
		expect(isTemplateExpression({ term: 'literal', value: Number.NaN })).toBe(false)

		let deep: TemplateExpression = { term: 'name', name: 'x' }
		for (let level = 0; level <= MAX_DEPTH + 2; level += 1) {
			deep = { term: 'unary', operator: 'not', value: deep }
		}
		expect(isTemplateExpression(deep)).toBe(false)
	})
})

describe('isTemplateNode and isTemplateDocument', () => {
	it('accepts compiled documents and embedded html or markdown leaves', () => {
		const compiled = compileTemplate(
			'{% set ns = namespace(v=0) %}{% macro f(x=1) %}{{ x }}{% endmacro %}{# note #}{% if ns.v == 0 %}{{ f() }}{% endif %}',
		)
		expect(isTemplateDocument(compiled)).toBe(true)
		expect(isTemplateNode(compiled)).toBe(true)

		const embedded: TemplateDocument = {
			syntax: 'document',
			children: [
				{ syntax: 'placeholder', name: 'user', raw: '{{user}}' },
				{
					syntax: 'html',
					document: { category: 'document', children: [{ category: 'text', value: 'hi' }] },
				},
				{
					syntax: 'markdown',
					document: {
						element: 'document',
						children: [{ element: 'paragraph', children: [{ element: 'text', value: 'hi' }] }],
					},
				},
			],
		}
		expect(isTemplateDocument(embedded)).toBe(true)
	})

	it('rejects nested document nodes, cycles, and trees exceeding MAX_DEPTH without throwing', () => {
		const nestedDoc = {
			syntax: 'document',
			children: [{ syntax: 'document', children: [] }],
		}
		expect(isTemplateDocument(nestedDoc)).toBe(false)

		const cyclic: Record<string, unknown> = {
			syntax: 'if',
			condition: { term: 'literal', value: true },
		}
		cyclic.body = [cyclic]
		expect(isTemplateNode(cyclic)).toBe(false)

		let deep: TemplateNode = { syntax: 'text', value: 'leaf' }
		for (let level = 0; level <= MAX_DEPTH + 2; level += 1) {
			deep = { syntax: 'if', condition: { term: 'literal', value: true }, body: [deep] }
		}
		expect(isTemplateNode(deep)).toBe(false)
		expect(isTemplateDocument({ syntax: 'text', value: 'not a doc' })).toBe(false)
	})
})

describe('isTemplatePlaceholder', () => {
	it('accepts minimal and full placeholder records', () => {
		expect(isTemplatePlaceholder({ name: 'city' })).toBe(true)
		expect(
			isTemplatePlaceholder({
				name: 'city',
				path: 'user.city',
				required: false,
				fallback: 'NYC',
				description: 'Target city',
			}),
		).toBe(true)
		expect(
			isTemplatePlaceholder({
				name: 'city',
				path: ['user', 'city'],
				required: true,
				fallback: { default: ['NYC', 1, true, null] },
			}),
		).toBe(true)
	})

	it('rejects empty names, empty paths, non-JSON fallbacks, extra keys, and own undefined fields', () => {
		expect(isTemplatePlaceholder(null)).toBe(false)
		expect(isTemplatePlaceholder([])).toBe(false)
		expect(isTemplatePlaceholder({})).toBe(false)
		expect(isTemplatePlaceholder({ name: '' })).toBe(false)
		expect(isTemplatePlaceholder({ name: 'city', path: '' })).toBe(false)
		expect(isTemplatePlaceholder({ name: 'city', path: [] })).toBe(false)
		expect(isTemplatePlaceholder({ name: 'city', path: ['user', ''] })).toBe(false)
		const sparsePath: unknown[] = ['user']
		sparsePath[2] = 'city'
		expect(isTemplatePlaceholder({ name: 'city', path: sparsePath })).toBe(false)
		expect(isTemplatePlaceholder({ name: 'city', required: 'yes' })).toBe(false)
		expect(isTemplatePlaceholder({ name: 'city', fallback: Number.NaN })).toBe(false)
		expect(isTemplatePlaceholder({ name: 'city', fallback: Number.POSITIVE_INFINITY })).toBe(false)
		expect(isTemplatePlaceholder({ name: 'city', fallback: () => 'x' })).toBe(false)
		expect(isTemplatePlaceholder({ name: 'city', fallback: new Map() })).toBe(false)
		expect(isTemplatePlaceholder({ name: 'city', fallback: undefined })).toBe(false)
		const cyclic: Record<string, unknown> = {}
		cyclic.self = cyclic
		expect(isTemplatePlaceholder({ name: 'city', fallback: cyclic })).toBe(false)
		expect(isTemplatePlaceholder({ name: 'city', extra: true })).toBe(false)
	})
})

describe('isTemplateDefinition', () => {
	it('accepts minimal and full template definition records', () => {
		expect(
			isTemplateDefinition({
				id: 'greeting',
				name: 'greeting',
				content: 'Hi {{name}}',
				placeholders: [],
			}),
		).toBe(true)
		expect(
			isTemplateDefinition({
				id: 'greeting',
				name: 'greeting',
				content: '',
				placeholders: [{ name: 'name', fallback: 'Ada' }],
				summary: 'A greeting',
				description: 'Greets someone by name',
				category: 'social',
				tags: ['greeting', 'demo'],
			}),
		).toBe(true)
	})

	it('rejects empty ids or names, invalid placeholders, extra keys, and own undefined fields', () => {
		expect(isTemplateDefinition(null)).toBe(false)
		expect(isTemplateDefinition([])).toBe(false)
		expect(
			isTemplateDefinition({ id: '', name: 'greeting', content: 'Hi', placeholders: [] }),
		).toBe(false)
		expect(
			isTemplateDefinition({ id: 'greeting', name: '', content: 'Hi', placeholders: [] }),
		).toBe(false)
		expect(
			isTemplateDefinition({ id: 'greeting', name: 'greeting', content: 123, placeholders: [] }),
		).toBe(false)
		expect(
			isTemplateDefinition({
				id: 'greeting',
				name: 'greeting',
				content: 'Hi',
				placeholders: [{ name: '' }],
			}),
		).toBe(false)
		expect(
			isTemplateDefinition({
				id: 'greeting',
				name: 'greeting',
				content: 'Hi',
				placeholders: [],
				tags: [1],
			}),
		).toBe(false)
		expect(
			isTemplateDefinition({
				id: 'greeting',
				name: 'greeting',
				content: 'Hi',
				placeholders: [],
				summary: undefined,
			}),
		).toBe(false)
		expect(
			isTemplateDefinition({
				id: 'greeting',
				name: 'greeting',
				content: 'Hi',
				placeholders: [],
				extra: true,
			}),
		).toBe(false)
	})
})
