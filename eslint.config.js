// @ts-check
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import prettier from 'eslint-config-prettier';

// src/core must stay pure (no network, filesystem, processes or GitHub) so the
// benchmark can run it offline. These rules enforce that on every lint run.
const coreForbiddenImports = [
  { group: ['@actions/*'], message: 'src/core must not depend on GitHub.' },
  {
    group: ['node:fs', 'node:fs/*', 'fs', 'fs/*'],
    message: 'src/core must not touch the filesystem.',
  },
  {
    group: ['node:child_process', 'child_process'],
    message: 'src/core must not spawn processes.',
  },
  {
    group: ['node:http', 'node:https', 'node:net', 'http', 'https', 'net'],
    message: 'src/core must not use the network.',
  },
  {
    group: ['../llm/*', '../github/*', '../verify/*', '../index', '../cli'],
    message: 'src/core must not import impure modules.',
  },
];

export default tseslint.config(
  { ignores: ['dist/', 'node_modules/', 'coverage/', 'fixtures/', 'bench/', '.venv/', '.stats/'] },
  js.configs.recommended,
  ...tseslint.configs.strictTypeChecked,
  {
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
    },
  },
  {
    files: ['src/core/**/*.ts'],
    rules: {
      'no-restricted-imports': ['error', { patterns: coreForbiddenImports }],
      'no-restricted-globals': [
        'error',
        { name: 'fetch', message: 'src/core must not use the network.' },
        { name: 'process', message: 'src/core must not read process state.' },
      ],
    },
  },
  { files: ['eslint.config.js'], ...tseslint.configs.disableTypeChecked },
  prettier,
);
