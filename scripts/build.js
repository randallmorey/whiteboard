// Builds the backend and the frontend, then copies the frontend's build into
// the backend's, as `backend/dist/public`, where the server serves it from.
// Afterwards, `npm start` runs the whole app.  Install each project's
// dependencies first.
import { spawnSync } from 'node:child_process';
import { cpSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * Resolves a path from the root of the repository.
 *
 * @param {string} path the path, relative to the root
 * @returns {string} the absolute path
 */
function fromRoot(path) {
  return fileURLToPath(new URL(`../${path}`, import.meta.url));
}

/**
 * Runs a project's `build` script, and exits if it fails.
 *
 * @param {string} project the project's folder
 */
function build(project) {
  console.log(`\nBuilding ${project}…\n`);

  const { status, error } = spawnSync('npm', ['run', 'build'], {
    cwd: fromRoot(project),
    stdio: 'inherit',
    // On Windows, npm is a script, which only a shell can run.
    shell: process.platform === 'win32',
  });

  if (error) {
    throw error;
  }

  if (status !== 0) {
    console.error(`\nThe ${project} build failed.`);
    process.exit(status ?? 1);
  }
}

// Start from nothing, so that no file of an earlier build is left behind.
rmSync(fromRoot('backend/dist'), { recursive: true, force: true });

build('backend');
build('frontend');

cpSync(fromRoot('frontend/dist'), fromRoot('backend/dist/public'), {
  recursive: true,
});
console.log('\nCopied frontend/dist to backend/dist/public.');
