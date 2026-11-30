import type { TemplatePlaceholder } from '@src/core'
import {
	compileTemplate,
	isTemplateError,
	placeholderShape,
	sanitizeTemplateHTML,
	templateToHTML,
	templateToMarkdown,
} from '@src/core'
import { createContract } from '@orkestrel/contract'
import { isTextNode, parseDocument, renderHTML } from '@orkestrel/html'
import { parseMarkdown, renderMarkdown } from '@orkestrel/markdown'
import { captureError } from '@orkestrel/test'
import { describe, expect, it } from 'vitest'

// The template shape and projection leaves — `placeholderShape`, HTML
// sanitization, and safe projections into `@orkestrel/html` and
// `@orkestrel/markdown`.

describe('placeholderShape', () => {
	it('builds a contract shape where required placeholders are required and optional ones are not', () => {
		const placeholders: readonly TemplatePlaceholder[] = [
			{ name: 'city', description: 'The city' },
			{ name: 'nickname', required: false },
		]
		const contract = createContract(placeholderShape(placeholders))
		expect(contract.schema.required).toContain('city')
		expect(contract.schema.required ?? []).not.toContain('nickname')
		expect(contract.schema.properties?.city?.description).toBe('The city')
	})

	it('builds an empty object shape for no placeholders', () => {
		const contract = createContract(placeholderShape([]))
		expect(contract.schema.required ?? []).toEqual([])
	})
})

describe('sanitizeTemplateHTML', () => {
	it('strips unsafe scripts, event handlers, and javascript urls from html nodes', () => {
		const dirty = parseDocument(
			'<div><script>alert(1)</script><a href="javascript:alert(1)" onclick="evil()">click</a><em>ok</em></div>',
		)
		const clean = sanitizeTemplateHTML(dirty)
		const rendered = renderHTML(clean)

		expect(rendered).not.toContain('<script')
		expect(rendered).not.toContain('javascript:')
		expect(rendered).not.toContain('onclick')
		expect(rendered).toContain('<em>ok</em>')
		expect(rendered).toContain('click')
	})

	it('wraps a single html element into a sanitized HTMLDocument', () => {
		const parsed = parseDocument('<strong onclick="x()">bold</strong>')
		const first = parsed.children[0]
		expect(first).toBeDefined()
		const clean = first !== undefined ? sanitizeTemplateHTML(first) : parseDocument('')
		const rendered = renderHTML(clean)

		expect(rendered).toBe('<strong>bold</strong>')
	})

	it('preserves safe https links when sanitizing', () => {
		const safe = parseDocument('<a href="https://example.com">link</a>')
		expect(renderHTML(sanitizeTemplateHTML(safe))).toContain('href="https://example.com"')
	})
})

describe('templateToHTML', () => {
	it('projects plain template text and filled string values strictly as escaped TextNodes', () => {
		const html = templateToHTML('Hello {{ name }}!', { name: '<script>alert(1)</script>' })
		const rendered = renderHTML(html)

		expect(rendered).toBe('Hello &lt;script&gt;alert(1)&lt;/script&gt;!')
		expect(html.children.every((node) => isTextNode(node))).toBe(true)
	})

	it('sanitizes embedded HTMLNode fill values through the safe html floor', () => {
		const snippet = parseDocument('<b>Ada</b><script>alert(1)</script><img src="javascript:bad">')
		const html = templateToHTML('User: {{ badge }}', { badge: snippet })
		const rendered = renderHTML(html)

		expect(rendered).toContain('User: ')
		expect(rendered).toContain('<b>Ada</b>')
		expect(rendered).not.toContain('<script')
		expect(rendered).not.toContain('javascript:')
	})

	it('projects embedded MarkdownNode fill values cleanly into HTML', () => {
		const note = parseMarkdown('Hello **world**')
		const html = templateToHTML('Note: {{ note }}', { note })
		const rendered = renderHTML(html)

		expect(rendered).toContain('Note: ')
		expect(rendered).toContain('<strong>world</strong>')
	})

	it('accepts an already-compiled TemplateDocument directly', () => {
		const document = compileTemplate('{% for x in items %}[{{ x }}]{% endfor %}')
		const html = templateToHTML(document, { items: ['<a>', 'b'] })

		expect(renderHTML(html)).toBe('[&lt;a&gt;][b]')
	})

	it('throws INVALID when given an invalid document object', () => {
		const bad = JSON.parse('{"syntax":"wrong"}')
		const error = captureError(() => templateToHTML(bad))

		expect(isTemplateError(error) && error.code === 'INVALID').toBe(true)
	})
})

describe('templateToMarkdown', () => {
	it('parses evaluated markdown text into a MarkdownDocument', () => {
		const doc = templateToMarkdown('# {{ title }}\n\n- {{ item }}', {
			title: 'Report',
			item: 'Done',
		})

		expect(doc.element).toBe('document')
		expect(renderMarkdown(doc)).toContain('# Report')
		expect(renderMarkdown(doc)).toContain('Done')
	})

	it('splices MarkdownNode and sanitized HTMLNode values into the markdown AST', () => {
		const badge = parseDocument('<em>urgent</em><script>alert(1)</script>')
		const section = parseMarkdown('## Details\n\nAll green.')
		const doc = templateToMarkdown('Status: {{ badge }}\n\n{{ section }}', { badge, section })
		const rendered = renderMarkdown(doc)

		expect(rendered).toContain('urgent')
		expect(rendered).not.toContain('alert(1)')
		expect(rendered).toContain('## Details')
		expect(rendered).toContain('All green.')
	})

	it('accepts an already-compiled TemplateDocument directly', () => {
		const document = compileTemplate('Hello **{{ name }}**')
		const doc = templateToMarkdown(document, { name: 'Ada' })

		expect(renderMarkdown(doc)).toContain('**Ada**')
	})

	it('throws INVALID when given an invalid document object', () => {
		const bad = JSON.parse('{"syntax":"wrong"}')
		const error = captureError(() => templateToMarkdown(bad))

		expect(isTemplateError(error) && error.code === 'INVALID').toBe(true)
	})
})
