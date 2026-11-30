# Template

How does `TemplateManager` transition across lifecycle events and how does `Template#fill` resolve placeholders under each missing policy?

## Reading

- Each row is one rule: all non-blank condition cells must match for the row to fire.
- Blank condition cells impose no restriction on that column.
- `holds` rows describe implemented behavior verified against `'ruled'` and `'today'`.
- `owed <unit>` rows record target behavior not yet delivered; `out` rows are retired.

## Axes

| column   | part      | from                                              |
| -------- | --------- | ------------------------------------------------- |
| surface  | condition | `manager` or `fill`                               |
| from     | condition | `TemplateManager` lifecycle state                 |
| event    | condition | `TemplateManager` operation or lookup             |
| guard    | condition | whether target template id is present or absent   |
| declared | condition | whether `TemplatePlaceholder` declares the token  |
| required | condition | whether the placeholder is required               |
| fallback | condition | whether `TemplatePlaceholder.fallback` is defined |
| value    | condition | whether fill values resolve the token             |
| missing  | condition | `MissingPolicy` (`error`, `empty`, `literal`)     |
| to       | outcome   | resulting `TemplateManager` lifecycle state       |
| outcome  | outcome   | operation result, error code, or fill output      |
| emits    | outcome   | `TemplateManagerEventMap` event or `none`         |

## Manager lifecycle

| id          | surface | from       | event           | guard         | to         | outcome    | emits    | why                                                                                                              | state | today |
| ----------- | ------- | ---------- | --------------- | ------------- | ---------- | ---------- | -------- | ---------------------------------------------------------------------------------------------------------------- | ----- | ----- |
| template-1  | manager | absent     | register        |               | registered | registered | register | Registers a template when target is absent and emits register.                                                   | holds |       |
| template-2  | manager | absent     | registerReplace |               | registered | registered | register | Registers a template with replace when target is absent and emits register.                                      | holds |       |
| template-3  | manager | absent     | remove          |               | absent     | absent     | "none"   | Returns false without emitting when removing an absent target.                                                   | holds |       |
| template-4  | manager | absent     | clear           |               | absent     | cleared    | clear    | Clears the registry from absent state and emits clear.                                                           | holds |       |
| template-5  | manager | absent     | destroy         |               | destroyed  | destroyed  | "none"   | Tears down the registry from absent state and emits nothing.                                                     | holds |       |
| template-6  | manager | absent     | fill            |               | absent     | NOTFOUND   | "none"   | Throws NOTFOUND when filling an absent target.                                                                   | holds |       |
| template-7  | manager | absent     | validate        |               | absent     | NOTFOUND   | "none"   | Throws NOTFOUND when validating an absent target.                                                                | holds |       |
| template-8  | manager | absent     | parameters      |               | absent     | NOTFOUND   | "none"   | Throws NOTFOUND when projecting parameters for an absent target.                                                 | holds |       |
| template-9  | manager | absent     | templateLookup  |               | absent     | absent     | "none"   | Returns undefined when looking up an absent target.                                                              | holds |       |
| template-10 | manager | registered | register        |               | registered | CONFLICT   | "none"   | Throws CONFLICT without replacing or emitting when registering a present target without replace.                 | holds |       |
| template-11 | manager | registered | registerReplace |               | registered | replaced   | register | Overwrites a present target when replace is true and emits register.                                             | holds |       |
| template-12 | manager | registered | remove          |               | absent     | removed    | remove   | Removes a present target, transitions to absent, and emits remove.                                               | holds |       |
| template-13 | manager | registered | clear           |               | absent     | cleared    | clear    | Clears every entry from registered state, transitions to absent, and emits clear.                                | holds |       |
| template-14 | manager | registered | destroy         |               | destroyed  | destroyed  | "none"   | Drops every entry and destroys the emitter without emitting remove or clear.                                     | holds |       |
| template-15 | manager | registered | fill            |               | registered | filled     | "none"   | Fills a present target without emitting.                                                                         | holds |       |
| template-16 | manager | registered | validate        |               | registered | validated  | "none"   | Validates a present target without emitting.                                                                     | holds |       |
| template-17 | manager | registered | parameters      |               | registered | projected  | "none"   | Projects parameters for a present target without emitting.                                                       | holds |       |
| template-18 | manager | registered | templateLookup  |               | registered | found      | "none"   | Returns the registered instance for a present target.                                                            | holds |       |
| template-19 | manager | destroyed  | register        | targetAbsent  | destroyed  | registered | "none"   | Stores the template while staying destroyed and emits nothing because the emitter is destroyed.                  | holds |       |
| template-20 | manager | destroyed  | registerReplace | targetAbsent  | destroyed  | registered | "none"   | Stores the template with replace while staying destroyed and emits nothing because the emitter is destroyed.     | holds |       |
| template-21 | manager | destroyed  | remove          | targetAbsent  | destroyed  | absent     | "none"   | Returns false in destroyed state when target is absent and emits nothing.                                        | holds |       |
| template-22 | manager | destroyed  | fill            | targetAbsent  | destroyed  | NOTFOUND   | "none"   | Throws NOTFOUND in destroyed state when target is absent.                                                        | holds |       |
| template-23 | manager | destroyed  | validate        | targetAbsent  | destroyed  | NOTFOUND   | "none"   | Throws NOTFOUND in destroyed state when target is absent.                                                        | holds |       |
| template-24 | manager | destroyed  | parameters      | targetAbsent  | destroyed  | NOTFOUND   | "none"   | Throws NOTFOUND in destroyed state when target is absent.                                                        | holds |       |
| template-25 | manager | destroyed  | templateLookup  | targetAbsent  | destroyed  | absent     | "none"   | Returns undefined in destroyed state when target is absent.                                                      | holds |       |
| template-26 | manager | destroyed  | register        | targetPresent | destroyed  | CONFLICT   | "none"   | Throws CONFLICT in destroyed state when target is present without replace.                                       | holds |       |
| template-27 | manager | destroyed  | registerReplace | targetPresent | destroyed  | replaced   | "none"   | Overwrites a present target with replace while staying destroyed and emits nothing because emitter is destroyed. | holds |       |
| template-28 | manager | destroyed  | remove          | targetPresent | destroyed  | removed    | "none"   | Removes a present target while staying destroyed and emits nothing because the emitter is destroyed.             | holds |       |
| template-29 | manager | destroyed  | fill            | targetPresent | destroyed  | filled     | "none"   | Fills a present target while staying destroyed without emitting.                                                 | holds |       |
| template-30 | manager | destroyed  | validate        | targetPresent | destroyed  | validated  | "none"   | Validates a present target while staying destroyed without emitting.                                             | holds |       |
| template-31 | manager | destroyed  | parameters      | targetPresent | destroyed  | projected  | "none"   | Projects parameters for a present target while staying destroyed without emitting.                               | holds |       |
| template-32 | manager | destroyed  | templateLookup  | targetPresent | destroyed  | found      | "none"   | Returns the stored instance in destroyed state when target is present.                                           | holds |       |
| template-33 | manager | destroyed  | clear           |               | destroyed  | cleared    | "none"   | Clears any entries while staying destroyed and emits nothing because the emitter is destroyed.                   | holds |       |
| template-34 | manager | destroyed  | destroy         |               | destroyed  | destroyed  | "none"   | Remains destroyed idempotently and emits nothing.                                                                | holds |       |

