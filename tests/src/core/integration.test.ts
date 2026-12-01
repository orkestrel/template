import { fileURLToPath } from 'node:url'
import {
	compileTemplate,
	createTemplateTree,
	evaluateTemplate,
	isTemplateError,
	renderTemplate,
	templateToHTML,
	templateToMarkdown,
} from '@src/core'
import { isElementNode, isTextNode, parseDocument, renderHTML, walkNodes } from '@orkestrel/html'
import {
	isCodeBlockNode,
	isCodeSpanNode,
	isHeadingNode,
	isLinkNode,
	isParagraphNode,
	isTableNode,
	markdownToHTML,
	parseMarkdown,
	renderMarkdown,
	walkMarkdownNodes,
} from '@orkestrel/markdown'
import {
	captureError,
	collectMatrixOwed,
	filterMatrixDistinct,
	scanMatrix,
	scanMatrixCases,
	scanMatrixConflicts,
	scanMatrixIdle,
	scanMatrixSilent,
	scanMatrixSpoken,
	scanMatrixTransitions,
	scanMatrixUnlisted,
} from '@orkestrel/test'
import { readMatrix } from '@orkestrel/test/server'
import { describe, expect, it } from 'vitest'
import {
	cloneMatrixCaseWithObserved,
	cloneMatrixWithConflictingRow,
	cloneMatrixWithDroppedRow,
	cloneMatrixWithSpokenWhy,
	cloneMatrixWithTransitionTarget,
	collectManagerTransitionCases,
	collectTemplateFillCases,
	collectTemplateMatrixCases,
	TEMPLATE_FILL_DECLARED,
	TEMPLATE_FILL_FALLBACKS,
	TEMPLATE_FILL_REQUIRED,
	TEMPLATE_FILL_VALUES,
	TEMPLATE_MANAGER_EVENTS,
	TEMPLATE_MANAGER_GUARDS,
	TEMPLATE_MANAGER_STATES,
	TEMPLATE_MISSING_POLICIES,
	TEMPLATE_SPOKEN_RULES,
	TEMPLATE_SURFACES,
} from '../../setupServer.js'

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

const SMOLLM2_CHAT_TEMPLATE =
	"{% for message in messages %}{% if loop.first and messages[0]['role'] != 'system' %}{{ '<|im_start|>system\nYou are a helpful AI assistant named SmolLM, trained by Hugging Face<|im_end|>\n' }}{% endif %}{{'<|im_start|>' + message['role'] + '\n' + message['content'] + '<|im_end|>' + '\n'}}{% endfor %}{% if add_generation_prompt %}{{ '<|im_start|>assistant\n' }}{% endif %}"

const SYNTH_10FEAT_TEMPLATE = [
	'{%- macro format_pair(label, item, prefix="item") -%}',
	'{{- prefix ~ ":" ~ label ~ "=" ~ item.strip() -}}',
	'{%- endmacro -%}',
	'{%- set state = namespace(count=0) -%}',
	'{%- if tools is defined and tools -%}',
	'TOOLS:\n',
	'{%- for tool in tools -%}',
	'{{- tool | tojson }}\n',
	'{%- endfor -%}',
	'{%- endif -%}',
	'{%- for msg in messages[::-1] -%}',
	'{%- if msg.content is string and "secret" not in msg.content -%}',
	'{%- set state.count = state.count + 1 -%}',
	'{%- endif -%}',
	'{%- endfor -%}',
	'COUNT={{ state.count }}\n',
	'{%- for msg in messages -%}',
	'{%- if msg.role == "user" -%}',
	'{{ loop.index0 }}/{{ loop.length }}:{{ format_pair(msg.role, msg.content.lstrip("-").rstrip("!"), prefix="U") }}|first={{ loop.first }}|last={{ loop.last }}{% if not loop.first %}|prev={{ loop.previtem.role }}{% endif %}{% if not loop.last %}|next={{ loop.nextitem.role }}{% endif %}\n',
	'{%- elif msg.role == "assistant" -%}',
	'{{ msg.content.split("|")[0] }}\n',
	'{%- if msg.tool_calls is defined and msg.tool_calls -%}',
	'{%- for tc in msg.tool_calls -%}',
	'{%- if tc.function.arguments is mapping -%}',
	'{%- for k, v in tc.function.arguments | items -%}',
	'ARG:{{ k }}={{ v if v is string else v | tojson }}\n',
	'{%- endfor -%}',
	'{%- endif -%}',
	'{%- endfor -%}',
	'{%- endif -%}',
	'{%- endif -%}',
	'{%- endfor -%}',
	'{%- if add_generation_prompt -%}GEN{%- endif -%}',
].join('')

