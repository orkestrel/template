import type { TemplatePlaceholder } from '@src/core'
import {
	compileTemplate,
	isTemplateError,
	placeholderShape,
	sanitizeTemplateHTML,
	templateDefinitionShape,
	templatePlaceholderShape,
	templateToHTML,
	templateToMarkdown,
} from '@src/core'
import { createContract } from '@orkestrel/contract'
import { isElementNode, isTextNode, parseDocument, renderHTML, walkNodes } from '@orkestrel/html'
import {
	isCodeBlockNode,
	isCodeSpanNode,
	isHeadingNode,
	isImageNode,
	isLinkNode,
	isListNode,
	isParagraphNode,
	isTableNode,
	isTextRun,
	markdownToHTML,
	parseMarkdown,
	renderMarkdown,
	walkMarkdownNodes,
} from '@orkestrel/markdown'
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

describe('templatePlaceholderShape', () => {
	it('compiles a contract accepting valid placeholders and rejecting invalid ones', () => {
		const contract = createContract(templatePlaceholderShape)
		expect(contract.is({ name: 'city' })).toBe(true)
		expect(
			contract.is({
				name: 'city',
				path: ['user', 'city'],
				required: false,
				fallback: ['NYC'],
				description: 'City',
			}),
		).toBe(true)
		expect(contract.is({ name: '' })).toBe(false)
		expect(contract.is({ name: 'city', path: [] })).toBe(false)
		expect(contract.is({ name: 'city', path: [''] })).toBe(false)
		expect(contract.is({ name: 'city', fallback: Number.NaN })).toBe(false)
		expect(contract.is({ name: 'city', extra: true })).toBe(false)
	})
})

