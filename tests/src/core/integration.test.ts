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
import { parseDocument, renderHTML } from '@orkestrel/html'
import { parseMarkdown, renderMarkdown } from '@orkestrel/markdown'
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

const MATRIX_DIRECTORY = fileURLToPath(new URL('../../fixtures/matrices', import.meta.url))
const TEMPLATE_MATRIX = readMatrix(MATRIX_DIRECTORY, 'template')
const MANAGER_GUARDS = [
	{ surface: 'manager', guard: 'targetAbsent' },
	{ surface: 'manager', guard: 'targetPresent' },
]

describe('integration — template decision matrix', () => {
	it('passes structural and static conflict scans across ruled and today views', () => {
		expect(TEMPLATE_MATRIX.rows).toHaveLength(42)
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
		const mutated = cloneMatrixWithTransitionTarget(TEMPLATE_MATRIX, 'template-19', 'registered')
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
			'template-12',
			'registered',
		)
		const withoutClear = cloneMatrixWithTransitionTarget(withoutRemove, 'template-13', 'registered')
		const trapped = cloneMatrixWithTransitionTarget(withoutClear, 'template-14', 'registered')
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
			'template-36',
			'Substitutes value when fallback is present.',
		)
		const findings = scanMatrixSpoken(mutated, TEMPLATE_SPOKEN_RULES)

		expect(
			findings.some((finding) => finding.id === 'template-36' && finding.rule === 'condition'),
		).toBe(true)
	})
})
