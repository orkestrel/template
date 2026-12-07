import type {
	MissingPolicy,
	TemplateFillValues,
	TemplateFillOptions,
	TemplateInterface,
	TemplateManagerEventMap,
	TemplateManagerInterface,
	TemplateManagerOptions,
	TemplateOptions,
	TemplateQuery,
	TemplateRegisterOptions,
	TemplateValidationResult,
} from '../types.js'
import type { EmitterInterface } from '@orkestrel/emitter'
import { isFunction, isString } from '@orkestrel/contract'
import { Emitter } from '@orkestrel/emitter'
import { DEFAULT_LOCALE, DEFAULT_MISSING_POLICY } from '../constants.js'
import { TemplateError } from '../errors.js'
import { Template } from './Template.js'

/**
 * Represents the template registry — a self-owning, id-keyed record-holder for
 * the {@link TemplateInterface} instances a consumer registers, looks up,
 * fills, and validates by id — implementing `TemplateManagerInterface`
 * exactly.
 *
 * @remarks
 * Singular and plural accessors, the batch `remove` overloads, and ownership
 * of the emitter all sit here. `register` accepts either a constructed {@link TemplateInterface} (kept
 * as-is, including its own `missing` / `locale` defaults) or a plain
 * {@link TemplateOptions} bag — constructed into a `Template` with this
 * manager's `missing` / `locale` defaults applied wherever the bag omits
 * them. A duplicate `id` throws a {@link TemplateError} coded `CONFLICT`
 * unless `options.replace` is `true`, in which case the existing entry is
 * overwritten. `options.templates` seeds the registry at construction without
 * emitting `register` — only calls to `register` after construction emit.
 * The batch `remove(ids)` form removes every present id and returns
 * `true` only when every listed id was present.
 *
 * @example
 * ```ts
 * import { TemplateManager } from '@src/core'
 *
 * const manager = new TemplateManager()
 * const instance = manager.register({ name: 'greeting', content: 'Hi {{name}}' })
 * manager.fill(instance.id, { name: 'Ada' }) // 'Hi Ada'
 * ```
 */
export class TemplateManager implements TemplateManagerInterface {
	readonly #templates = new Map<string, TemplateInterface>()
	readonly #emitter: Emitter<TemplateManagerEventMap>
	readonly #missing: MissingPolicy
	readonly #locale: string

