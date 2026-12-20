/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
// @vitest-environment node
import { describe, expect, test } from 'vitest'
import { expectVueDiagnostic, typecheck } from './helpers/vueTypecheck.js'
import { NODE_FIXTURE_TEST_TIMEOUT_MS } from './helpers/nodeFixtureProcess.js'

const controls = [
  { name: 'Modal', props: ':model-value="true"', valid: 'valueOf()', invalid: 'toUpperCase()', code: '2339', wrongType: 'string' },
  { name: 'Tabs', props: ':tabs="[{ id: \'one\', label: \'One\' }]" model-value="one"', valid: 'toUpperCase()', invalid: 'toFixed(0)', code: '2551', wrongType: 'number' },
  { name: 'Input', props: '', valid: 'toUpperCase()', invalid: 'toFixed(0)', code: '2551', wrongType: 'number' },
  { name: 'PasswordInput', props: '', valid: 'toUpperCase()', invalid: 'toFixed(0)', code: '2551', wrongType: 'number' },
  { name: 'TagInput', props: '', valid: 'map(tag => tag.toUpperCase())', invalid: 'toUpperCase()', code: '2339', wrongType: 'string' },
  { name: 'Select', props: ':options="[]"', valid: 'toUpperCase()', invalid: 'toFixed(0)', code: '2551', wrongType: 'number' },
  { name: 'Toggle', props: '', valid: 'valueOf()', invalid: 'toUpperCase()', code: '2339', wrongType: 'string' },
  { name: 'Slider', props: '', valid: 'toFixed(0)', invalid: 'toUpperCase()', code: '2339', wrongType: 'string' },
]

describe('checked JavaScript listener bindings', () => {
  test('infers inline model payloads and native events without parameter annotations', async () => {
    const source = `<script setup>
${controls.map(({ name }) => `import ${name} from '@/components/common/${name}.vue'`).join('\n')}
import Button from '@/components/common/Button.vue'
</script>
<template>
${controls.map(({ name, props, valid }) => `<${name} ${props} :on-update:model-value.camel="value => value.${valid}" />`).join('\n')}
<Button :on-click.camel="event => event.preventDefault()">Save</Button>
<button :onClick="event => event.preventDefault()">Native</button>
<input :onInput="event => event.preventDefault()" />
</template>`
    expect(await typecheck(source)).toEqual({ status: 0, output: '' })
  }, NODE_FIXTURE_TEST_TIMEOUT_MS)

  test.each(controls)('rejects the wrong $name method-handler payload', async ({ name, props, wrongType }) => {
    expectVueDiagnostic(await typecheck(`<script setup>
import ${name} from '@/components/common/${name}.vue'
/** @param {${wrongType}} value */
function handle(value) { return value }
</script>
<template><${name} ${props} :on-update:model-value.camel="handle" /></template>`), '2322')
  }, NODE_FIXTURE_TEST_TIMEOUT_MS)

  test.each(controls)('rejects a wrong operation on the inferred $name inline payload', async ({ name, props, invalid, code }) => {
    expectVueDiagnostic(await typecheck(`<script setup>
import ${name} from '@/components/common/${name}.vue'
</script>
<template><${name} ${props} :on-update:model-value.camel="value => value.${invalid}" /></template>`), code)
  }, NODE_FIXTURE_TEST_TIMEOUT_MS)

  test('rejects a numeric callback for the shared Button mouse event', async () => {
    expectVueDiagnostic(await typecheck(`<script setup>
import Button from '@/components/common/Button.vue'
/** @param {number} value */
function handle(value) { return value }
</script>
<template><Button :on-click.camel="handle">Save</Button></template>`), '2322')
  }, NODE_FIXTURE_TEST_TIMEOUT_MS)

  test('rejects a string callback for a native input event', async () => {
    expectVueDiagnostic(await typecheck(`<script setup>
/** @param {string} value */
function handle(value) { return value }
</script>
<template><input :onInput="handle" /></template>`), '2322')
  }, NODE_FIXTURE_TEST_TIMEOUT_MS)

  test('rejects kebab-case listener keys on native DOM elements', async () => {
    expectVueDiagnostic(await typecheck(`<template><input :on-input="() => {}" /></template>`), '2353')
  }, NODE_FIXTURE_TEST_TIMEOUT_MS)
})