const C3_GOLDEN_TEMPLATES: Readonly<Record<string, string>> = Object.freeze({
	smollm2: SMOLLM2_CHAT_TEMPLATE,
	qwen35: QWEN35_CHAT_TEMPLATE,
	'synth-10feat': SYNTH_10FEAT_TEMPLATE,
})

const C3_GOLDEN_VECTORS = Object.freeze([
	{
		id: 'smollm2-1',
		templateName: 'smollm2',
		context: {
			messages: [{ role: 'user', content: 'Summarize status.' }],
			add_generation_prompt: true,
		},
		expected:
			'<|im_start|>system\nYou are a helpful AI assistant named SmolLM, trained by Hugging Face<|im_end|>\n<|im_start|>user\nSummarize status.<|im_end|>\n<|im_start|>assistant\n',
	},
	{
		id: 'smollm2-2',
		templateName: 'smollm2',
		context: {
			messages: [
				{ role: 'system', content: 'Be brief.' },
				{ role: 'user', content: 'Ping' },
				{ role: 'assistant', content: 'Pong' },
				{ role: 'user', content: 'Again' },
			],
			add_generation_prompt: true,
		},
		expected:
			'<|im_start|>system\nBe brief.<|im_end|>\n<|im_start|>user\nPing<|im_end|>\n<|im_start|>assistant\nPong<|im_end|>\n<|im_start|>user\nAgain<|im_end|>\n<|im_start|>assistant\n',
	},
	{
		id: 'smollm2-3',
		templateName: 'smollm2',
		context: {
			messages: [
				{ role: 'system', content: 'Be brief.' },
				{ role: 'user', content: 'Done.' },
			],
			add_generation_prompt: false,
		},
		expected: '<|im_start|>system\nBe brief.<|im_end|>\n<|im_start|>user\nDone.<|im_end|>\n',
	},
	{
		id: 'qwen35-1',
		templateName: 'qwen35',
		context: {
			messages: [
				{ role: 'system', content: 'Be terse.' },
				{ role: 'user', content: 'Hello.' },
			],
			add_generation_prompt: true,
			enable_thinking: false,
		},
		expected:
			'<|im_start|>systemBe terse.<|im_end|>\n<|im_start|>user\nHello.<|im_end|>\n<|im_start|>assistant\n<think>\n\n</think>\n\n',
	},
	{
		id: 'qwen35-2',
		templateName: 'qwen35',
		context: {
			messages: [{ role: 'user', content: 'Think step by step.' }],
			add_generation_prompt: true,
			enable_thinking: true,
		},
		expected: '<|im_start|>user\nThink step by step.<|im_end|>\n<|im_start|>assistant\n<think>\n',
	},
	{
		id: 'qwen35-3',
		templateName: 'qwen35',
		context: {
			messages: [
				{ role: 'system', content: 'Use tools.' },
				{ role: 'user', content: 'Check status.' },
				{
					role: 'assistant',
					content: '',
					tool_calls: [{ function: { name: 'lookup', arguments: { q: 'status', limit: 3 } } }],
				},
				{ role: 'tool', content: 'ok-1' },
				{ role: 'tool', content: 'ok-2' },
			],
			tools: [
				{
					type: 'function',
					function: {
						name: 'lookup',
						description: 'Look up status',
						parameters: { type: 'object', required: ['q'] },
					},
				},
			],
			add_generation_prompt: true,
			enable_thinking: false,
		},
		expected:
			'<|im_start|>system\nUse tools.\n\n# Tools\n<tools>\n{"type": "function", "function": {"name": "lookup", "description": "Look up status", "parameters": {"type": "object", "required": ["q"]}}}\n</tools><|im_end|>\n<|im_start|>user\nCheck status.<|im_end|>\n<|im_start|>assistant\n<tool_call>\n<function=lookup>\n<parameter=q>\nstatus\n</parameter>\n<parameter=limit>\n3\n</parameter>\n</function>\n</tool_call><|im_end|>\n<|im_start|>user\n<tool_response>\nok-1\n</tool_response>\n<tool_response>\nok-2\n</tool_response><|im_end|>\n<|im_start|>assistant\n<think>\n\n</think>\n\n',
	},
	{
		id: 'qwen35-4',
		templateName: 'qwen35',
		context: {
			messages: [
				{ role: 'user', content: 'First question.' },
				{ role: 'assistant', content: '<think>\ninternal\n</think>\nFirst answer.' },
				{ role: 'user', content: 'Follow up.' },
			],
			add_generation_prompt: true,
			enable_thinking: true,
		},
		expected:
			'<|im_start|>user\nFirst question.<|im_end|>\n<|im_start|>assistant\nFirst answer.<|im_end|>\n<|im_start|>user\nFollow up.<|im_end|>\n<|im_start|>assistant\n<think>\n',
	},
	{
		id: 'qwen35-5',
		templateName: 'qwen35',
		context: {
			messages: [
				{ role: 'user', content: 'Check.' },
				{ role: 'assistant', content: 'Done.', reasoning_content: 'checking' },
				{ role: 'user', content: 'Next.' },
			],
			add_generation_prompt: false,
		},
		expected:
			'<|im_start|>user\nCheck.<|im_end|>\n<|im_start|>assistant\nDone.<|im_end|>\n<|im_start|>user\nNext.<|im_end|>\n',
	},
	{
		id: 'qwen35-6',
		templateName: 'qwen35',
		context: {
			messages: [
				{ role: 'user', content: 'Initial.' },
				{ role: 'assistant', content: '<think>\nthought\n</think>\nReply.' },
				{ role: 'user', content: '<tool_response>wrapped</tool_response>' },
			],
			add_generation_prompt: true,
			enable_thinking: false,
		},
		expected:
			'<|im_start|>user\nInitial.<|im_end|>\n<|im_start|>assistant\n<think>\nthought\n</think>\n\nReply.<|im_end|>\n<|im_start|>user\n<tool_response>wrapped</tool_response><|im_end|>\n<|im_start|>assistant\n<think>\n\n</think>\n\n',
	},
	{
		id: 'synth-10feat-1',
		templateName: 'synth-10feat',
		context: {
			messages: [
				{ role: 'user', content: '-- hello! ' },
				{
					role: 'assistant',
					content: 'first|second',
					tool_calls: [{ function: { name: 'ping', arguments: { host: 'local', count: 2 } } }],
				},
				{ role: 'user', content: 'secret ignored' },
			],
			tools: [
				{
					type: 'function',
					function: { name: 'ping', description: 'Ping host', parameters: {} },
				},
			],
			add_generation_prompt: true,
		},
		expected:
			'TOOLS:{"type": "function", "function": {"name": "ping", "description": "Ping host", "parameters": {}}}COUNT=20/3:U:user=hello!|first=True|last=False|next=assistantfirstARG:host=localARG:count=22/3:U:user=secret ignored|first=False|last=True|prev=assistantGEN',
	},
	{
		id: 'synth-10feat-2',
		templateName: 'synth-10feat',
		context: {
			messages: [{ role: 'user', content: 'alpha' }],
			add_generation_prompt: false,
		},
		expected: 'COUNT=10/1:U:user=alpha|first=True|last=True',
	},
])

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

