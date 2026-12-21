# whiteboard-frontend

This README outlines the details of collaborating on this Ember application.
A short introduction of this app could easily go here.

## Prerequisites

You will need the following things properly installed on your computer.

- [Git](https://git-scm.com/)
- [Node.js](https://nodejs.org/) 24.15 or later
  (with npm)
- [Google Chrome](https://google.com/chrome/)

## Installation

- `git clone <repository-url>` this repository
- `cd whiteboard/frontend`
- `npm install`

## Running / Development

- `npm run start`
- Visit your app at [http://localhost:4200](http://localhost:4200).
- Visit your tests at [http://localhost:4200/tests](http://localhost:4200/tests).

### Code Generators

Make use of the many generators for code, try `npm exec ember help generate` for more details

### Running Tests

- `npm run test`

This builds the app with coverage instrumentation, runs the tests in headless
Chrome, then fails unless coverage is 100% (statements, branches, functions and
lines) for every file under `app/`. The text summary prints at the end of the
output. The full report is in `coverage/index.html`.
`scripts/check-coverage.mjs` enforces the 100%, and `config/coverage.js`
configures the report.

Only add a `/* istanbul ignore ... -- reason */` comment for code that can't
run in the test build, and always give the reason.

### Linting

- `npm run lint` (ESLint, Prettier, Stylelint, template lint and type checks)
- `npm run lint:fix`

ESLint also checks JSDoc comments, through
[eslint-plugin-jsdoc](https://github.com/gajus/eslint-plugin-jsdoc) and
[eslint-plugin-jsdoc-flow](https://www.npmjs.com/package/eslint-plugin-jsdoc-flow).

### Styles

Styles use [Tailwind CSS](https://tailwindcss.com/), through its Vite plugin.
The entry stylesheet is `app/styles/app.css`.

### Building

- `npm exec vite build --mode development` (development)
- `npm run build` (production)

### Deploying

The backend serves the built app. At the root of the repository, after
`npm install` in both `backend/` and `frontend/`:

- `npm run build` builds the backend, builds the frontend, and copies
  `frontend/dist` to `backend/dist/public`.
- `npm start` runs the server, which serves the app and the API on one port
  (3000 unless `PORT` says otherwise).

The server serves the files in `assets/` and the files at the top of the
build, such as `robots.txt` from `public/`. It answers any other URL outside
`/api/` with `index.html`, so deep links and reloads work. Files in subfolders
of `public/` aren't served.

## Further Reading / Useful Links

- [ember.js](https://emberjs.com/)
- [Vite](https://vite.dev)
- [Tailwind CSS](https://tailwindcss.com/docs)
- Development Browser Extensions
  - [ember inspector for chrome](https://chrome.google.com/webstore/detail/ember-inspector/bmdblncegkenkacieihfhpjfppoconhi)
  - [ember inspector for firefox](https://addons.mozilla.org/en-US/firefox/addon/ember-inspector/)
