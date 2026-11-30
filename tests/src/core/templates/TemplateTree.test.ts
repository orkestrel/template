import type { TemplateOutputNode } from '@src/core'
import { compileTemplate, isTemplateError, TemplateTree } from '@src/core'
import { captureError } from '@orkestrel/test'
import { describe, expect, it } from 'vitest'

describe('TemplateTree construction and provenance', () => {
	it('compiles source text and exposes node spans', () => {
		const source = 'Hello {{ name }}!'
		const tree = new TemplateTree({ source })
		const output = tree.find((node): node is TemplateOutputNode => node.syntax === 'output')
		expect(output).toBeDefined()
		const span = output === undefined ? undefined : tree.span(output)
		expect(span === undefined ? '' : source.slice(span.start, span.end)).toBe('{{ name }}')
		expect(tree.span(tree.document)).toEqual({ start: 0, end: source.length })
	})

	it('adopts a validated TemplateDocument and refuses invalid options with INVALID', () => {
		const document = compileTemplate('Hi {{ name }}')
		const tree = new TemplateTree({ document })
		expect(tree.document).toBe(document)
		expect(tree.span(document)).toBeUndefined()

		const badDocument = captureError(
			() =>
				new TemplateTree({
					document: { syntax: 'document', children: [{ syntax: 'text', value: 'x' }] },
				}),
		)
		expect(badDocument).toBeUndefined()

		const malformed = captureError(() => new TemplateTree({ source: '' }))
		expect(malformed).toBeUndefined()
	})

	it('throws INVALID when options omit valid source or document', () => {
		const error = captureError(
			() => new TemplateTree({ document: JSON.parse('{"syntax":"bogus"}') }),
		)
		expect(isTemplateError(error) && error.code === 'INVALID').toBe(true)
	})
})

describe('TemplateTree traversal, queries, map, fold, stream, evaluate, and render', () => {
	it('walks, finds, filters, and reduces depth-first in pre-order', () => {
		const tree = new TemplateTree({ source: '{% if ok %}A{{ x }}{% endif %}' })
		const syntaxes = Array.from(tree.walk(), (node) => node.syntax)
		expect(syntaxes).toEqual(['document', 'if', 'text', 'output'])
		expect(tree.filter((node) => node.syntax === 'text')).toHaveLength(1)
		expect(tree.reduce((count) => count + 1, 0)).toBe(4)
	})

	it('maps bottom-up copy-on-write while preserving provenance spans', () => {
		const source = 'hello {{ name }}'
		const tree = new TemplateTree({ source })
		const identity = tree.map((node) => node)
		expect(identity.document).toBe(tree.document)

		const upper = tree.map((node) =>
			node.syntax === 'text' ? { syntax: 'text', value: node.value.toUpperCase() } : node,
		)
		expect(upper.evaluate({ name: 'Ada' })).toBe('HELLO Ada')
		const textNode = upper.find((node) => node.syntax === 'text')
		expect(textNode).toBeDefined()
		const span = textNode === undefined ? undefined : upper.span(textNode)
		expect(span).toEqual({ start: 0, end: 6 })
	})

	it('folds through a total handler map and streams top-level children', async () => {
		const tree = new TemplateTree({ source: 'Hi {{ name }}!' })
		expect(
			tree.fold({
				document: (_, children) => children.reduce((a, b) => a + b, 1),
				text: () => 1,
				placeholder: () => 1,
				output: () => 1,
				if: (_, children) => children.reduce((a, b) => a + b, 1),
				for: (_, children) => children.reduce((a, b) => a + b, 1),
				set: () => 1,
				macro: (_, children) => children.reduce((a, b) => a + b, 1),
				control: () => 1,
				comment: () => 1,
				html: () => 1,
				markdown: () => 1,
			}),
		).toBe(4)

		const streamed = await Array.fromAsync(tree.stream())
		expect(streamed).toEqual(tree.document.children)
	})

	it('renders canonical source that round-trips back to an equal document', () => {
		const tree = new TemplateTree({
			source: '{% if flag %}Hi {{ name | trim }}{% else %}Bye{% endif %}',
		})
		const rendered = tree.render()
		const reparsed = new TemplateTree({ source: rendered })
		expect(reparsed.document).toEqual(tree.document)
		expect(reparsed.render()).toBe(rendered)
	})
})
