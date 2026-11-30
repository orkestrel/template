import { parseMatrix } from '@orkestrel/test'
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
} from './setupServer.js'

const SAMPLE_MATRIX = parseMatrix(
	'sample',
	[
		'# Sample',
		'',
		'How sample rows clone.',
		'',
		'## Reading',
		'',
		'- One row is one rule.',
		'',
		'## Axes',
		'',
		'| column | part      | from         |',
		'| ------ | --------- | ------------ |',
		'| from   | condition | start state  |',
		'| to     | outcome   | target state |',
		'',
		'## Rows',
		'',
		'| id       | from | to  | why        | state | today |',
		'| -------- | ---- | --- | ---------- | ----- | ----- |',
		'| sample-1 | open | end | Closes it. | holds |       |',
	].join('\n'),
)

describe('setupServer', () => {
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

	it('clones a matrix with a dropped row without mutating the source matrix', () => {
		const mutated = cloneMatrixWithDroppedRow(SAMPLE_MATRIX, 'sample-1')

		expect(mutated.rows).toHaveLength(0)
		expect(SAMPLE_MATRIX.rows).toHaveLength(1)
	})

	it('clones a matrix with a conflicting duplicate row without mutating the source matrix', () => {
		const mutated = cloneMatrixWithConflictingRow(
			SAMPLE_MATRIX,
			'sample-1',
			'sample-2',
			'to',
			'open',
		)

		expect(mutated.rows).toHaveLength(2)
		expect(mutated.rows[1]?.id).toBe('sample-2')
		expect(mutated.rows[1]?.outcomes[0]).toEqual({ key: 'to', value: 'open' })
		expect(SAMPLE_MATRIX.rows).toHaveLength(1)
	})

	it('clones a matrix with a rewritten transition target without mutating the source matrix', () => {
		const mutated = cloneMatrixWithTransitionTarget(SAMPLE_MATRIX, 'sample-1', 'loop')

		expect(mutated.rows[0]?.outcomes[0]).toEqual({ key: 'to', value: 'loop' })
		expect(SAMPLE_MATRIX.rows[0]?.outcomes[0]).toEqual({ key: 'to', value: 'end' })
	})

	it('clones a matrix with a rewritten rationale without mutating the source matrix', () => {
		const mutated = cloneMatrixWithSpokenWhy(SAMPLE_MATRIX, 'sample-1', 'Updated why.')

		expect(mutated.rows[0]?.why).toBe('Updated why.')
		expect(SAMPLE_MATRIX.rows[0]?.why).toBe('Closes it.')
	})
})