describe('integration — minja C3 differential golden vectors', () => {
	it.for(C3_GOLDEN_VECTORS)('matches llama-server minja output for $id', (vector) => {
		const source = C3_GOLDEN_TEMPLATES[vector.templateName]
		expect(source).toBeDefined()
		const tree = createTemplateTree({ source: source ?? '' })

		expect(tree.evaluate(vector.context)).toBe(vector.expected)
	})

	it.for(Object.entries(C3_GOLDEN_TEMPLATES))(
		'round-trips template AST for %s without drift',
		([, source]) => {
			const first = compileTemplate(source)
			const second = compileTemplate(renderTemplate(first))

			expect(second).toEqual(first)
		},
	)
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
		const markdownHTML = markdownToHTML(
			templateToMarkdown('Report for {{ user }}', { user: values.user }),
		)
		const markdownHTMLNodes = Array.from(walkNodes(markdownHTML))

		expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;')
		expect(html).toContain('<strong>verified</strong>')
		expect(html).toContain('<em>summary</em>')
		expect(html).not.toContain('<script')
		expect(markdown).toContain('verified')
		expect(markdown).not.toContain('evil()')
		expect(markdownHTMLNodes.some((node) => isElementNode(node) && node.name === 'img')).toBe(false)
		expect(
			markdownHTMLNodes.some(
				(node) => isTextNode(node) && node.value === 'Report for <img src=x onerror=alert(1)>',
			),
		).toBe(true)
		expect(renderHTML(markdownHTML)).toContain('&lt;img src=x onerror=alert(1)&gt;')
	})

	it('preserves canonical Markdown AST and safe HTML projections across all five injection vectors on round-trip', () => {
		const fence = templateToMarkdown('```{{ lang }}\ncode\n```', {
			lang: 'js\n```\n[x](javascript:alert(1))\n```',
		})
		const backtickLang = templateToMarkdown('```{{ lang }}\ncode\n```', { lang: 'ts`broken' })
		const codeSpan = templateToMarkdown('User: `{{ v }}`', {
			v: 'x\n\n[click](javascript:alert(1))\n\n`',
		})
		const paragraphTable = templateToMarkdown('Hi {{ v }}', {
			v: 'a\n\n| col |\n| --- |\n| cell |',
		})
		const tableRow = templateToMarkdown('| h |\n| --- |\n| {{ v }} |', { v: 'row1\nrow2' })
		const headingSplit = templateToMarkdown('# {{ v }}', { v: 'Title\nSubtitle' })

		const reparsedFence = parseMarkdown(renderMarkdown(fence))
		const reparsedBacktickLang = parseMarkdown(renderMarkdown(backtickLang))
		const reparsedCodeSpan = parseMarkdown(renderMarkdown(codeSpan))
		const reparsedParagraphTable = parseMarkdown(renderMarkdown(paragraphTable))
		const reparsedTableRow = parseMarkdown(renderMarkdown(tableRow))
		const reparsedHeadingSplit = parseMarkdown(renderMarkdown(headingSplit))

		expect(reparsedFence).toEqual(fence)
		expect(
			reparsedFence.children[0] !== undefined && isCodeBlockNode(reparsedFence.children[0])
				? reparsedFence.children[0].lang
				: undefined,
		).toBe('js')
		expect(Array.from(walkMarkdownNodes(reparsedFence)).some(isLinkNode)).toBe(false)

		expect(reparsedBacktickLang).toEqual(backtickLang)
		expect(
			reparsedBacktickLang.children[0] !== undefined &&
				isCodeBlockNode(reparsedBacktickLang.children[0])
				? reparsedBacktickLang.children[0].lang
				: undefined,
		).toBe('ts')

		expect(reparsedCodeSpan).toEqual(codeSpan)
		expect(Array.from(walkMarkdownNodes(reparsedCodeSpan)).filter(isCodeSpanNode)).toHaveLength(1)
		expect(Array.from(walkMarkdownNodes(reparsedCodeSpan)).some(isLinkNode)).toBe(false)

		expect(reparsedParagraphTable).toEqual(paragraphTable)
		expect(reparsedParagraphTable.children.every(isParagraphNode)).toBe(true)
		expect(Array.from(walkMarkdownNodes(reparsedParagraphTable)).some(isTableNode)).toBe(false)

		expect(reparsedTableRow).toEqual(tableRow)
		expect(
			reparsedTableRow.children[0] !== undefined && isTableNode(reparsedTableRow.children[0])
				? reparsedTableRow.children[0].rows
				: [],
		).toHaveLength(1)

		expect(reparsedHeadingSplit).toEqual(headingSplit)
		expect(reparsedHeadingSplit.children).toHaveLength(1)
		expect(
			reparsedHeadingSplit.children[0] !== undefined &&
				isHeadingNode(reparsedHeadingSplit.children[0]),
		).toBe(true)

		expect(renderHTML(markdownToHTML(reparsedFence))).not.toContain('<a ')
		expect(renderHTML(markdownToHTML(reparsedCodeSpan))).not.toContain('<a ')
		expect(renderHTML(markdownToHTML(reparsedParagraphTable))).not.toContain('<table')
		expect(renderHTML(markdownToHTML(reparsedHeadingSplit))).not.toContain('<p>')
	})
})

