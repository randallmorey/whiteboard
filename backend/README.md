# Whiteboard backend

A Node and Express server written in TypeScript, with a SQLite database. It
stores whiteboards and their paths. See [the API contract](../docs/api.md) for
the endpoints. There's no authentication.

## Requirements

- Node `>=24.15.0`. The code targets ES2025, which Node 22 doesn't fully
  support, and `eslint-plugin-jsdoc` requires at least 24.15 in Node 24.
  TypeScript stays below 6.1 because `typescript-eslint` doesn't support newer
  versions yet.

The database is Node's built-in [`node:sqlite`](https://nodejs.org/api/sqlite.html),
so there's no database server to run and no native module to build.

## Getting started

```sh
npm install
npm run dev
```

The server opens the database, creating it if needed, applies any pending
[migrations](#migrations), then listens on `PORT`, or 3000 if it's unset. If it
can't open the database, it prints why and exits.

`GET /api/health` returns `{"status":"ok"}`. It doesn't use the database, so it
keeps working if the database goes down later.

## Serving the site

Outside `/api`, the server serves a single-page site from `dist/public/`:

- `/assets/<name>` is the file of that name in `dist/public/assets/`, or a 404.
  Assets are cached for a year as immutable, so a file's name must change when
  its contents do, as with hashed build output.
- `/<name>` is the file of that name at the top of `dist/public/`, if there is
  one, such as `robots.txt`. Hidden files and folders are never served.
- Any other `GET` or `HEAD` is `dist/public/index.html`, so that the site's
  router handles the URL and history works.

Everything outside `assets/` has `Cache-Control: no-cache`.

The server finds `dist/public/` from both `src/` and `dist/`, so `npm run dev`
serves the same site as `npm start`. `npm run build` here only compiles the
server and leaves `dist/public/` alone. `npm run build` at the root of the
repository fills it. Until there's a site, everything outside `/api` is a 404.

## Live changes

`GET /api/whiteboards/:slug/changes` is a WebSocket that tells each open board
which paths changed (see section 6 of the contract).
[`src/changes.ts`](src/changes.ts) keeps the open sockets in memory, by
whiteboard, so this only works with a single server process. A path write
notifies the board's other sockets once it's stored, skipping the sockets of the
client named in its `X-Client-Id` header. Deleting a whiteboard closes its
sockets with code `4404`. One timer pings every socket each 30 seconds and drops
those that didn't answer the last ping. A socket that falls more than 256 KiB
behind is dropped too.

## Database

The database is one SQLite file, `data/whiteboard.db` unless `DATABASE_PATH`
says otherwise. The server creates the file and its folder if needed. `data/` is
ignored by Git. To start over, stop the server and delete the folder.

The database runs in WAL mode, so the file has `-wal` and `-shm` files beside it
while it's open. Back up all three, or use `sqlite3 data/whiteboard.db
".backup backup.db"`, which is safe while the server runs. In production, put
`DATABASE_PATH` on a persistent disk.

Queries are synchronous (`DatabaseSync`), so a transaction never spans an
`await`. Each connection turns on foreign keys, which SQLite doesn't enforce
otherwise, and waits up to 5 seconds for another process's write to finish.

### Migrations

Migrations are SQL files in [`migrations/`](migrations), such as `001_init.sql`.
The server and the tests apply the ones that the database doesn't have yet, in
name order, each in a `BEGIN IMMEDIATE` transaction, which holds the write lock
so that concurrent servers can't apply one twice. The table `schema_migrations`
records which those are. They only go forward, so to change the schema, add a
file with the next number rather than editing one.

Because each migration runs in a transaction, it can't change `PRAGMA`s such as
`foreign_keys`, or run `VACUUM`. Make new tables `STRICT`, like the existing
ones, so that SQLite rejects values of the wrong type.

## Tests

```sh
npm test
```

Each test file gets a new, migrated, in-memory database, so the tests need no
setup and leave nothing behind. The tests never use `DATABASE_PATH`.

The tests run under [c8](https://github.com/bcoe/c8), which fails unless
coverage is 100% (statements, branches, functions and lines) for every file in
`src/`, even one that no test loads. Tests and their helpers (`src/testing.ts`)
don't count. The summary prints at the end of the output, and the full report is
in `coverage/index.html`. [`.c8rc.json`](.c8rc.json) configures this.

## Environment variables

| Variable        | Purpose                     | Default              |
| --------------- | --------------------------- | -------------------- |
| `PORT`          | The port of the server      | `3000`               |
| `DATABASE_PATH` | The path of the SQLite file | `data/whiteboard.db` |

## Scripts

| Script                | Purpose                                |
| --------------------- | -------------------------------------- |
| `npm run dev`         | Run from source and restart on changes |
| `npm run build`       | Compile `src/` to `dist/`              |
| `npm start`           | Run the compiled server                |
| `npm test`            | Run the tests and check their coverage |
| `npm run lint`        | Check with ESLint and Prettier         |
| `npm run lint:fix`    | Fix what ESLint and Prettier can fix   |
| `npm run lint:format` | Check formatting with Prettier         |
| `npm run format`      | Format with Prettier                   |
| `npm run typecheck`   | Check types without emitting           |
