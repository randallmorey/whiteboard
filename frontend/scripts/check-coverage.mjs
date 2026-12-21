// Fails unless the tests covered every statement, branch, function and line
// of the app.  `npm test` runs this after the tests, which write
// `coverage/coverage-summary.json` (see `config/coverage.js`).
//
// A module that no test loads isn't in the report at all, so this also
// fails if any source file under `app/` is missing from it.
import { existsSync, globSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const summaryPath = `${root}coverage/coverage-summary.json`;
const metrics = ['statements', 'branches', 'functions', 'lines'];

/**
 * Lists every way in which the coverage report falls short of 100%.
 *
 * @returns {string[]} one line for each shortfall, if any
 */
function findShortfalls() {
  if (!existsSync(summaryPath)) {
    return [`${summaryPath}: missing.  Did the tests run with COVERAGE=true?`];
  }

  // Besides a `total`, the summary has an entry for each file.
  const files = JSON.parse(readFileSync(summaryPath, 'utf8'));
  delete files.total;

  const shortfalls = [];

  for (const [file, result] of Object.entries(files)) {
    for (const metric of metrics) {
      const { covered, total } = result[metric];

      if (covered < total) {
        shortfalls.push(`${file}: ${metric} ${covered}/${total}`);
      }
    }
  }

  const reported = new Set(
    Object.keys(files).map((file) => file.replace(root, '')),
  );
  const sources = globSync('app/**/*.{js,ts,gjs,gts}', { cwd: root }).filter(
    (file) => !file.endsWith('.d.ts'),
  );

  for (const file of sources) {
    if (!reported.has(file)) {
      shortfalls.push(`${file}: not loaded by any test`);
    }
  }

  return shortfalls;
}

const shortfalls = findShortfalls();

if (shortfalls.length > 0) {
  console.error('\nCoverage is below 100%:\n');

  for (const shortfall of shortfalls) {
    console.error(`  ${shortfall}`);
  }

  process.exitCode = 1;
} else {
  console.log('\nCoverage is 100%.');
}