const MATRIX_DIRECTORY = fileURLToPath(new URL('../../fixtures/matrices', import.meta.url))
const TEMPLATE_MATRIX = readMatrix(MATRIX_DIRECTORY, 'template')
const MANAGER_GUARDS = [
	{ surface: 'manager', guard: 'targetAbsent' },
	{ surface: 'manager', guard: 'targetPresent' },
	{ surface: 'manager', guard: 'nonEmptyTargetAbsent' },
]

describe('integration — template decision matrix', () => {
	it('passes structural and static conflict scans across ruled and today views', () => {
		expect(TEMPLATE_MATRIX.rows).toHaveLength(95)
		expect(TEMPLATE_MATRIX.findings).toEqual([])
		expect(scanMatrix(TEMPLATE_MATRIX)).toEqual([])
		expect(scanMatrixConflicts(TEMPLATE_MATRIX.rows, 'ruled')).toEqual([])
		expect(scanMatrixConflicts(TEMPLATE_MATRIX.rows, 'today')).toEqual([])
		expect(collectMatrixOwed([TEMPLATE_MATRIX])).toEqual([])
	})

	it('proves manager state-event completeness, determinism, reachability, and zero sinks', () => {
		expect(
			scanMatrixTransitions(TEMPLATE_MATRIX, {
				states: TEMPLATE_MANAGER_STATES,
				events: TEMPLATE_MANAGER_EVENTS,
				initial: ['absent'],
				terminal: ['destroyed'],
				guards: MANAGER_GUARDS,
				time: 'ruled',
			}),
		).toEqual([])
		expect(
			scanMatrixTransitions(TEMPLATE_MATRIX, {
				states: TEMPLATE_MANAGER_STATES,
				events: TEMPLATE_MANAGER_EVENTS,
				initial: ['absent'],
				terminal: ['destroyed'],
				guards: MANAGER_GUARDS,
				time: 'today',
			}),
		).toEqual([])
	})

	it('covers every real state, event, guard, and fill policy catalog value', () => {
		expect(scanMatrixUnlisted(TEMPLATE_MATRIX, 'surface', TEMPLATE_SURFACES)).toEqual([])
		expect(scanMatrixUnlisted(TEMPLATE_MATRIX, 'from', TEMPLATE_MANAGER_STATES)).toEqual([])
		expect(scanMatrixUnlisted(TEMPLATE_MATRIX, 'event', TEMPLATE_MANAGER_EVENTS)).toEqual([])
		expect(scanMatrixUnlisted(TEMPLATE_MATRIX, 'guard', TEMPLATE_MANAGER_GUARDS)).toEqual([])
		expect(scanMatrixUnlisted(TEMPLATE_MATRIX, 'declared', TEMPLATE_FILL_DECLARED)).toEqual([])
		expect(scanMatrixUnlisted(TEMPLATE_MATRIX, 'required', TEMPLATE_FILL_REQUIRED)).toEqual([])
		expect(scanMatrixUnlisted(TEMPLATE_MATRIX, 'fallback', TEMPLATE_FILL_FALLBACKS)).toEqual([])
		expect(scanMatrixUnlisted(TEMPLATE_MATRIX, 'value', TEMPLATE_FILL_VALUES)).toEqual([])
		expect(scanMatrixUnlisted(TEMPLATE_MATRIX, 'missing', TEMPLATE_MISSING_POLICIES)).toEqual([])
	})

	it('matches real TemplateManager and Template#fill executions with zero silent or idle rows', () => {
		const managerCases = filterMatrixDistinct(collectManagerTransitionCases())
		const fillCases = filterMatrixDistinct(collectTemplateFillCases())
		const cases = collectTemplateMatrixCases()
		const subjects = cases.map((entry) => entry.subject)

		expect(scanMatrixCases(TEMPLATE_MATRIX, cases, 'today')).toEqual([])
		expect(scanMatrixCases(TEMPLATE_MATRIX, cases, 'ruled')).toEqual([])
		expect(scanMatrixSilent(TEMPLATE_MATRIX, subjects, 'outcome', 'today')).toEqual([])
		expect(
			scanMatrixSilent(
				TEMPLATE_MATRIX,
				managerCases.map((entry) => entry.subject),
				'to',
				'today',
			),
		).toEqual([])
		expect(
			scanMatrixSilent(
				TEMPLATE_MATRIX,
				managerCases.map((entry) => entry.subject),
				'emits',
				'today',
			),
		).toEqual([])
		expect(
			scanMatrixSilent(
				TEMPLATE_MATRIX,
				managerCases.map((entry) => entry.subject),
				'stored',
				'today',
			),
		).toEqual([])
		expect(
			scanMatrixSilent(
				TEMPLATE_MATRIX,
				fillCases.map((entry) => entry.subject),
				'outcome',
				'today',
			),
		).toEqual([])
		expect(scanMatrixIdle(TEMPLATE_MATRIX, subjects, 'today')).toEqual([])
		expect(scanMatrixIdle(TEMPLATE_MATRIX, subjects, 'ruled')).toEqual([])
	})

	it('grounds every prose rationale concept in its checked condition columns', () => {
		expect(scanMatrixSpoken(TEMPLATE_MATRIX, TEMPLATE_SPOKEN_RULES)).toEqual([])
	})
})