## Placeholder fill

| id          | surface | declared  | required | fallback | value   | missing        | outcome  | why                                                                                                                                         | state | today |
| ----------- | ------- | --------- | -------- | -------- | ------- | -------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ----- | ----- |
| template-35 | fill    | no        | yes      | absent   | present |                | value    | Substitutes a present value for an undeclared token with absent fallback.                                                                   | holds |       |
| template-36 | fill    | yes       |          |          | present |                | value    | Substitutes a present value for a declared placeholder.                                                                                     | holds |       |
| template-37 | fill    | yes       |          | present  | absent  |                | fallback | Substitutes the declared fallback when the value is absent.                                                                                 | holds |       |
| template-38 | fill    | yes       | no       | absent   | absent  | error \| empty | empty    | Substitutes an empty string for an optional declared placeholder with absent fallback and absent value under error or empty missing policy. | holds |       |
| template-39 | fill    | yes       | no       | absent   | absent  | literal        | literal  | Re-emits the original token for an optional declared placeholder with absent fallback and absent value under literal missing policy.        | holds |       |
| template-40 | fill    | yes \| no | yes      | absent   | absent  | error          | MISSING  | Throws MISSING for a required placeholder with absent fallback and absent value under error missing policy.                                 | holds |       |
| template-41 | fill    | yes \| no | yes      | absent   | absent  | empty          | empty    | Substitutes an empty string for a required placeholder with absent fallback and absent value under empty missing policy.                    | holds |       |
| template-42 | fill    | yes \| no | yes      | absent   | absent  | literal        | literal  | Re-emits the original token for a required placeholder with absent fallback and absent value under literal missing policy.                  | holds |       |
