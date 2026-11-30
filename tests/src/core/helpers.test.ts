import type { TemplatePlaceholder } from '@src/core'
import {
	createTemplate,
	fillTemplate,
	formatValue,
	isTemplateError,
	resolveSafeField,
	resolveToken,
} from '@src/core'
import { captureError } from '@orkestrel/test'
import { describe, expect, it } from 'vitest'

// The template fill engine's pure leaves — every function is referentially
// transparent, so most tests double-invoke to pin run-twice determinism
// directly.

describe('fillTemplate — bare interpolation (no declared placeholders, missing: empty)', () => {
	it('resolves a dotted {{path}} token against a nested record', () => {
		expect(
			fillTemplate('City: {{address.city}}', { address: { city: 'Reno' } }, { missing: 'empty' }),
		).toBe('City: Reno')
	})

	it('renders a finite number with en-US thousands grouping (5010 -> 5,010)', () => {
		expect(fillTemplate('Limit is {{limit}}', { limit: 5010 }, { missing: 'empty' })).toBe(
			'Limit is 5,010',
		)
	})

	it('renders an unresolved path as the empty string', () => {
		expect(fillTemplate('Missing {{gone}}', {}, { missing: 'empty' })).toBe('Missing ')
		expect(fillTemplate('Missing {{a.b.c}}', {}, { missing: 'empty' })).toBe('Missing ')
	})

	it('renders a resolved null value as the literal string "null"', () => {
		expect(fillTemplate('Value: {{value}}', { value: null }, { missing: 'empty' })).toBe(
			'Value: null',
		)
	})

	it('is deterministic across repeated calls', () => {
		const content = 'Limit is {{limit}}, city {{address.city}}'
		const values = { limit: 5010, address: { city: 'Reno' } }
		expect(fillTemplate(content, values, { missing: 'empty' })).toBe(
			fillTemplate(content, values, { missing: 'empty' }),
		)
	})
})

describe('fillTemplate — token-class limit', () => {
	it('leaves a token containing "{" unsubstituted, because the FILL_PATTERN token class [^{}] cannot match it', () => {
		// The [^{}] token class excludes `{`, so the inner brace breaks the match
		// and the outer `{{` never resolves as a fill token.
		const content = '{{a{b}}'
		const result = fillTemplate(content, {}, { missing: 'empty' })
		expect(result).toBe(content)
	})
})

describe('fillTemplate — missing policies', () => {
	it('substitutes an empty string for an unresolved required placeholder under "empty"', () => {
		expect(fillTemplate('Hi {{name}}', {}, { missing: 'empty' })).toBe('Hi ')
	})

	it('re-emits the original {{name}} token verbatim under "literal"', () => {
		expect(fillTemplate('Hi {{name}}', {}, { missing: 'literal' })).toBe('Hi {{name}}')
	})

	it('throws one TemplateError coded MISSING listing every unresolved token in first-appearance order under "error"', () => {
		expect(() => fillTemplate('{{a}} and {{b}} and {{a}}', {})).toThrow(
			'Missing required placeholder(s): a, b',
		)

		const error = captureError(() => fillTemplate('{{a}} and {{b}} and {{a}}', {}))

		expect(isTemplateError(error) && error.code === 'MISSING').toBe(true)
		expect(isTemplateError(error) ? error.context?.missing : undefined).toEqual(['a', 'b'])
		expect(isTemplateError(error) ? error.message.includes('a') : false).toBe(true)
		expect(isTemplateError(error) ? error.message.includes('b') : false).toBe(true)
	})

	it('defaults to the "error" policy when options are omitted', () => {
		expect(() => fillTemplate('Hi {{name}}', {})).toThrow('Missing required placeholder(s): name')
	})

	it('never adds an optional declared placeholder (required: false) to the "error" collection', () => {
		const placeholders: readonly TemplatePlaceholder[] = [{ name: 'nickname', required: false }]
		expect(fillTemplate('Hi {{nickname}}', {}, { placeholders })).toBe('Hi ')
	})
})

describe('fillTemplate — fallback precedence', () => {
	it('prefers a provided value over a declared fallback', () => {
		const placeholders: readonly TemplatePlaceholder[] = [{ name: 'city', fallback: 'Nowhere' }]
		expect(fillTemplate('City: {{city}}', { city: 'Reno' }, { placeholders })).toBe('City: Reno')
	})

	it('prefers a declared fallback over the missing policy', () => {
		const placeholders: readonly TemplatePlaceholder[] = [
			{ name: 'city', fallback: 'Nowhere', required: false },
		]
		expect(fillTemplate('City: {{city}}', {}, { placeholders, missing: 'error' })).toBe(
			'City: Nowhere',
		)
	})

	it('applies the missing policy when no fallback is declared', () => {
		const placeholders: readonly TemplatePlaceholder[] = [{ name: 'city' }]
		expect(fillTemplate('City: {{city}}', {}, { placeholders, missing: 'empty' })).toBe('City: ')
	})
})

