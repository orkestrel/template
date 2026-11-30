import {
	compileTemplate,
	createTemplateTree,
	evaluateTemplate,
	isTemplateError,
	renderTemplate,
	templateToHTML,
	templateToMarkdown,
} from '@src/core'
import { parseDocument, renderHTML } from '@orkestrel/html'
import { parseMarkdown, renderMarkdown } from '@orkestrel/markdown'
import { captureError } from '@orkestrel/test'
import { describe, expect, it } from 'vitest'

// End-to-end integration proofs for chat templates (Qwen3.5-style + SmolLM2-style),
// canonical AST round-trips, and safe cross-package HTML/Markdown projections.

const QWEN35_CHAT_TEMPLATE = [
	'{%- macro render_content(content, do_vision_count, is_system_content=false) -%}',
	'{%- if content is string -%}',
	'{{- content }}',
	'{%- elif content is iterable and content is not mapping -%}',
	'{%- for item in content -%}',
	'{%- if item.type == "image" -%}',
	'{%- if do_vision_count -%}{%- set image_count.value = image_count.value + 1 -%}{%- endif -%}',
	'{%- if add_vision_id -%}Picture {{ image_count.value }}: {% endif -%}<|vision_start|><|image_pad|><|vision_end|>',
	'{%- elif item.type == "video" -%}',
	'{%- if do_vision_count -%}{%- set video_count.value = video_count.value + 1 -%}{%- endif -%}',
	'{%- if add_vision_id -%}Video {{ video_count.value }}: {% endif -%}<|vision_start|><|video_pad|><|vision_end|>',
	'{%- elif item.type == "text" -%}',
	'{{- item.text }}',
	'{%- endif -%}',
	'{%- endfor -%}',
	'{%- endif -%}',
	'{%- endmacro -%}',
	'{%- set image_count = namespace(value=0) -%}',
	'{%- set video_count = namespace(value=0) -%}',
	'{%- if tools -%}',
	'<|im_start|>system\n',
	'{% if messages[0].role == "system" -%}',
	'{{- render_content(messages[0].content, false, true) }}\n\n',
	'{% endif -%}',
	'# Tools\n<tools>\n',
	'{% for tool in tools -%}',
	'{{- tool | tojson }}\n',
	'{% endfor -%}',
	'</tools><|im_end|>\n',
	'{% elif messages[0].role == "system" -%}',
	'<|im_start|>system\n{{- render_content(messages[0].content, false, true) }}<|im_end|>\n',
	'{% endif -%}',
	'{% set ns = namespace(multi_step_tool=true, last_query_index=messages|length - 1) -%}',
	'{% for message in messages[::-1] -%}',
	'{% set index = (messages|length - 1) - loop.index0 -%}',
	'{% if ns.multi_step_tool and message.role == "user" and message.content is string and not(message.content.startswith("<tool_response>") and message.content.endswith("</tool_response>")) -%}',
	'{% set ns.multi_step_tool = false -%}',
	'{% set ns.last_query_index = index -%}',
	'{% endif -%}',
	'{% endfor -%}',
	'{% for message in messages -%}',
	'{% if message.role == "user" or (message.role == "system" and not loop.first) -%}',
	'<|im_start|>{{ message.role }}\n{{ render_content(message.content, true) }}<|im_end|>\n',
	'{% elif message.role == "assistant" -%}',
	'{% set content = "" -%}',
	'{% set reasoning = "" -%}',
	'{% if message.content is string -%}',
	'{% set content = message.content -%}',
	'{% endif -%}',
	'{% if message.reasoning_content is defined and message.reasoning_content is string -%}',
	'{% set reasoning = message.reasoning_content -%}',
	'{% elif "</think>" in content -%}',
	'{% set reasoning = content.split("</think>")[0].rstrip("\n").split("<think>")[-1].lstrip("\n") -%}',
	'{% set content = content.split("</think>")[-1].lstrip("\n") -%}',
	'{% endif -%}',
	'<|im_start|>assistant\n',
	'{% if loop.index0 > ns.last_query_index and reasoning -%}',
	'<think>\n{{ reasoning.strip("\n") }}\n</think>\n\n{{ content.lstrip("\n") }}',
	'{% else -%}',
	'{{- content.lstrip("\n") }}',
	'{% endif -%}',
	'{% if message.tool_calls -%}',
	'{% for tc in message.tool_calls -%}',
	'\n<tool_call>\n<function={{ tc.function.name }}>\n',
	'{% if tc.function.arguments is mapping -%}',
	'{% for k, v in tc.function.arguments | items -%}',
	'<parameter={{ k }}>\n{% if v is string %}{{ v }}{% else %}{{ v | tojson }}{% endif %}{{ "\n" }}</parameter>\n',
	'{% endfor -%}',
	'{% endif -%}',
	'</function>\n</tool_call>',
	'{% endfor -%}',
	'{% endif -%}',
	'<|im_end|>\n',
	'{% elif message.role == "tool" -%}',
	'{% if loop.first or loop.previtem.role != "tool" %}<|im_start|>user{% endif %}',
	'{{ "\n" }}<tool_response>\n{{ render_content(message.content, true) }}\n</tool_response>',
	'{% if loop.last or loop.nextitem.role != "tool" %}<|im_end|>\n{% endif %}',
	'{% elif message.role != "system" -%}',
	'{{- raise_exception("Unexpected message role") }}',
	'{% endif -%}',
	'{% endfor -%}',
	'{% if add_generation_prompt -%}',
	'<|im_start|>assistant\n',
	'{% if enable_thinking is defined and enable_thinking is false -%}<think>\n\n</think>\n\n{% else -%}<think>\n{% endif -%}',
	'{% endif -%}',
].join('')

