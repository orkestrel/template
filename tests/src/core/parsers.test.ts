import { compileTemplate, isTemplateDocument, parseTemplate } from '@src/core'
import { describe, expect, it } from 'vitest'

describe('parseTemplate', () => {
	it('parses valid Jinja source into a guard-valid TemplateDocument', () => {
		const document = parseTemplate('{% for x in items %}{{ x }}{% endfor %}')
		expect(document).toBeDefined()
		expect(isTemplateDocument(document)).toBe(true)
	})

	it('accepts an already-valid TemplateDocument without rejecting it', () => {
		const compiled = compileTemplate('Hi {{ name }}')
		expect(parseTemplate(compiled)).toBe(compiled)
	})

	it('returns undefined without throwing on malformed syntax, unadmitted features, or non-strings', () => {
		expect(parseTemplate('{% if unclosed %}')).toBeUndefined()
		expect(parseTemplate('{{ 1 * 2 }}')).toBeUndefined()
		expect(parseTemplate(42)).toBeUndefined()
		expect(parseTemplate(null)).toBeUndefined()
		expect(parseTemplate({ syntax: 'bogus' })).toBeUndefined()
	})
})
