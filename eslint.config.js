import js from '@eslint/js';
import globals from 'globals';

export default [
  { ignores: ['node_modules/', 'android/', 'data/', 'public/vendor/'] },
  js.configs.recommended,
  {
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'module',
      globals: { ...globals.node }
    },
    rules: {
      'no-unused-vars': ['warn', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none', ignoreRestSiblings: true }],
      'no-empty': ['error', { allowEmptyCatch: true }]
    }
  },
  {
    files: ['public/js/**/*.js'],
    languageOptions: { globals: { ...globals.browser, L: 'readonly' } }
  },
  {
    files: ['public/shared/**/*.js'],
    languageOptions: { globals: { ...globals.browser, ...globals.node } }
  },
  {
    files: ['public/sw.js'],
    languageOptions: { globals: { ...globals.serviceworker } }
  }
];
