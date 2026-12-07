import type { ContractInterface } from '@orkestrel/contract'
import { createContract } from '@orkestrel/contract'
import { templateDefinitionShape } from './shapers.js'

/**
 * Compiles {@link templateDefinitionShape} into a {@link ContractInterface} — a guard, coercing parser, JSON Schema, and seeded generator.
 *
 * @example
 * ```ts
 * import { templateDefinitionContract } from '@orkestrel/template'
 *
 * templateDefinitionContract.is({
 * 	id: 'greeting',
 * 	name: 'greeting',
 * 	content: 'Hi {{name}}',
 * 	placeholders: [{ name: 'name' }],
 * }) // true
 * ```
 */
export const templateDefinitionContract: ContractInterface<unknown> =
	createContract(templateDefinitionShape)