describe('fillTemplate — dotted paths and declared placeholder.path', () => {
	it('resolves a declared placeholder.path over the token-split-on-dot default', () => {
		const placeholders: readonly TemplatePlaceholder[] = [
			{ name: 'town', path: ['address', 'city'] },
		]
		expect(fillTemplate('Town: {{town}}', { address: { city: 'Reno' } }, { placeholders })).toBe(
			'Town: Reno',
		)
	})

	it('prefers a nested record over a flat dotted-key literal for the same token (pinned current behavior)', () => {
		const values = { 'a.b': 'flat-value', a: { b: 'nested-value' } }
		expect(fillTemplate('{{a.b}}', values, { missing: 'empty' })).toBe('nested-value')
	})
})

describe('fillTemplate — prototype-pollution guard', () => {
	it('ignores an unsafe segment anywhere in the path and keeps Object.prototype clean', () => {
		expect(fillTemplate('{{__proto__.x}}', {}, { missing: 'empty' })).toBe('')
		expect(fillTemplate('{{constructor.prototype.y}}', {}, { missing: 'empty' })).toBe('')
		expect(Object.getOwnPropertyDescriptor(Object.prototype, 'x')).toBeUndefined()
		expect(Object.getOwnPropertyDescriptor(Object.prototype, 'y')).toBeUndefined()
		expect(Reflect.get({}, 'x')).toBeUndefined()
	})

	it('ignores an unsafe segment in a declared placeholder.path', () => {
		const placeholders: readonly TemplatePlaceholder[] = [
			{ name: 'evil', path: ['__proto__', 'polluted'] },
		]
		expect(fillTemplate('{{evil}}', {}, { placeholders, missing: 'empty' })).toBe('')
		expect(Object.getOwnPropertyDescriptor(Object.prototype, 'polluted')).toBeUndefined()
	})
})

describe('fillTemplate — escape sequences', () => {
	it('emits a literal {{ for an escaped \\{{', () => {
		expect(fillTemplate('literal \\{{ brace', {}, { missing: 'empty' })).toBe('literal {{ brace')
	})

	it('mixes an escaped literal with a real token in one string', () => {
		expect(fillTemplate('\\{{ Hi {{name}}', { name: 'Ada' })).toBe('{{ Hi Ada')
	})
})

describe('fillTemplate — repeated / unicode / whitespace tokens', () => {
	it('substitutes a repeated token consistently', () => {
		expect(fillTemplate('{{name}} and {{name}} again', { name: 'Ada' })).toBe('Ada and Ada again')
	})

	it('resolves a unicode value and an internal-whitespace token', () => {
		expect(fillTemplate('Hi {{ name }}', { name: 'Adaé' })).toBe('Hi Adaé')
	})
})

describe('fillTemplate — value coercion', () => {
	it('formats finite numbers with grouping and String-coerces -0, NaN, and Infinity', () => {
		expect(fillTemplate('{{n}}', { n: 5010 }, { missing: 'empty' })).toBe('5,010')
		expect(fillTemplate('{{n}}', { n: -0 }, { missing: 'empty' })).toBe('-0')
		expect(fillTemplate('{{n}}', { n: Number.NaN }, { missing: 'empty' })).toBe('NaN')
		expect(fillTemplate('{{n}}', { n: Number.POSITIVE_INFINITY }, { missing: 'empty' })).toBe(
			'Infinity',
		)
	})

	it('coerces boolean and object values with String', () => {
		expect(fillTemplate('{{b}}', { b: true }, { missing: 'empty' })).toBe('true')
		expect(fillTemplate('{{o}}', { o: { toString: () => 'obj' } }, { missing: 'empty' })).toBe(
			'obj',
		)
	})
})

describe('fillTemplate — empty inputs', () => {
	it('returns empty content for empty input', () => {
		expect(fillTemplate('', {})).toBe('')
	})

	it('returns content unchanged when values are empty and no tokens appear', () => {
		expect(fillTemplate('no tokens here', {})).toBe('no tokens here')
	})
})

describe('fillTemplate — adversarial input', () => {
	it('completes a pathological run of unmatched braces without catastrophic backtracking', () => {
		const content = `${'{'.repeat(50_000)}{{name}}`
		const start = performance.now()
		const result = fillTemplate(content, { name: 'Ada' })
		const elapsed = performance.now() - start
		expect(result.endsWith('Ada')).toBe(true)
		expect(elapsed).toBeLessThan(2000)
	})
})

describe('fillTemplate — single-pass proof', () => {
	it('never re-scans a substituted value containing {{b}} for substitution', () => {
		expect(fillTemplate('{{a}}', { a: '{{b}}', b: 'nope' }, { missing: 'empty' })).toBe('{{b}}')
	})
})

describe('formatValue', () => {
	it('formats a finite number with locale grouping and String-coerces everything else', () => {
		expect(formatValue(5010, 'en-US')).toBe('5,010')
		expect(formatValue(null, 'en-US')).toBe('null')
		expect(formatValue(undefined, 'en-US')).toBe('undefined')
		expect(formatValue('text', 'en-US')).toBe('text')
	})
})

