import {
	compilePlainTemplate,
	compileTemplate,
	compileTemplateProvenance,
	isTemplateError,
} from '@src/core'
import { MAX_DEPTH } from '@orkestrel/html'
import { captureError } from '@orkestrel/test'
import { describe, expect, it } from 'vitest'

describe('compileTemplate and compileTemplateProvenance', () => {
	it('records exact UTF-16 spans over CRLF source for every node', () => {
		const source = 'Hi\r\n{{ name }}\r\n{# note #}'
		const [document, spans] = compileTemplateProvenance(source)
		expect(spans.get(document)).toEqual({ start: 0, end: source.length })
		const outputNode = document.children.find((node) => node.syntax === 'output')
		expect(outputNode).toBeDefined()
		const outputSpan = outputNode === undefined ? undefined : spans.get(outputNode)
		expect(outputSpan).toBeDefined()
		expect(outputSpan === undefined ? '' : source.slice(outputSpan.start, outputSpan.end)).toBe(
			'{{ name }}',
		)
	})

	it('compiles all ten Qwen3.5 Jinja constructs cleanly', () => {
		const source = [
			'{%- set ns = namespace(count=0, flag=true) %}',
			'{%- macro show(value, prefix="v:") %}{{ prefix }}{{ value }}{% endmacro %}',
			'{%- for k, v in items|items %}',
			'  {%- set ns.count = ns.count + 1 %}',
			'  {{- show(v) | string | safe }}',
			'{%- endfor %}',
			'{%- for m in messages[::-1] %}',
			'  {{- (messages|length - 1) - loop.index0 }}',
			'  {%- if m is mapping and m is iterable and m is not sequence and m is not undefined and flag is true and other is false %}',
			'    {{- m.content.split("</think>")[0].rstrip("\\n").split("<think>")[-1].lstrip("\\n") }}',
			'    {{- m | tojson }}',
			'    {{- loop.previtem.role if loop.previtem is defined else "" }}',
			'    {{- loop.nextitem.role if loop.nextitem is defined else "" }}',
			'  {%- endif %}',
			'{%- endfor %}',
		].join('\n')
		const document = compileTemplate(source)
		expect(document.syntax).toBe('document')
		expect(document.children.some((node) => node.syntax === 'macro')).toBe(true)
		expect(document.children.some((node) => node.syntax === 'for')).toBe(true)
	})

	it('refuses nesting deeper than MAX_DEPTH with FORMAT and context.limit', () => {
		const source = `${'{% if x %}'.repeat(MAX_DEPTH + 1)}a${'{% endif %}'.repeat(MAX_DEPTH + 1)}`
		const error = captureError(() => compileTemplate(source))
		expect(isTemplateError(error) && error.code === 'FORMAT').toBe(true)
		expect(isTemplateError(error) ? error.context?.limit : undefined).toBe(MAX_DEPTH)
	})

	it('refuses unadmitted operators, tags, loop members, and syntax errors with FORMAT', () => {
		const cases: readonly string[] = [
			'{{ 2 * 3 }}',
			'{% include "a.j2" %}',
			'{{ loop.revindex }}',
			'{% break %}',
			'{% macro f(a=1, b) %}{% endmacro %}',
			'{{ f(a=1, 2) }}',
			'{{ a[] }}',
			'{{ a[1, 2] }}',
			'{{ x is defined is true }}',
			'{% if x %}',
		]
		for (const sample of cases) {
			const error = captureError(() => compileTemplate(sample))
			expect(isTemplateError(error) && error.code === 'FORMAT').toBe(true)
		}
	})
})

describe('compilePlainTemplate', () => {
	it('compiles text, placeholders, and escaped braces with exact spans', () => {
		const source = 'literal \\{{ Hi {{ name }}!'
		const [document, spans] = compilePlainTemplate(source)
		expect(document.children).toEqual([
			{ syntax: 'text', value: 'literal {{ Hi ' },
			{ syntax: 'placeholder', name: 'name', raw: '{{ name }}' },
			{ syntax: 'text', value: '!' },
		])
		const placeholder = document.children[1]
		expect(placeholder).toBeDefined()
		const span = placeholder === undefined ? undefined : spans.get(placeholder)
		expect(span === undefined ? '' : source.slice(span.start, span.end)).toBe('{{ name }}')
	})
})