describe('templateDefinitionShape', () => {
	it('compiles a contract accepting valid definitions and rejecting invalid ones', () => {
		const contract = createContract(templateDefinitionShape)
		expect(
			contract.is({
				id: 'greeting',
				name: 'greeting',
				content: 'Hi {{name}}',
				placeholders: [{ name: 'name', fallback: 'Friend' }],
				tags: ['demo'],
			}),
		).toBe(true)
		expect(
			contract.is({
				id: '',
				name: 'greeting',
				content: 'Hi',
				placeholders: [],
			}),
		).toBe(false)
		expect(
			contract.is({
				id: 'greeting',
				name: 'greeting',
				content: 'Hi',
				placeholders: [{ name: 'name', fallback: Number.POSITIVE_INFINITY }],
			}),
		).toBe(false)
		expect(
			contract.is({
				id: 'greeting',
				name: 'greeting',
				content: 'Hi',
				placeholders: [],
				extra: true,
			}),
		).toBe(false)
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

	it('keeps dynamic scalar link syntax as a literal text leaf with zero link nodes', () => {
		const doc = templateToMarkdown('Hi {{ v }}', { v: '[x](javascript:alert(1))' })
		const nodes = Array.from(walkMarkdownNodes(doc))

		expect(nodes.some(isLinkNode)).toBe(false)
		expect(
			nodes.some((node) => isTextRun(node) && node.value === 'Hi [x](javascript:alert(1))'),
		).toBe(true)
	})

	it('keeps dynamic scalar block syntax as literal text with zero injected headings or lists', () => {
		const doc = templateToMarkdown('Hi {{ v }}', { v: '# Owned\n\n* list' })
		const nodes = Array.from(walkMarkdownNodes(doc))

		expect(nodes.some(isHeadingNode)).toBe(false)
		expect(nodes.some(isListNode)).toBe(false)
		expect(nodes.some((node) => isTextRun(node) && node.value === 'Hi # Owned  * list')).toBe(true)
	})

	it('sanitizes code block fence info strings and preserves code block body newlines across round-trips', () => {
		const injected = templateToMarkdown('```{{ lang }}\ncode\n```', {
			lang: 'js\n```\n[x](javascript:alert(1))\n```',
		})
		const reparsedInjected = parseMarkdown(renderMarkdown(injected))

		expect(reparsedInjected).toEqual(injected)
		expect(injected.children).toHaveLength(1)
		expect(
			injected.children[0] !== undefined && isCodeBlockNode(injected.children[0])
				? injected.children[0].lang
				: undefined,
		).toBe('js')
		expect(Array.from(walkMarkdownNodes(reparsedInjected)).some(isLinkNode)).toBe(false)

		const backtickLang = templateToMarkdown('```{{ lang }}\ncode\n```', { lang: 'ts`broken' })
		const reparsedBacktick = parseMarkdown(renderMarkdown(backtickLang))
		expect(reparsedBacktick).toEqual(backtickLang)
		expect(
			backtickLang.children[0] !== undefined && isCodeBlockNode(backtickLang.children[0])
				? backtickLang.children[0].lang
				: undefined,
		).toBe('ts')

		const multilineCode = templateToMarkdown('```{{ lang }}\n{{ code }}\n```', {
			lang: 'ts',
			code: 'line1\n```\nline2',
		})
		const reparsedCode = parseMarkdown(renderMarkdown(multilineCode))
		expect(reparsedCode).toEqual(multilineCode)
		expect(
			multilineCode.children[0] !== undefined && isCodeBlockNode(multilineCode.children[0])
				? multilineCode.children[0].code
				: undefined,
		).toBe('line1\n```\nline2')
	})

	it('keeps inline code spans single-line across blank-line fill values without link injection', () => {
		const doc = templateToMarkdown('User: `{{ v }}`', {
			v: 'x\n\n[click](javascript:alert(1))\n\n`',
		})
		const reparsed = parseMarkdown(renderMarkdown(doc))
		const nodes = Array.from(walkMarkdownNodes(reparsed))

		expect(reparsed).toEqual(doc)
		expect(nodes.filter(isCodeSpanNode)).toHaveLength(1)
		expect(nodes.some(isLinkNode)).toBe(false)
	})

	it('keeps paragraph, table cell, and heading dynamic fills single-line so round-trips inject zero tables, rows, or paragraphs', () => {
		const paragraphDoc = templateToMarkdown('Hi {{ v }}', {
			v: 'a\n\n| col |\n| --- |\n| cell |',
		})
		const reparsedParagraph = parseMarkdown(renderMarkdown(paragraphDoc))
		expect(reparsedParagraph).toEqual(paragraphDoc)
		expect(Array.from(walkMarkdownNodes(reparsedParagraph)).some(isTableNode)).toBe(false)

		const separateParaDoc = templateToMarkdown('Hi\n\n{{ v }}', { v: '| col |\n| --- |' })
		const reparsedSeparate = parseMarkdown(renderMarkdown(separateParaDoc))
		expect(reparsedSeparate).toEqual(separateParaDoc)
		expect(reparsedSeparate.children.every(isParagraphNode)).toBe(true)

		const tableDoc = templateToMarkdown('| h |\n| --- |\n| {{ v }} |', { v: 'row1\nrow2' })
		const reparsedTable = parseMarkdown(renderMarkdown(tableDoc))
		expect(reparsedTable).toEqual(tableDoc)
		expect(
			reparsedTable.children[0] !== undefined && isTableNode(reparsedTable.children[0])
				? reparsedTable.children[0].rows
				: [],
		).toHaveLength(1)

		const headingDoc = templateToMarkdown('# {{ v }}', { v: 'Title\nSubtitle' })
		const reparsedHeading = parseMarkdown(renderMarkdown(headingDoc))
		expect(reparsedHeading).toEqual(headingDoc)
		expect(reparsedHeading.children).toHaveLength(1)
		expect(
			reparsedHeading.children[0] !== undefined && isHeadingNode(reparsedHeading.children[0]),
		).toBe(true)
	})

	it('strips javascript links from embedded MarkdownNode fill values while keeping label text', () => {
		const doc = templateToMarkdown('Hi {{ m }}', {
			m: parseMarkdown('[x](javascript:alert(1))'),
		})
		const nodes = Array.from(walkMarkdownNodes(doc))

		expect(nodes.some((node) => isLinkNode(node) && node.href.includes('javascript:'))).toBe(false)
		expect(nodes.some(isLinkNode)).toBe(false)
		expect(nodes.some((node) => isTextRun(node) && node.value === 'x')).toBe(true)
	})

	it('drops embedded MarkdownNode images with unsafe src schemes', () => {
		const doc = templateToMarkdown('Hi {{ m }}', {
			m: parseMarkdown('![alt](javascript:alert(1))'),
		})
		const nodes = Array.from(walkMarkdownNodes(doc))

		expect(nodes.some(isImageNode)).toBe(false)
	})

	it('unwraps template-authored links whose dynamic href resolves to an unsafe scheme', () => {
		const doc = templateToMarkdown('[click]({{ url }})', { url: 'javascript:alert(1)' })
		const nodes = Array.from(walkMarkdownNodes(doc))

		expect(nodes.some(isLinkNode)).toBe(false)
		expect(nodes.some((node) => isTextRun(node) && node.value === 'click')).toBe(true)
	})

	it('preserves template-authored heading syntax around dynamic fill scalars', () => {
		const doc = templateToMarkdown('# Hello {{ name }}', { name: 'Ada' })
		const first = doc.children[0]

		expect(first !== undefined && isHeadingNode(first) ? first.level : undefined).toBe(1)
		expect(renderMarkdown(doc)).toBe('# Hello Ada')
	})

	it('keeps raw HTML text in dynamic scalars escaped when projected through markdownToHTML', () => {
		const markdown = templateToMarkdown('Report for {{ user }}', {
			user: '<img src=x onerror=alert(1)>',
		})
		const html = markdownToHTML(markdown)
		const htmlNodes = Array.from(walkNodes(html))

		expect(htmlNodes.some((node) => isElementNode(node) && node.name === 'img')).toBe(false)
		expect(
			htmlNodes.some(
				(node) => isTextNode(node) && node.value === 'Report for <img src=x onerror=alert(1)>',
			),
		).toBe(true)
		expect(renderHTML(html)).toContain('&lt;img src=x onerror=alert(1)&gt;')
	})

	it('avoids sentinel collisions when template text and fill values contain PUA marker characters', () => {
		const doc = templateToMarkdown('Prefix \uE000\uE0010\uE003 {{ v }}', {
			v: '\uE000\uE0010\uE003\uE000\uE002\uE0010\uE003',
		})
		const nodes = Array.from(walkMarkdownNodes(doc))

		expect(
			nodes.some(
				(node) =>
					isTextRun(node) &&
					node.value === 'Prefix \uE000\uE0010\uE003 \uE000\uE0010\uE003\uE000\uE002\uE0010\uE003',
			),
		).toBe(true)
	})

	it('throws INVALID when given an invalid document object', () => {
		const bad = JSON.parse('{"syntax":"wrong"}')
		const error = captureError(() => templateToMarkdown(bad))

		expect(isTemplateError(error) && error.code === 'INVALID').toBe(true)
	})
})