	constructor(options?: TemplateManagerOptions) {
		const on = options?.on
		const error = options?.error
		this.#emitter = new Emitter<TemplateManagerEventMap>({
			...(on !== undefined ? { on } : {}),
			...(error !== undefined ? { error } : {}),
		})
		this.#missing = options?.missing ?? DEFAULT_MISSING_POLICY
		this.#locale = options?.locale ?? DEFAULT_LOCALE
		for (const template of options?.templates ?? []) {
			const instance = this.#instantiate(template)
			this.#templates.set(instance.id, instance)
		}
	}

	get emitter(): EmitterInterface<TemplateManagerEventMap> {
		return this.#emitter
	}

	get count(): number {
		return this.#templates.size
	}

	/**
	 * Registers a template — a constructed {@link TemplateInterface} (kept
	 * as-is) or a plain {@link TemplateOptions} bag (constructed into a
	 * `Template` with this manager's `missing` / `locale` defaults applied
	 * wherever the bag omits them).
	 *
	 * @param template - The template instance or options to register
	 * @param options - `replace` — overwrite an existing entry sharing the same id instead of throwing
	 * @returns The registered {@link TemplateInterface}
	 * @throws {@link TemplateError} Thrown when the id is already registered and `options.replace` is not `true` (coded `CONFLICT`), or when an options bag declares an invalid `id`, `name`, or placeholder `name`, `path`, or `fallback` (coded `INVALID`)
	 *
	 * @example
	 * ```ts
	 * const instance = manager.register({ id: 'greeting', name: 'greeting', content: 'Hi {{name}}' })
	 * ```
	 */
	register(
		template: TemplateInterface | TemplateOptions,
		options?: TemplateRegisterOptions,
	): TemplateInterface {
		const instance = this.#instantiate(template)
		const existing = this.#templates.get(instance.id)
		if (existing !== undefined && options?.replace !== true) {
			throw new TemplateError('CONFLICT', `Template already registered: ${instance.id}`, {
				id: instance.id,
			})
		}
		this.#templates.set(instance.id, instance)
		this.#emitter.emit('register', instance)
		return instance
	}

	/**
	 * Returns one registered {@link TemplateInterface} by id.
	 *
	 * @param id - The template id
	 * @returns The registered {@link TemplateInterface}, or `undefined` when `id` is unregistered
	 */
	template(id: string): TemplateInterface | undefined {
		return this.#templates.get(id)
	}

	/**
	 * Lists every registered template.
	 *
	 * @returns A snapshot array of every registered {@link TemplateInterface}
	 */
	templates(): readonly TemplateInterface[] {
		return [...this.#templates.values()]
	}

	/**
	 * Filters registered templates by `name`, `category`, and `tag` — every
	 * supplied field must match.
	 *
	 * @param query - The {@link TemplateQuery} to filter by; omit for every registered template
	 * @returns The matching templates
	 */
	find(query?: TemplateQuery): readonly TemplateInterface[] {
		if (query === undefined) return this.templates()
		return this.templates().filter((instance) => {
			if (query.name !== undefined && instance.name !== query.name) return false
			if (query.category !== undefined && instance.category !== query.category) return false
			if (query.tag !== undefined && !(instance.tags ?? []).includes(query.tag)) return false
			return true
		})
	}

	/**
	 * Tests whether a template id is registered.
	 *
	 * @param id - The template id
	 * @returns True if `id` is registered; false otherwise
	 */
	has(id: string): boolean {
		return this.#templates.has(id)
	}

	/**
	 * Removes one, several, or every registered template.
	 *
	 * @remarks
	 * `remove()` removes every registered template, emitting `remove` once per
	 * instance. `remove(id)` removes one template by id, emitting `remove` and
	 * returning `true` when it existed, `false` otherwise. `remove(ids)`
	 * removes every listed id that is present, emitting `remove` once per
	 * removed instance, and returns `true` only when every listed id was
	 * present.
	 *
	 * @param target - Omit to remove all, a single id, or a list of ids
	 * @returns `boolean` for the single-id / list-of-ids forms; `void` for the remove-all form
	 */
	// `readonly string[]` is not assignable to `id: string`, so a list resolves to the
	// batch signature whatever order the signatures are declared in.
	remove(ids: readonly string[]): boolean
	remove(id: string): boolean
	remove(): void
	remove(target?: string | readonly string[]): boolean | void {
		if (target === undefined) {
			for (const instance of this.#templates.values()) this.#emitter.emit('remove', instance)
			this.#templates.clear()
			return
		}
		if (isString(target)) {
			const instance = this.#templates.get(target)
			if (instance === undefined) return false
			this.#templates.delete(target)
			this.#emitter.emit('remove', instance)
			return true
		}
		return this.#remove(target).reduce((all, removed) => removed && all, true)
	}

	/** Removes every registered template, emitting `clear`. */
	clear(): void {
		this.#templates.clear()
		this.#emitter.emit('clear')
	}

	/**
	 * Tears down the registry: drops every registered template and destroys the
	 * owned emitter. Idempotent.
	 *
	 * @remarks
	 * Teardown is not an observable registry operation and the emitter is being
	 * released, so this emits neither `clear` nor `remove`. The emitter is torn
	 * down last, after the registry is dropped.
	 *
	 * @example
	 * ```ts
	 * const manager = new TemplateManager()
	 * manager.destroy()
	 * manager.emitter.destroyed // true
	 * ```
	 */
	destroy(): void {
		this.#templates.clear()
		this.#emitter.destroy()
	}

	/**
	 * Fills a registered template by id.
	 *
	 * @param id - The template id
	 * @param values - The values tokens resolve against
	 * @param options - Per-call overrides for the template's `missing` / `locale` defaults
	 * @returns The substituted content
	 * @throws {@link TemplateError} coded `NOTFOUND` when `id` is unknown
	 * @throws {@link TemplateError} Thrown when a required placeholder stays unresolved under the `'error'` policy (coded `MISSING`)
	 */
	fill(id: string, values?: TemplateFillValues, options?: TemplateFillOptions): string {
		return this.#require(id).fill(values, options)
	}

	/**
	 * Validates values against a registered template by id.
	 *
	 * @param id - The template id
	 * @param values - The values to check
	 * @returns The {@link TemplateValidationResult}
	 * @throws {@link TemplateError} coded `NOTFOUND` when `id` is unknown
	 */
	validate(id: string, values?: TemplateFillValues): TemplateValidationResult {
		return this.#require(id).validate(values)
	}

	/**
	 * Projects a registered template's parameters by id.
	 *
	 * @param id - The template id
	 * @returns The compiled parameters record, or `undefined` when the template has none
	 * @throws {@link TemplateError} coded `NOTFOUND` when `id` is unknown
	 */
	parameters(id: string): Readonly<Record<string, unknown>> | undefined {
		return this.#require(id).parameters()
	}

	#instantiate(template: TemplateInterface | TemplateOptions): TemplateInterface {
		if (this.#isInstance(template)) return template
		return new Template({
			...template,
			missing: template.missing ?? this.#missing,
			locale: template.locale ?? this.#locale,
		})
	}

	*#remove(target: readonly string[]): Generator<boolean> {
		for (const id of target) {
			const instance = this.#templates.get(id)
			if (instance === undefined) {
				yield false
				continue
			}
			this.#templates.delete(id)
			this.#emitter.emit('remove', instance)
			yield true
		}
	}

	// A TemplateOptions bag is plain data with no `fill` / `validate` /
	// `parameters` methods; a TemplateInterface instance always exposes all three.
	#isInstance(template: TemplateInterface | TemplateOptions): template is TemplateInterface {
		return (
			'fill' in template &&
			isFunction(template.fill) &&
			'validate' in template &&
			isFunction(template.validate) &&
			'parameters' in template &&
			isFunction(template.parameters)
		)
	}

	// Every by-id operation that needs a template to proceed shares this lookup.
	// The `template` accessor deliberately does not, and returns `undefined`.
	#require(id: string): TemplateInterface {
		const instance = this.#templates.get(id)
		if (instance === undefined) {
			throw new TemplateError('NOTFOUND', `Unknown template id: ${id}`, { id })
		}
		return instance
	}
}
