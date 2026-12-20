/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program. If not, see <https://www.gnu.org/licenses/>.
 */

import globals from 'globals';
import securityPlugin from 'eslint-plugin-security';
import nPlugin from 'eslint-plugin-n';

const jestGlobals = {
  afterAll: 'readonly',
  afterEach: 'readonly',
  beforeAll: 'readonly',
  beforeEach: 'readonly',
  describe: 'readonly',
  expect: 'readonly',
  it: 'readonly',
  jest: 'readonly',
  test: 'readonly',
};

const unusedVarsRule = ['error', {
  argsIgnorePattern: '^_',
  varsIgnorePattern: '^_',
  caughtErrorsIgnorePattern: '^_',
}];

// express-rate-limit 8.7.6 deprecated its default export and logs a DeprecationWarning when it is used.
const restrictedImportsRule = ['error', {
  paths: [{
    name: 'express-rate-limit',
    importNames: ['default'],
    message: "Use the named export: import { rateLimit } from 'express-rate-limit'.",
  }],
}];
// no-restricted-imports does not see import(); a dynamic import would reach the deprecated default as .default.
const dynamicRateLimitImport = {
  selector: "ImportExpression[source.value='express-rate-limit']",
  message: "Import the named export statically: import { rateLimit } from 'express-rate-limit'.",
};

export default [
  {
    ignores: ['node_modules/**', 'coverage/**'],
  },
  {
    linterOptions: {
      reportUnusedDisableDirectives: 'error',
    },
  },
  {
    files: ['src/**/*.mjs'],
    ignores: ['src/__tests__/**'],
    plugins: {
      security: securityPlugin,
      n: nPlugin,
    },
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: {
        ...globals.node,
      },
    },
    rules: {
      'security/detect-eval-with-expression': 'error',
      'security/detect-new-buffer': 'error',
      'security/detect-buffer-noassert': 'error',
      'security/detect-child-process': 'warn',
      'security/detect-bidi-characters': 'error',
      'security/detect-invisible-characters': 'error',
      'security/detect-object-injection': 'off',
      'security/detect-non-literal-regexp': 'warn',
      'security/detect-non-literal-fs-filename': 'warn',
      'security/detect-unsafe-regex': 'warn',
      'security/detect-non-literal-require': 'warn',
      'security/detect-disable-mustache-escape': 'off',
      'security/detect-no-csrf-before-method-override': 'error',
      'security/detect-possible-timing-attacks': 'warn',
      'security/detect-pseudoRandomBytes': 'error',
      'no-unused-vars': unusedVarsRule,
      'no-undef': 'error',
      'no-constant-binary-expression': 'error',
      'no-promise-executor-return': 'error',
      'no-self-compare': 'error',
      'no-template-curly-in-string': 'error',
      'no-unreachable-loop': 'error',
      'no-unsafe-optional-chaining': 'error',
      'valid-typeof': 'error',
      'eqeqeq': ['error', 'always', { null: 'ignore' }],
      'no-console': 'error',
      'n/prefer-node-protocol': 'error',
      'n/no-unsupported-features/node-builtins': ['error', { allowExperimental: true }],
      'n/no-unsupported-features/es-builtins': 'error',
      'n/no-unsupported-features/es-syntax': ['error', { ignores: ['modules'] }],
      'n/no-deprecated-api': 'error',
      'n/no-missing-import': 'error',
      'n/no-extraneous-import': 'error',
      'n/no-process-exit': 'error',
      'n/no-exports-assign': 'error',
      'n/no-extraneous-require': 'error',
      'n/no-missing-require': 'error',
      'n/process-exit-as-throw': 'error',
      'n/hashbang': 'error',
      'n/no-unpublished-import': 'error',
      'n/no-unpublished-require': 'error',
      'no-restricted-imports': restrictedImportsRule,
      'no-restricted-syntax': [
        'error',
        {
          selector: 'ExportDefaultDeclaration > NewExpression',
          message: 'Use `export const serviceName = new X()` instead of `export default new X()`. Named exports are required for ESM mock compatibility.',
        },
        {
          selector: 'ExportDefaultDeclaration > Identifier',
          message: 'Use inline named export instead of a trailing `export default varName`. Named exports are required for ESM mock compatibility.',
        },
        dynamicRateLimitImport,
      ],
    },
  },
  {
    files: ['src/__tests__/**/*.mjs'],
    ignores: ['src/__tests__/setup/consoleHelpers.mjs'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: {
        ...globals.node,
        ...jestGlobals,
      },
    },
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: "CallExpression[callee.object.name='jest'][callee.property.name='spyOn'][arguments.0.name='console']",
          message: 'Use consoleHelpers (createConsoleSpy/withConsoleSpy) instead of jest.spyOn(console, ...).',
        },
        {
          selector: "CallExpression[callee.object.name='describe'][callee.property.name='only']",
          message: 'describe.only() must not be committed — it silently skips all other tests in CI.',
        },
        {
          selector: "CallExpression[callee.object.name='it'][callee.property.name='only']",
          message: 'it.only() must not be committed — it silently skips all other tests in CI.',
        },
        {
          selector: "CallExpression[callee.object.name='test'][callee.property.name='only']",
          message: 'test.only() must not be committed — it silently skips all other tests in CI.',
        },
        dynamicRateLimitImport,
      ],
      'no-restricted-imports': restrictedImportsRule,
      'no-unused-vars': unusedVarsRule,
      'no-undef': 'error',
      'no-promise-executor-return': 'error',
      'no-console': 'error',
    },
  },
];
