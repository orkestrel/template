import { isTemplateDefinition, Template, templateDefinitionContract } from '@src/core'
import { seededRandom } from '@orkestrel/contract'
import { describe, expect, it } from 'vitest'

describe('templateDefinitionContract', () => {
	it('accepts valid minimal and full template definitions', () => {
		expect(
			templateDefinitionContract.is({
				id: 'greeting',
				name: 'greeting',
				content: 'Hi {{name}}',
				placeholders: [],
			}),
		).toBe(true)
		expect(
			templateDefinitionContract.is({
				id: 'greeting',
				name: 'greeting',
				content: 'Hi {{name}}',
				placeholders: [
					{
						name: 'name',
						path: ['user', 'name'],
						required: false,
						fallback: { text: 'Friend', count: 1 },
						description: 'Recipient name',
					},
				],
				summary: 'A greeting',
				description: 'Greets a user',
				category: 'social',
				tags: ['greeting'],
			}),
		).toBe(true)
	})

	it('rejects malformed definitions and reports structured faults', () => {
		const invalid = {
			id: '',
			name: 'greeting',
			content: 'Hi',
			placeholders: [{ name: 'x', fallback: Number.NaN }],
			extra: true,
		}
		expect(templateDefinitionContract.is(invalid)).toBe(false)
		expect(templateDefinitionContract.audit(invalid).length).toBeGreaterThan(0)
	})

	it('parses valid definitions and strips undeclared extra properties', () => {
		const parsed = templateDefinitionContract.parse({
			id: 'greeting',
			name: 'greeting',
			content: 'Hi {{name}}',
			placeholders: [{ name: 'name', extra: 'drop' }],
			extra: 'drop',
		})
		expect(parsed).toEqual({
			id: 'greeting',
			name: 'greeting',
			content: 'Hi {{name}}',
			placeholders: [{ name: 'name' }],
		})
		expect(isTemplateDefinition(parsed)).toBe(true)
	})

	it('matches isTemplateDefinition across 100 generated seeds and edge cases', () => {
		for (let seed = 0; seed < 100; seed += 1) {
			const generated = templateDefinitionContract.generate(seededRandom(seed))
			expect(templateDefinitionContract.is(generated)).toBe(true)
			expect(isTemplateDefinition(generated)).toBe(templateDefinitionContract.is(generated))
		}

		const cyclic: Record<string, unknown> = {}
		cyclic.self = cyclic
		const sparsePath: unknown[] = ['a']
		sparsePath[2] = 'b'
		const edgeCases: readonly unknown[] = [
			null,
			undefined,
			'string',
			[],
			{ id: '', name: 'n', content: '', placeholders: [] },
			{ id: 'id', name: '', content: '', placeholders: [] },
			{ id: 'id', name: 'n', content: '', placeholders: [{ name: '' }] },
			{ id: 'id', name: 'n', content: '', placeholders: [{ name: 'a', path: '' }] },
			{ id: 'id', name: 'n', content: '', placeholders: [{ name: 'a', path: [] }] },
			{ id: 'id', name: 'n', content: '', placeholders: [{ name: 'a', path: ['x', ''] }] },
			{ id: 'id', name: 'n', content: '', placeholders: [{ name: 'a', path: sparsePath }] },
			{ id: 'id', name: 'n', content: '', placeholders: [{ name: 'a', fallback: Number.NaN }] },
			{
				id: 'id',
				name: 'n',
				content: '',
				placeholders: [{ name: 'a', fallback: Number.POSITIVE_INFINITY }],
			},
			{ id: 'id', name: 'n', content: '', placeholders: [{ name: 'a', fallback: String }] },
			{ id: 'id', name: 'n', content: '', placeholders: [{ name: 'a', fallback: new Map() }] },
			{ id: 'id', name: 'n', content: '', placeholders: [{ name: 'a', fallback: cyclic }] },
			{ id: 'id', name: 'n', content: '', placeholders: [{ name: 'a', fallback: undefined }] },
			{ id: 'id', name: 'n', content: '', placeholders: [], summary: undefined },
			{ id: 'id', name: 'n', content: '', placeholders: [], extra: 1 },
		]
		for (const candidate of edgeCases) {
			expect(templateDefinitionContract.is(candidate)).toBe(isTemplateDefinition(candidate))
		}
	})

	it('accepts every definition produced by Template#definition', () => {
		const minimal = new Template({ name: 'greeting', content: 'Hi' }).definition()
		const full = new Template({
			id: 'greeting-1',
			name: 'greeting',
			content: 'Hi {{name}}',
			placeholders: [
				{
					name: 'name',
					path: ['user', 'name'],
					required: false,
					fallback: { name: 'Friend' },
					description: 'Recipient name',
				},
			],
			summary: 'A greeting',
			description: 'Greets a user',
			category: 'social',
			tags: ['greeting'],
		}).definition()

		expect(templateDefinitionContract.is(minimal)).toBe(true)
		expect(isTemplateDefinition(minimal)).toBe(true)
		expect(templateDefinitionContract.is(full)).toBe(true)
		expect(isTemplateDefinition(full)).toBe(true)
	})
})
