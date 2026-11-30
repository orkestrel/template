import type { Matrix, MatrixCase, MatrixValue } from '@orkestrel/test'
import type {
	MissingPolicy,
	TemplateFillValues,
	TemplateManagerEventMap,
	TemplatePlaceholder,
} from '@src/core'
import { isTemplateError, Template, TemplateManager } from '@src/core'
import { captureError, createRecorders, filterMatrixDistinct, requireValue } from '@orkestrel/test'

// Server-side matrix verification infrastructure — shared catalogs, real-instance
// transition/fill drivers, and immutable negative-control matrix cloners.

/** Resolves the workspace directory holding Markdown decision matrices. */
export const TEMPLATE_MATRIX_DIRECTORY = new URL('./fixtures/matrices', import.meta.url)

/** Lists every surface modeled in the template decision matrix. */
export const TEMPLATE_SURFACES: readonly string[] = Object.freeze(['manager', 'fill'])

/** Lists every lifecycle state of a `TemplateManager` instance. */
export const TEMPLATE_MANAGER_STATES: readonly string[] = Object.freeze([
	'absent',
	'registered',
	'destroyed',
])

/** Lists every `TemplateManager` operation or lookup modeled as a matrix event. */
export const TEMPLATE_MANAGER_EVENTS: readonly string[] = Object.freeze([
	'register',
	'registerInstance',
	'registerReplace',
	'remove',
	'removeAll',
	'removeBatchHit',
	'removeBatchPartial',
	'clear',
	'destroy',
	'fill',
	'validate',
	'parameters',
	'templateLookup',
	'has',
	'find',
	'templates',
	'count',
])

/** Lists every target-presence guard value used in the manager lifecycle table. */
export const TEMPLATE_MANAGER_GUARDS: readonly string[] = Object.freeze([
	'targetAbsent',
	'targetPresent',
	'nonEmptyTargetAbsent',
])

const TEMPLATE_MANAGER_EMIT_MAP: Readonly<
	Record<keyof TemplateManagerEventMap, keyof TemplateManagerEventMap>
> = Object.freeze({
	register: 'register',
	remove: 'remove',
	clear: 'clear',
})

/** Lists every event key declared on `TemplateManagerEventMap`. */
export const TEMPLATE_MANAGER_EMIT_EVENTS: ReadonlyArray<keyof TemplateManagerEventMap> =
	Object.freeze(Object.values(TEMPLATE_MANAGER_EMIT_MAP))

const TEMPLATE_MISSING_POLICY_MAP: Readonly<Record<MissingPolicy, MissingPolicy>> = Object.freeze({
	error: 'error',
	empty: 'empty',
	literal: 'literal',
})

/** Lists every `MissingPolicy` arm declared by `types.ts`. */
export const TEMPLATE_MISSING_POLICIES: readonly MissingPolicy[] = Object.freeze(
	Object.values(TEMPLATE_MISSING_POLICY_MAP),
)

/** Lists every value of the `declared` condition column. */
export const TEMPLATE_FILL_DECLARED: readonly string[] = Object.freeze(['yes', 'no'])

/** Lists every value of the `required` condition column. */
export const TEMPLATE_FILL_REQUIRED: readonly string[] = Object.freeze(['yes', 'no'])

/** Lists every value of the `fallback` condition column. */
export const TEMPLATE_FILL_FALLBACKS: readonly string[] = Object.freeze(['present', 'absent'])

/** Lists every value of the `value` condition column. */
export const TEMPLATE_FILL_VALUES: readonly string[] = Object.freeze(['present', 'absent'])

/** Maps domain concepts mentioned in `why` prose to the condition columns that must ground them. */
export const TEMPLATE_SPOKEN_RULES: ReadonlyArray<
	readonly [pattern: RegExp, fields: readonly string[]]
> = Object.freeze([
	[/\bdestroyed\b/iu, ['from']],
	[/\breplace\b/iu, ['event']],
	[/\bfallback\b/iu, ['fallback']],
	[/\bmissing policy\b/iu, ['missing']],
	[/\boptional\b|\brequired\b/iu, ['required']],
	[/\bdeclared\b|\bundeclared\b/iu, ['declared']],
	[/\bvalue is absent\b|\bpresent value\b/iu, ['value']],
])