describe('resolveSafeField', () => {
	it('resolves a nested path happy path', () => {
		expect(resolveSafeField({ a: { b: 1 } }, ['a', 'b'])).toBe(1)
	})

	it('refuses a __proto__-containing path, returning undefined', () => {
		expect(resolveSafeField({}, ['__proto__', 'x'])).toBeUndefined()
	})
})

describe('fillTemplate — ReDoS regression (R4)', () => {
	it('completes quickly on an unclosed "{{" + a long whitespace run', () => {
		const content = `{{${' '.repeat(1_000_000)}`
		const start = performance.now()
		const result = fillTemplate(content, { name: 'x' }, { missing: 'empty' })
		const elapsed = performance.now() - start
		expect(typeof result).toBe('string')
		expect(elapsed).toBeLessThan(2000)
	})
})

describe('fillTemplate — token trimming after match (R4)', () => {
	it('still resolves the trimmed token "name" for "{{ name }}"', () => {
		expect(fillTemplate('Hi {{ name }}', { name: 'Ada' })).toBe('Hi Ada')
	})
})

describe('fillTemplate — escape and unsafe-token pinning (M2/L4/L3/R5)', () => {
	it('renders the literal {{name}} for an escaped \\{{name}} (M2)', () => {
		expect(fillTemplate('\\{{name}}', { name: 'Ada' })).toBe('{{name}}')
	})

	it('leaves bare {{constructor}} and {{prototype}} unresolved and keeps Object.prototype clean (L4)', () => {
		expect(fillTemplate('{{constructor}}', {}, { missing: 'empty' })).toBe('')
		expect(fillTemplate('{{prototype}}', {}, { missing: 'empty' })).toBe('')
		expect(Object.getOwnPropertyDescriptor(Object.prototype, 'constructor')?.value).toBe(Object)
		expect(Object.getOwnPropertyDescriptor(Object.prototype, 'prototype')).toBeUndefined()
	})

	it('leaves a whitespace-only {{   }} token unresolved (L3)', () => {
		expect(fillTemplate('{{   }}', {}, { missing: 'empty' })).toBe('')
	})

	it('substitutes the fallback without throwing under "error" when required is true with a declared fallback (R5)', () => {
		const placeholders: readonly TemplatePlaceholder[] = [
			{ name: 'name', required: true, fallback: 'Friend' },
		]
		expect(fillTemplate('Hi {{name}}', {}, { placeholders, missing: 'error' })).toBe('Hi Friend')
	})
})

describe('resolveToken', () => {
	it('resolves an undeclared token by splitting it on "." and marks it required', () => {
		expect(resolveToken({ name: 'Ada' }, [], 'name')).toEqual({
			value: 'Ada',
			declared: undefined,
			required: true,
		})
		expect(resolveToken({ address: { city: 'Reno' } }, [], 'address.city').value).toBe('Reno')
	})

	it('prefers a declared placeholder.path over the token-split default', () => {
		const declared: TemplatePlaceholder = { name: 'town', path: ['address', 'city'] }
		expect(resolveToken({ address: { city: 'Reno' } }, [declared], 'town')).toEqual({
			value: 'Reno',
			declared,
			required: true,
		})
	})

	it('reports required false only for a declared placeholder carrying required: false', () => {
		const optional: TemplatePlaceholder = { name: 'nickname', required: false }
		const explicit: TemplatePlaceholder = { name: 'city', required: true }
		expect(resolveToken({}, [optional], 'nickname').required).toBe(false)
		expect(resolveToken({}, [explicit], 'city').required).toBe(true)
		expect(resolveToken({}, [], 'city').required).toBe(true)
	})

	it('leaves a declared fallback on `declared` rather than applying it to `value`', () => {
		const declared: TemplatePlaceholder = { name: 'city', fallback: 'Nowhere' }
		const resolution = resolveToken({}, [declared], 'city')
		expect(resolution.value).toBeUndefined()
		expect(resolution.declared?.fallback).toBe('Nowhere')
	})

	it('refuses an unsafe path segment, resolving to undefined', () => {
		expect(resolveToken({}, [], '__proto__.polluted').value).toBeUndefined()
		const declared: TemplatePlaceholder = { name: 'evil', path: ['constructor', 'prototype'] }
		expect(resolveToken({}, [declared], 'evil').value).toBeUndefined()
	})

	it('is deterministic across repeated calls', () => {
		const placeholders: readonly TemplatePlaceholder[] = [{ name: 'city' }]
		const values = { city: 'Reno' }
		expect(resolveToken(values, placeholders, 'city')).toEqual(
			resolveToken(values, placeholders, 'city'),
		)
	})

	it('answers the same rule fillTemplate and Template#validate both apply', () => {
		const placeholders: readonly TemplatePlaceholder[] = [{ name: 'city' }]
		const instance = createTemplate({ name: 'card', content: 'City: {{city}}', placeholders })
		expect(resolveToken({}, placeholders, 'city').required).toBe(true)
		expect(instance.validate({}).missing).toEqual(['city'])
		expect(() => fillTemplate('City: {{city}}', {}, { placeholders })).toThrow(
			'Missing required placeholder(s): city',
		)
	})
})