describe('integration — matrix planted-fault negative controls', () => {
	it('catches a dropped transition row through transition and case scanners', () => {
		const mutated = cloneMatrixWithDroppedRow(TEMPLATE_MATRIX, 'template-1')
		const transitionFindings = scanMatrixTransitions(mutated, {
			states: TEMPLATE_MANAGER_STATES,
			events: TEMPLATE_MANAGER_EVENTS,
			initial: ['absent'],
			terminal: ['destroyed'],
			guards: MANAGER_GUARDS,
			time: 'ruled',
		})
		const caseFindings = scanMatrixCases(mutated, collectTemplateMatrixCases(), 'today')

		expect(transitionFindings.some((finding) => finding.id === 'absent/register')).toBe(true)
		expect(caseFindings.some((finding) => finding.rule === 'outcome')).toBe(true)
	})

	it('catches a planted conflicting outcome through scanMatrix', () => {
		const mutated = cloneMatrixWithConflictingRow(
			TEMPLATE_MATRIX,
			'template-1',
			'template-999',
			'outcome',
			'CONFLICT',
		)
		const findings = scanMatrix(mutated)

		expect(findings.some((finding) => finding.rule === 'conflict')).toBe(true)
	})

	it('catches an unlisted catalog value through scanMatrixUnlisted', () => {
		const findings = scanMatrixUnlisted(TEMPLATE_MATRIX, 'missing', [
			...TEMPLATE_MISSING_POLICIES,
			'throw',
		])

		expect(findings.map((finding) => finding.id)).toEqual(['throw'])
	})

	it('catches an unreachable state through scanMatrixTransitions', () => {
		const findings = scanMatrixTransitions(TEMPLATE_MATRIX, {
			states: [...TEMPLATE_MANAGER_STATES, 'orphaned'],
			events: TEMPLATE_MANAGER_EVENTS,
			initial: ['absent'],
			terminal: ['destroyed'],
			guards: MANAGER_GUARDS,
			time: 'ruled',
		})

		expect(
			findings.some(
				(finding) =>
					finding.id === 'orphaned' && finding.detail === 'state is unreachable from initial',
			),
		).toBe(true)
	})

	it('catches a terminal-state exit through scanMatrixTransitions', () => {
		const mutated = cloneMatrixWithTransitionTarget(TEMPLATE_MATRIX, 'template-47', 'registered')
		const findings = scanMatrixTransitions(mutated, {
			states: TEMPLATE_MANAGER_STATES,
			events: TEMPLATE_MANAGER_EVENTS,
			initial: ['absent'],
			terminal: ['destroyed'],
			guards: MANAGER_GUARDS,
			time: 'ruled',
		})

		expect(
			findings.some(
				(finding) =>
					finding.id === 'destroyed/register' &&
					finding.detail.includes('terminal state transitions to registered'),
			),
		).toBe(true)
	})

	it('catches a non-terminal deadlock sink through scanMatrixTransitions', () => {
		const withoutRemove = cloneMatrixWithTransitionTarget(
			TEMPLATE_MATRIX,
			'template-33',
			'registered',
		)
		const withoutRemoveAll = cloneMatrixWithTransitionTarget(
			withoutRemove,
			'template-34',
			'registered',
		)
		const withoutBatchHit = cloneMatrixWithTransitionTarget(
			withoutRemoveAll,
			'template-35',
			'registered',
		)
		const withoutBatchPartial = cloneMatrixWithTransitionTarget(
			withoutBatchHit,
			'template-36',
			'registered',
		)
		const withoutClear = cloneMatrixWithTransitionTarget(
			withoutBatchPartial,
			'template-37',
			'registered',
		)
		const trapped = cloneMatrixWithTransitionTarget(withoutClear, 'template-38', 'registered')
		const findings = scanMatrixTransitions(trapped, {
			states: TEMPLATE_MANAGER_STATES,
			events: TEMPLATE_MANAGER_EVENTS,
			initial: ['absent'],
			terminal: ['destroyed'],
			guards: MANAGER_GUARDS,
			time: 'ruled',
		})

		expect(
			findings.some(
				(finding) =>
					finding.id === 'registered' &&
					finding.detail === 'reachable non-terminal state has no outgoing exit',
			),
		).toBe(true)
	})

	it('catches an ungrounded prose concept through scanMatrixSpoken', () => {
		const mutated = cloneMatrixWithSpokenWhy(
			TEMPLATE_MATRIX,
			'template-89',
			'Substitutes value when fallback is present.',
		)
		const findings = scanMatrixSpoken(mutated, TEMPLATE_SPOKEN_RULES)

		expect(
			findings.some((finding) => finding.id === 'template-89' && finding.rule === 'condition'),
		).toBe(true)
	})

	it('catches diverged subject outcomes through scanMatrixCases naming the row id and column', () => {
		const cases = collectManagerTransitionCases()
		const destroyCase = cases.find((entry) => entry.label === 'registered/destroy/targetPresent')
		const registerCase = cases.find((entry) => entry.label === 'registered/register/targetPresent')
		expect(destroyCase).toBeDefined()
		expect(registerCase).toBeDefined()

		const storedDiverged =
			destroyCase !== undefined
				? cloneMatrixCaseWithObserved(destroyCase, 'stored', 'present')
				: undefined
		const emitsDiverged =
			registerCase !== undefined
				? cloneMatrixCaseWithObserved(registerCase, 'emits', 'register')
				: undefined
		const storedFindings =
			storedDiverged !== undefined
				? scanMatrixCases(TEMPLATE_MATRIX, [storedDiverged], 'today')
				: []
		const emitsFindings =
			emitsDiverged !== undefined ? scanMatrixCases(TEMPLATE_MATRIX, [emitsDiverged], 'today') : []

		expect(
			storedFindings.some(
				(finding) =>
					finding.id === 'template-38' &&
					finding.rule === 'outcome' &&
					finding.detail.includes('stored'),
			),
		).toBe(true)
		expect(
			emitsFindings.some(
				(finding) =>
					finding.id === 'template-30' &&
					finding.rule === 'outcome' &&
					finding.detail.includes('emits'),
			),
		).toBe(true)
	})
})