function executeManagerEvent(manager: TemplateManager, event: string): string {
	switch (event) {
		case 'register': {
			const error = captureError(() =>
				manager.register({
					id: 'tpl',
					name: 'tpl',
					content: 'Hi {{name}}',
					placeholders: [{ name: 'name' }],
				}),
			)
			if (isTemplateError(error)) return error.code
			if (error !== undefined) throw error
			return 'registered'
		}
		case 'registerInstance': {
			const instance = new Template({
				id: 'tpl',
				name: 'tpl',
				content: 'Hi {{name}}',
				placeholders: [{ name: 'name' }],
			})
			const error = captureError(() => manager.register(instance))
			if (isTemplateError(error)) return error.code
			if (error !== undefined) throw error
			return 'registered'
		}
		case 'registerReplace': {
			const existed = manager.has('tpl')
			const error = captureError(() =>
				manager.register(
					{
						id: 'tpl',
						name: 'tpl',
						content: 'Bye {{name}}',
						placeholders: [{ name: 'name' }],
					},
					{ replace: true },
				),
			)
			if (isTemplateError(error)) return error.code
			if (error !== undefined) throw error
			return existed ? 'replaced' : 'registered'
		}
		case 'remove':
			return manager.remove('tpl') ? 'removed' : 'absent'
		case 'removeAll': {
			const hadEntries = manager.count > 0
			manager.remove()
			return hadEntries ? 'removed' : 'empty'
		}
		case 'removeBatchHit':
			return manager.remove(['tpl']) ? 'removed' : 'absent'
		case 'removeBatchPartial': {
			const existed = manager.has('tpl')
			const removed = manager.remove(['tpl', 'missing'])
			if (removed) return 'unexpected:true'
			return existed ? 'partial' : 'absent'
		}
		case 'clear':
			manager.clear()
			return 'cleared'
		case 'destroy':
			manager.destroy()
			return 'destroyed'
		case 'fill': {
			const error = captureError(() => {
				manager.fill('tpl', { name: 'Ada' })
			})
			if (isTemplateError(error)) return error.code
			if (error !== undefined) throw error
			return 'filled'
		}
		case 'validate': {
			const error = captureError(() => {
				manager.validate('tpl', { name: 'Ada' })
			})
			if (isTemplateError(error)) return error.code
			if (error !== undefined) throw error
			return 'validated'
		}
		case 'parameters': {
			const error = captureError(() => {
				manager.parameters('tpl')
			})
			if (isTemplateError(error)) return error.code
			if (error !== undefined) throw error
			return 'projected'
		}
		case 'templateLookup':
			return manager.template('tpl') === undefined ? 'absent' : 'found'
		case 'has':
			return manager.has('tpl') ? 'present' : 'absent'
		case 'find':
			return manager.find({ name: 'tpl' }).length > 0 ? 'found' : 'absent'
		case 'templates':
			return manager.templates().length > 0 ? 'listed' : 'empty'
		case 'count':
			return manager.count > 0 ? 'counted' : 'zero'
		default:
			throw new Error(`Unknown manager event: ${event}`)
	}
}

/** Runs one real `TemplateManager` transition scenario and records its observed outcome. */
export function runManagerTransitionCase(
	fromState: string,
	event: string,
	guard: string,
): MatrixCase {
	const manager = new TemplateManager()
	const recorders = createRecorders<TemplateManagerEventMap, keyof TemplateManagerEventMap>(
		manager.emitter,
		TEMPLATE_MANAGER_EMIT_EVENTS,
	)

	if (fromState === 'absent' && guard === 'nonEmptyTargetAbsent') {
		manager.register({
			id: 'other',
			name: 'other',
			content: 'Other {{name}}',
			placeholders: [{ name: 'name' }],
		})
	} else if (fromState === 'registered') {
		manager.register({
			id: 'tpl',
			name: 'tpl',
			content: 'Hi {{name}}',
			placeholders: [{ name: 'name' }],
		})
	} else if (fromState === 'destroyed') {
		manager.destroy()
		if (guard === 'targetPresent') {
			manager.register({
				id: 'tpl',
				name: 'tpl',
				content: 'Hi {{name}}',
				placeholders: [{ name: 'name' }],
			})
		} else if (guard === 'nonEmptyTargetAbsent') {
			manager.register({
				id: 'other',
				name: 'other',
				content: 'Other {{name}}',
				placeholders: [{ name: 'name' }],
			})
		}
	}

	recorders.register.clear()
	recorders.remove.clear()
	recorders.clear.clear()

	const outcome = executeManagerEvent(manager, event)
	const emitted = TEMPLATE_MANAGER_EMIT_EVENTS.filter((name) => recorders[name].count > 0)
	const emits = emitted.length === 0 ? 'none' : emitted.join(',')
	const to = manager.emitter.destroyed ? 'destroyed' : manager.has('tpl') ? 'registered' : 'absent'
	const stored = manager.has('tpl') || manager.count > 0 ? 'present' : 'empty'

	return {
		label: `${fromState}/${event}/${guard}`,
		subject: { surface: 'manager', from: fromState, event, guard },
		observed: { to, outcome, emits, stored },
	}
}

/** Exercises every reachable `(fromState, event, guard)` triple on real `TemplateManager` instances. */
export function collectManagerTransitionCases(): readonly MatrixCase[] {
	const arrangements: ReadonlyArray<readonly [from: string, guard: string]> = [
		['absent', 'targetAbsent'],
		['absent', 'nonEmptyTargetAbsent'],
		['registered', 'targetPresent'],
		['destroyed', 'targetAbsent'],
		['destroyed', 'nonEmptyTargetAbsent'],
		['destroyed', 'targetPresent'],
	]
	return arrangements.flatMap(([fromState, guard]) =>
		TEMPLATE_MANAGER_EVENTS.map((event) => runManagerTransitionCase(fromState, event, guard)),
	)
}

