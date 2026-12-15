import js from '@eslint/js'
import stylistic from '@stylistic/eslint-plugin'
import { defineConfig, globalIgnores } from 'eslint/config'
import checkFile from 'eslint-plugin-check-file'
import reactHooks from 'eslint-plugin-react-hooks'
import simpleImportSort from 'eslint-plugin-simple-import-sort'
import globals from 'globals'
import tseslint from 'typescript-eslint'

import componentPropsInterface from './eslint-rules/component-props-interface.mjs'
import multilineObjectNewline from './eslint-rules/multiline-object-newline.mjs'

export default defineConfig(
  globalIgnores(['dist/', 'website/dist/', 'src-tauri/', '.idea/']),
  {
    files: ['**/*.{js,mjs,cjs,jsx,ts,tsx}'],
    extends: [js.configs.recommended],
    plugins: {
      '@stylistic': stylistic,
      barktail: {
        rules: {
          'component-props-interface': componentPropsInterface,
          'multiline-object-newline': multilineObjectNewline
        }
      },
      'simple-import-sort': simpleImportSort
    },
    rules: {
      curly: ['error', 'all'],
      '@stylistic/brace-style': ['error', '1tbs'],
      '@stylistic/indent': ['error', 2],
      '@stylistic/no-trailing-spaces': 'error',
      '@stylistic/list-style': ['error', {
        overrides: {
          '()': 'off',
          '[]': 'off',
          '{}': 'off',
          '<>': 'off',
          ObjectExpression: { singleLine: { maxItems: 1 } }
        }
      }],
      'barktail/multiline-object-newline': 'error',
      '@stylistic/padding-line-between-statements': [
        'error',
        {
          blankLine: 'always',
          prev: ['block-like', 'multiline-const', 'multiline-let', 'multiline-var', 'multiline-expression'],
          next: '*'
        }
      ],
      '@stylistic/semi': ['error', 'never'],
      '@stylistic/quotes': ['error', 'single'],
      '@stylistic/jsx-quotes': ['error', 'prefer-single'],
      'no-unneeded-ternary': ['error'],
      'no-nested-ternary': ['error'],
      'multiline-ternary': ['error', 'always-multiline'],
      'operator-linebreak': ['error', 'before'],
      'simple-import-sort/imports': [
        'warn',
        {
          groups: [['^react', '^@?\\w'], ['^\\u0000'], ['^.*\\u0000$'], ['^'], ['^\\.']]
        }
      ],
      'simple-import-sort/exports': 'warn'
    }
  },
  {
    files: ['**/*.{jsx,tsx}'],
    languageOptions: { parserOptions: { ecmaFeatures: { jsx: true } } },
    rules: {
      '@stylistic/jsx-first-prop-new-line': ['error', 'multiline-multiprop'],
      '@stylistic/jsx-max-props-per-line': ['error', { maximum: 1 }],
      '@stylistic/jsx-closing-bracket-location': ['error', 'line-aligned'],
      '@stylistic/jsx-wrap-multilines': [
        'error', {
          declaration: 'ignore',
          assignment: 'ignore',
          return: 'ignore',
          arrow: 'ignore',
          prop: 'parens-new-line'
        }]
    }
  },
  {
    files: ['**/*.{ts,tsx}'],
    extends: [tseslint.configs.recommended],
    rules: {
      '@stylistic/member-delimiter-style': [
        'error', {
          multiline: {
            delimiter: 'none',
            requireLast: false
          },
          singleline: {
            delimiter: 'comma',
            requireLast: false
          }
        }]
    }
  },
  {
    files: ['website/**/*.js'],
    languageOptions: { globals: globals.browser }
  },
  {
    files: ['src/**/*.{js,jsx,ts,tsx}'],
    extends: [reactHooks.configs.flat.recommended],
    languageOptions: { globals: globals.browser },
    plugins: { 'check-file': checkFile },
    rules: {
      'check-file/filename-naming-convention': [
        'error', {
          'src/**/*.{js,jsx,ts,tsx}': 'KEBAB_CASE'
        }, { ignoreMiddleExtensions: true }]
    }
  },
  {
    files: ['src/**/*.tsx'],
    languageOptions: { parserOptions: { projectService: true } },
    rules: { 'barktail/component-props-interface': 'error' }
  },
  {
    files: ['eslint.config.mjs', 'vite.config.ts'],
    languageOptions: { globals: globals.node }
  }
)
