import js from '@eslint/js'
import ts from 'typescript-eslint'
import globals from 'globals'

export default [
  { ignores: ['dist/**', 'node_modules/**'] },
  js.configs.recommended,
  ...ts.configs.recommended,
  {
    files: ['src/**/*.{ts,tsx,mjs,js}', 'tests/**/*.{ts,mjs}', 'server/**/*.mjs', '*.config.ts'],
    languageOptions: { globals: { ...globals.browser, ...globals.node, ...globals.es2022 } },
  },
]
