# Whiteboard backend

A Node and Express server written in TypeScript.

## Requirements

Node `>=24.15.0`. The code targets ES2025, which Node 22 doesn't fully support,
and `eslint-plugin-jsdoc` requires at least 24.15 in Node 24. TypeScript stays
below 6.1 because `typescript-eslint` doesn't support newer versions yet.

## Getting started

```sh
npm install
npm run dev
```

The server listens on `PORT`, or 3000 if it's unset. `GET /health` returns
`{"status":"ok"}`.

## Scripts

| Script                 | Purpose                                |
| ---------------------- | -------------------------------------- |
| `npm run dev`          | Run from source and restart on changes |
| `npm run build`        | Compile `src/` to `dist/`              |
| `npm start`            | Run the compiled server                |
| `npm test`             | Run the tests                          |
| `npm run lint`         | Check with ESLint                      |
| `npm run lint:fix`     | Check with ESLint and fix what it can  |
| `npm run format`       | Format with Prettier                   |
| `npm run format:check` | Check formatting with Prettier         |
| `npm run typecheck`    | Check types without emitting           |
