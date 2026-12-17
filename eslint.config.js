import js from '@eslint/js';
import stylistic from '@stylistic/eslint-plugin';
import jest from 'eslint-plugin-jest';
import jsdoc from 'eslint-plugin-jsdoc';
import playwright from 'eslint-plugin-playwright';
import globals from 'globals';

export default [
    {
        ignores: [
            'public/lib/**',
            'public/scripts/extensions/third-party/**',
            'public/scripts/extensions/quick-reply/lib/**',
            'public/scripts/extensions/tts/lib/**',
            'src/tokenizers/**',
            'plugins/**',
            'backups/**',
            'data/**',
            'cache/**',
            'docker/**',
            'tests/test-results/**',
            '**/dist/**',
            '**/*.min.js',
        ],
    },
    {
        // Marks the names used only in JSDoc types as used. It must come before no-unused-vars,
        // or it marks the names in a @typedef that is not attached to code too late.
        plugins: { jsdoc },
        rules: {
            'jsdoc/no-undefined-types': ['warn', { disableReporting: true, markVariablesAsUsed: true }],
        },
    },
    js.configs.recommended,
    {
        plugins: { '@stylistic': stylistic },
        rules: {
            'no-unused-vars': ['error', { args: 'none', caughtErrors: 'none' }],
            'no-control-regex': 'off',
            'no-constant-condition': ['error', { checkLoops: false }],
            'require-yield': 'off',
            'no-unused-expressions': ['error', { allowShortCircuit: true, allowTernary: true }],
            'no-cond-assign': 'error',
            'no-unneeded-ternary': 'error',
            'no-irregular-whitespace': ['error', { skipStrings: true, skipTemplates: true }],
            'dot-notation': ['error', { allowPattern: '[A-Z]\\w*$' }],
            // These rules should eventually be enabled.
            'no-async-promise-executor': 'off',
            'no-inner-declarations': 'off',

            '@stylistic/quotes': ['error', 'single'],
            '@stylistic/semi': ['error', 'always'],
            '@stylistic/indent': ['error', 4, { SwitchCase: 1, FunctionDeclaration: { parameters: 'first' } }],
            '@stylistic/comma-dangle': ['error', 'always-multiline'],
            '@stylistic/eol-last': ['error', 'always'],
            '@stylistic/no-trailing-spaces': 'error',
            '@stylistic/object-curly-spacing': ['error', 'always'],
            '@stylistic/space-infix-ops': 'error',
            '@stylistic/brace-style': ['error', '1tbs', { allowSingleLine: true }],
            '@stylistic/array-bracket-spacing': ['error', 'never'],
            '@stylistic/computed-property-spacing': ['error', 'never'],
            '@stylistic/block-spacing': ['error', 'always'],
            '@stylistic/keyword-spacing': ['error', { before: true, after: true }],
            '@stylistic/space-before-blocks': ['error', 'always'],
            '@stylistic/space-before-function-paren': ['error', { anonymous: 'always', named: 'never', asyncArrow: 'always' }],
            '@stylistic/space-in-parens': ['error', 'never'],
            '@stylistic/comma-spacing': ['error', { before: false, after: true }],
            '@stylistic/key-spacing': ['error', { beforeColon: false, afterColon: true }],
            '@stylistic/function-call-spacing': ['error', 'never'],
            '@stylistic/no-multiple-empty-lines': ['error', { max: 2, maxEOF: 1, maxBOF: 0 }],
            '@stylistic/padded-blocks': ['error', 'never'],
            '@stylistic/no-whitespace-before-property': 'error',
            '@stylistic/space-unary-ops': ['error', { words: true, nonwords: false }],
            '@stylistic/arrow-spacing': ['error', { before: true, after: true }],
            '@stylistic/template-curly-spacing': ['error', 'never'],
            '@stylistic/rest-spread-spacing': ['error', 'never'],
            '@stylistic/generator-star-spacing': ['error', { before: false, after: true }],
            '@stylistic/yield-star-spacing': ['error', { before: false, after: true }],
            '@stylistic/template-tag-spacing': ['error', 'never'],
            '@stylistic/switch-colon-spacing': ['error', { after: true, before: false }],
        },
    },
    {
        // Server
        files: ['*.js', 'src/**/*.js'],
        languageOptions: { globals: globals.node },
    },
    {
        // Browser. The other globals are scripts that index.html loads.
        files: ['public/**/*.js'],
        languageOptions: {
            globals: {
                ...globals.browser,
                ...globals.jquery,
                ePub: 'readonly',
                toastr: 'readonly',
                SillyTavern: 'readonly',
            },
        },
    },
    {
        // Tests run in Node, and Playwright tests also run code in the page.
        files: ['tests/**/*.js'],
        languageOptions: {
            globals: {
                ...globals.node,
                ...globals.browser,
                ...globals.jquery,
                SillyTavern: 'readonly',
            },
        },
    },
    {
        files: ['tests/**/*.test.js', 'tests/util/**/*.js'],
        ...jest.configs['flat/recommended'],
        settings: { jest: { version: 30 } },
    },
    {
        files: ['tests/**/*.e2e.js', 'tests/frontend/**/*.js'],
        ...playwright.configs['flat/recommended'],
    },
];
