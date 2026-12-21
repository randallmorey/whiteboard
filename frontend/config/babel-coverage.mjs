// The Babel plugins that instrument the app for coverage, when
// `COVERAGE=true` (see `config/coverage.js`).
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import emberCliCodeCoverage from 'ember-cli-code-coverage';

const require = createRequire(import.meta.url);

// The same content-tag that @embroider/vite turns `<template>` into
// JavaScript with, so that its output here matches the build's.
const { Preprocessor } = createRequire(
  fileURLToPath(import.meta.resolve('@embroider/vite')),
)('content-tag');

/**
 * @typedef {(api: object, options: object, dirname: string) => object} Plugin
 *   A Babel plugin, as a function.
 */

/**
 * Whether istanbul has nothing in a program to count, as in a template-only
 * component:  each statement is an import, a type, the default export of
 * a name, or a compiled template, which has no place in the source,
 * so istanbul passes over it.
 *
 * @param {object} program - its Babel node
 * @returns {boolean} whether it has nothing
 */
function hasNothingToCount(program) {
  return program.body.every((node) => {
    if (node.type === 'ImportDeclaration' || node.type.startsWith('TS')) {
      return true;
    }
    if (node.type === 'ExportDefaultDeclaration') {
      const { declaration } = node;
      return declaration.type === 'Identifier' || !declaration.loc;
    }
    if (node.type === 'VariableDeclaration') {
      return node.declarations.every(({ init }) => init && !init.loc);
    }
    return false;
  });
}

/**
 * Wraps istanbul's Babel plugin so that it maps a `.gjs` or `.gts` file's
 * coverage back to its source.  Babel gets such a file as content-tag made it,
 * with the code reformatted around the template, but without content-tag's
 * source map.  Without that map, the report would mark the wrong lines
 * of the file.
 *
 * Making the file again with content-tag gives the map.  It's used only if
 * the code matches what Babel got, and goes to istanbul alone, so the build's
 * own source maps are unchanged.  A file with nothing to count, such as
 * a template-only component, gets none, as istanbul leaves out of the report
 * any file with a map but nothing in it to map, which would read as never
 * loaded (see `scripts/check-coverage.mjs`).
 *
 * Mapping needs istanbul-lib-source-maps 5, which `overrides` in
 * `package.json` gives ember-cli-code-coverage.  Version 4 drops the untaken
 * path of each `if` with no `else`, so the report would overstate
 * the coverage of these files.
 *
 * @param {Plugin} istanbul - istanbul's Babel plugin
 * @returns {Plugin} the plugin, wrapped
 */
function withTemplateTagMaps(istanbul) {
  const preprocessor = new Preprocessor();

  return (api, options, dirname) => {
    const plugin = istanbul(api, options, dirname);
    const { enter } = plugin.visitor.Program;

    return {
      ...plugin,
      visitor: {
        ...plugin.visitor,
        Program: {
          ...plugin.visitor.Program,
          /**
           * Gives istanbul the file's source map, if content-tag made it.
           *
           * @param {object} path - the program's path
           */
          enter(path) {
            const { filename } = this.file.opts;

            if (/\.g[jt]s$/.test(filename) && !hasNothingToCount(path.node)) {
              const { code, map } = preprocessor.process(
                readFileSync(filename, 'utf8'),
                { filename },
              );

              if (code === this.file.code) {
                this.opts = { ...this.opts, inputSourceMap: JSON.parse(map) };
              }
            }

            enter.call(this, path);
          },
        },
      },
    };
  };
}

/**
 * Lists the Babel plugins that instrument the app, or none if coverage is off.
 *
 * @returns {Array} the plugins
 */
export function coveragePlugins() {
  return emberCliCodeCoverage.buildBabelPlugin().map((plugin) => {
    if (!Array.isArray(plugin)) return plugin;

    const [path, options] = plugin;
    const istanbul = require(path).default;

    return [withTemplateTagMaps(istanbul), options];
  });
}
