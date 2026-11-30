# @orkestrel/template

> A template registry, single-pass `{{name}}` filler, and compiled Jinja
> `TemplateTree` compiler, evaluator, canonical renderer, and safe AST
> projector into `@orkestrel/html` and `@orkestrel/markdown`.

Declare single-pass templates with `createTemplate` and manage collections by id
through `createTemplateManager`, or compile Jinja chat templates into an
immutable `TemplateTree` AST with `createTemplateTree` to evaluate values,
round-trip canonical source through `renderTemplate`, and project safely into
`@orkestrel/html` and `@orkestrel/markdown` (`templateToHTML`,
`templateToMarkdown`). Reach for `validate` where you need to know which
placeholders a single-pass fill would reject before you run it. Part of the
`@orkestrel` line.

## Install

```sh
npm install @orkestrel/template
```

## Requirements

- Node.js >= 22.18.0
- Runtime dependencies `@orkestrel/contract`, `@orkestrel/emitter`, `@orkestrel/html`, and `@orkestrel/markdown`

## Usage

```ts
import {
	createTemplate,
	createTemplateManager,
	createTemplateTree,
	templateToHTML,
	templateToMarkdown,
} from '@orkestrel/template'

const greeting = createTemplate({ name: 'greeting', content: 'Hi {{name}}' })
greeting.fill({ name: 'Ada' }) // 'Hi Ada'

const templates = createTemplateManager({ templates: [greeting] })
templates.fill(greeting.id, { name: 'Grace' }) // 'Hi Grace'

const tree = createTemplateTree({ source: '{% for user in users %}Hello {{ user }}!{% endfor %}' })
tree.evaluate({ users: ['Ada'] }) // 'Hello Ada!'
templateToHTML('Hi {{ user }}', { user: 'Ada' })
templateToMarkdown('# Hi {{ user }}', { user: 'Ada' })
```

An unresolved required placeholder is governed by `TemplateFillOptions.missing`,
which defaults to `'error'` and throws a `TemplateError` coded `MISSING`.
`'empty'` substitutes `''` instead, and `'literal'` re-emits the original
`{{name}}` token.

## Guide

For the full surface, see [`guides/template.md`](guides/template.md).

## License

MIT © [Orkestrel](https://github.com/orkestrel) — see [LICENSE](./LICENSE).
