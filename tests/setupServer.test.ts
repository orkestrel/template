import { describe, expect, it } from 'vitest'
import {
	cloneMatrixCaseWithObserved,
	collectManagerTransitionCases,
	collectTemplateFillCases,
	collectTemplateMatrixCases,
	runManagerTransitionCase,
	runTemplateFillCase,
} from './setupServer.js'

describe('setupServer', () => {
	it('runs a single manager transition case and records its observed outcome', () => {
		const entry = runManagerTransitionCase('absent', 'register', 'targetAbsent')

		expect(entry).toEqual({
			label: 'absent/register/targetAbsent',
			subject: {
				surface: 'manager',
				from: 'absent',
				event: 'register',
				guard: 'targetAbsent',
			},
			observed: {
				to: 'registered',
				outcome: 'registered',
				emits: 'register',
				stored: 'present',
			},
		})
	})

	it('runs a single template fill case and records its observed outcome', () => {
		const entry = runTemplateFillCase({
			declared: 'yes',
			required: 'yes',
			fallback: 'absent',
			value: 'absent',
			missing: 'error',
		})

		expect(entry).toEqual({
			label: 'fill/yes/yes/absent/absent/error',
			subject: {
				surface: 'fill',
				declared: 'yes',
				required: 'yes',
				fallback: 'absent',
				value: 'absent',
				missing: 'error',
			},
			observed: {
				outcome: 'MISSING',
			},
		})
	})

	it('collects distinct manager transition and placeholder fill cases', () => {
		const managerCases = collectManagerTransitionCases()
		const fillCases = collectTemplateFillCases()
		const combined = collectTemplateMatrixCases()

		expect(managerCases).toHaveLength(102)
		expect(fillCases).toHaveLength(30)
		expect(combined).toHaveLength(132)
		expect(combined.every((entry) => typeof entry.observed.outcome === 'string')).toBe(true)
	})

	it('clones a MatrixCase with an altered observed value without mutating the source case', () => {
		const [sample] = collectManagerTransitionCases()
		expect(sample).toBeDefined()
		const mutated =
			sample !== undefined ? cloneMatrixCaseWithObserved(sample, 'stored', 'diverged') : undefined

		expect(mutated?.observed.stored).toBe('diverged')
		expect(sample?.observed.stored).not.toBe('diverged')
	})
})