function observeFillOutcome(
	instance: Template,
	values: TemplateFillValues,
	missing: MissingPolicy,
): string {
	try {
		const output = instance.fill(values, { missing })
		if (output === 'VAL') return 'value'
		if (output === 'FB') return 'fallback'
		if (output === '') return 'empty'
		if (output === '{{token}}') return 'literal'
		return `unexpected:${output}`
	} catch (error: unknown) {
		if (isTemplateError(error)) return error.code
		throw error
	}
}

/** Runs one real `Template#fill` combination and records its observed resolution outcome. */
export function runTemplateFillCase(options: {
	readonly declared: 'yes' | 'no'
	readonly required: 'yes' | 'no'
	readonly fallback: 'present' | 'absent'
	readonly value: 'present' | 'absent'
	readonly missing: MissingPolicy
}): MatrixCase {
	const placeholders: readonly TemplatePlaceholder[] =
		options.declared === 'yes'
			? [
					{
						name: 'token',
						required: options.required === 'yes',
						...(options.fallback === 'present' ? { fallback: 'FB' } : {}),
					},
				]
			: []
	const instance = new Template({ name: 'fill-case', content: '{{token}}', placeholders })
	const values: TemplateFillValues = options.value === 'present' ? { token: 'VAL' } : {}
	const outcome = observeFillOutcome(instance, values, options.missing)

	return {
		label: `fill/${options.declared}/${options.required}/${options.fallback}/${options.value}/${options.missing}`,
		subject: {
			surface: 'fill',
			declared: options.declared,
			required: options.required,
			fallback: options.fallback,
			value: options.value,
			missing: options.missing,
		},
		observed: { outcome },
	}
}

/** Exercises every reachable placeholder resolution combination on real `Template` instances. */
export function collectTemplateFillCases(): readonly MatrixCase[] {
	const undeclaredCases = TEMPLATE_FILL_VALUES.flatMap((value) =>
		TEMPLATE_MISSING_POLICIES.map((missing) =>
			runTemplateFillCase({
				declared: 'no',
				required: 'yes',
				fallback: 'absent',
				value: value === 'present' ? 'present' : 'absent',
				missing,
			}),
		),
	)
	const declaredCases = TEMPLATE_FILL_REQUIRED.flatMap((required) =>
		TEMPLATE_FILL_FALLBACKS.flatMap((fallback) =>
			TEMPLATE_FILL_VALUES.flatMap((value) =>
				TEMPLATE_MISSING_POLICIES.map((missing) =>
					runTemplateFillCase({
						declared: 'yes',
						required: required === 'yes' ? 'yes' : 'no',
						fallback: fallback === 'present' ? 'present' : 'absent',
						value: value === 'present' ? 'present' : 'absent',
						missing,
					}),
				),
			),
		),
	)
	return [...undeclaredCases, ...declaredCases]
}

/** Collects deduplicated `MatrixCase` records across both manager and fill surfaces. */
export function collectTemplateMatrixCases(): readonly MatrixCase[] {
	return filterMatrixDistinct([...collectManagerTransitionCases(), ...collectTemplateFillCases()])
}

/** Clones a matrix with the named row removed for negative-control testing. */
export function cloneMatrixWithDroppedRow(matrix: Matrix, id: string): Matrix {
	return {
		...matrix,
		rows: matrix.rows.filter((row) => row.id !== id),
	}
}

/** Clones a matrix with a duplicated row carrying a conflicting outcome value. */
export function cloneMatrixWithConflictingRow(
	matrix: Matrix,
	sourceId: string,
	duplicateId: string,
	key: string,
	value: MatrixValue,
): Matrix {
	const source = requireValue(
		matrix.rows.find((row) => row.id === sourceId),
		`Missing matrix row: ${sourceId}`,
	)
	const conflicting = {
		...source,
		id: duplicateId,
		outcomes: source.outcomes.map((outcome) => (outcome.key === key ? { key, value } : outcome)),
	}
	return {
		...matrix,
		rows: [...matrix.rows, conflicting],
	}
}

/** Clones a matrix with one row's `to` transition target rewritten. */
export function cloneMatrixWithTransitionTarget(matrix: Matrix, id: string, to: string): Matrix {
	return {
		...matrix,
		rows: matrix.rows.map((row) =>
			row.id === id
				? {
						...row,
						outcomes: row.outcomes.map((outcome) =>
							outcome.key === 'to' ? { key: 'to', value: to } : outcome,
						),
					}
				: row,
		),
	}
}

/** Clones a `MatrixCase` with one observed outcome value overwritten for negative-control testing. */
export function cloneMatrixCaseWithObserved(
	entry: MatrixCase,
	key: string,
	value: MatrixValue,
): MatrixCase {
	return {
		...entry,
		observed: { ...entry.observed, [key]: value },
	}
}

/** Clones a matrix with one row's `why` rationale rewritten. */
export function cloneMatrixWithSpokenWhy(matrix: Matrix, id: string, why: string): Matrix {
	return {
		...matrix,
		rows: matrix.rows.map((row) => (row.id === id ? { ...row, why } : row)),
	}
}
