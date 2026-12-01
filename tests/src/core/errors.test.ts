import { TEMPLATE_ERROR_CODES, TemplateError, isTemplateError } from '@src/core'
import { describe, expect, it } from 'vitest'

describe('isTemplateError', () => {
	it('accepts every expanded error code on a branded TemplateError', () => {
		for (const code of TEMPLATE_ERROR_CODES) {
			const error = new TemplateError(code, `Failed with ${code}`, { code })
			expect(isTemplateError(error)).toBe(true)
		}
	})

	it('refuses unbranded errors and transparent proxies', () => {
		const plain = Object.assign(new Error('nope'), { code: 'FORMAT' })
		const branded = new TemplateError('FORMAT', 'bad syntax')
		const proxied = new Proxy(branded, {})
		expect(isTemplateError(plain)).toBe(false)
		expect(isTemplateError(proxied)).toBe(false)
	})

	it('accepts a class-instance context', () => {
		class Context {
			readonly [key: string]: unknown
			readonly offset = 8
		}

		const context: Readonly<Record<string, unknown>> = new Context()
		const error = new TemplateError('INVALID', 'invalid', context)
		expect(isTemplateError(error)).toBe(true)
	})

	it('accepts a callable context', () => {
		const members: Readonly<Record<string, unknown>> = { offset: 8 }
		const context = Object.assign(() => undefined, members)
		const error = new TemplateError('INVALID', 'invalid', context)
		expect(isTemplateError(error)).toBe(true)
	})
})