describe('integration — Qwen3.5 chat template', () => {
	it('renders tools, multimodal vision ids, tool_calls, grouped tool responses, and thinking toggle', () => {
		const tree = createTemplateTree({ source: QWEN35_CHAT_TEMPLATE })
		const context = {
			add_generation_prompt: true,
			add_vision_id: true,
			enable_thinking: false,
			tools: [
				{
					type: 'function',
					function: { name: 'lookup', parameters: { type: 'object', required: ['q'] } },
				},
			],
			messages: [
				{ role: 'system', content: 'Be terse.' },
				{
					role: 'user',
					content: [{ type: 'image' }, { type: 'video' }, { type: 'text', text: 'Inspect both.' }],
				},
				{ role: 'user', content: 'Check status.' },
				{
					role: 'assistant',
					content: '<think>\nchecking\n</think>\nCalling lookup.',
					tool_calls: [{ function: { name: 'lookup', arguments: { q: 'status', limit: 3 } } }],
				},
				{ role: 'tool', content: 'ok-1' },
				{ role: 'tool', content: 'ok-2' },
			],
		}

		const output = tree.evaluate(context)

		expect(output).toContain('# Tools\n<tools>\n{"type": "function", "function": {"name": "lookup"')
		expect(output).toContain(
			'Picture 1: <|vision_start|><|image_pad|><|vision_end|>Video 1: <|vision_start|><|video_pad|><|vision_end|>Inspect both.',
		)
		expect(output).toContain('<think>\nchecking\n</think>\n\nCalling lookup.')
		expect(output).toContain(
			'<tool_call>\n<function=lookup>\n<parameter=q>\nstatus\n</parameter>\n<parameter=limit>\n3\n</parameter>\n</function>\n</tool_call>',
		)
		expect(output).toContain(
			'<|im_start|>user\n<tool_response>\nok-1\n</tool_response>\n<tool_response>\nok-2\n</tool_response><|im_end|>\n',
		)
		expect(output.endsWith('<|im_start|>assistant\n<think>\n\n</think>\n\n')).toBe(true)
	})

	it('raises RAISE on an unexpected message role', () => {
		const doc = compileTemplate(QWEN35_CHAT_TEMPLATE)
		const error = captureError(() =>
			evaluateTemplate(doc, {
				messages: [{ role: 'unknown', content: 'hi' }],
			}),
		)

		expect(isTemplateError(error) && error.code === 'RAISE').toBe(true)
	})

	it('round-trips the full Qwen3.5 chat template AST through renderTemplate and compileTemplate', () => {
		const first = compileTemplate(QWEN35_CHAT_TEMPLATE)
		const rendered = renderTemplate(first)
		const second = compileTemplate(rendered)

		expect(second).toEqual(first)
	})
})

describe('integration — HTML and Markdown safe pipeline', () => {
	it('projects mixed plain strings, untrusted HTML, and Markdown safely into both targets', () => {
		const source = 'Report for {{ user }}: {{ badge }} — {{ note }}'
		const values = {
			user: '<img src=x onerror=alert(1)>',
			badge: parseDocument('<strong>verified</strong><script>evil()</script>'),
			note: parseMarkdown('See *summary*'),
		}

		const html = renderHTML(templateToHTML(source, values))
		const markdown = renderMarkdown(templateToMarkdown(source, values))

		expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;')
		expect(html).toContain('<strong>verified</strong>')
		expect(html).toContain('<em>summary</em>')
		expect(html).not.toContain('<script')
		expect(markdown).toContain('verified')
		expect(markdown).not.toContain('evil()')
	})
})
