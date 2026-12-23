import js from '@eslint/js';
import prettier from 'eslint-config-prettier/flat';
import jsdoc from 'eslint-plugin-jsdoc';
import jsdocFlow from 'eslint-plugin-jsdoc-flow';
import { defineConfig, globalIgnores } from 'eslint/config';
import tseslint from 'typescript-eslint';

export default defineConfig([
  globalIgnores(['dist/', 'coverage/']),
  js.configs.recommended,
  {
    files: ['**/*.ts'],
    extends: [
      tseslint.configs.recommendedTypeChecked,
      jsdoc.configs['flat/recommended-typescript'],
    ],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  // Turn off formatting rules that conflict with Prettier.  This comes before
  // the JSDoc formatting rules so that it can never disable them.
  prettier,
  jsdocFlow.configs.recommended,
  {
    files: ['**/*.ts'],
    rules: {
      'jsdoc/tag-lines': ['error', 'any', { startLines: 1 }],
      'jsdoc/require-jsdoc': [
        'error',
        {
          // The fixer would only insert empty blocks.
          enableFixer: false,
          require: {
            ArrowFunctionExpression: true,
            ClassDeclaration: true,
            ClassExpression: true,
            FunctionDeclaration: true,
            FunctionExpression: true,
            MethodDefinition: true,
          },
          contexts: [
            'AccessorProperty',
            // `require` already covers fields that hold functions.
            'PropertyDefinition:not([value.type=/^(Arrow)?FunctionExpression$/])',
            'TSAbstractAccessorProperty',
            'TSAbstractPropertyDefinition',
            'TSEnumDeclaration',
            'TSInterfaceDeclaration',
            'TSTypeAliasDeclaration',
          ],
        },
      ],
      'jsdoc/require-param': [
        'error',
        { checkConstructors: true, checkSetters: true, enableFixer: false },
      ],
      'jsdoc/require-returns': [
        'error',
        {
          enableFixer: false,
          contexts: [
            // By default, the rule wants `@returns` on every arrow function
            // with an expression body, even if it's typed as returning nothing.
            'ArrowFunctionExpression:not([returnType.typeAnnotation.type=/^TS(Void|Undefined|Never)Keyword$/], [returnType.typeAnnotation.typeName.name="Promise"][returnType.typeAnnotation.typeArguments.params.0.type=/^TS(Void|Undefined|Never)Keyword$/])',
            'FunctionDeclaration',
            'FunctionExpression',
            'TSDeclareFunction',
          ],
        },
      ],
    },
  },
  {
    files: ['**/*.test.ts'],
    rules: {
      // The test runner handles the promises that these return.
      '@typescript-eslint/no-floating-promises': [
        'error',
        {
          allowForKnownSafeCalls: [
            { from: 'package', package: 'node:test', name: ['test'] },
          ],
        },
      ],
    },
  },
]);
