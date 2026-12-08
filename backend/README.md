# Whiteboard backend

A Node and Express server written in TypeScript, with a Postgres database. It
stores whiteboards and their paths. See [the API contract](../docs/api.md) for
the endpoints. There's no authentication.

## Requirements

- Node `>=24.15.0`. The code targets ES2025, which Node 22 doesn't fully
  support, and `eslint-plugin-jsdoc` requires at least 24.15 in Node 24.
  TypeScript stays below 6.1 because `typescript-eslint` doesn't support newer
  versions yet.
- Docker with Compose, for the databases.

## Getting started

```sh
npm install
docker compose up -d --wait db
npm run dev
```

The server applies any pending [migrations](#migrations), then listens on
`PORT`, or 3000 if it's unset. If it can't reach the database, it prints why and
exits.

`GET /api/health` returns `{"status":"ok"}`. It doesn't use the database, so it
keeps working if the database goes down later.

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

[`compose.yaml`](compose.yaml) has two Postgres databases, which accept
connections from this machine only.

| Service   | Port | Data                                                      |
| --------- | ---- | --------------------------------------------------------- |
| `db`      | 5432 | For development. Kept in the volume `whiteboard_db-data`. |
| `test-db` | 5433 | For tests. In memory, and recreated by every `npm test`.  |

```sh
docker compose up -d --wait db     # Start the development database.
docker compose exec db psql -U whiteboard
docker compose stop db             # Stop it.  The data is kept.
docker compose --profile test down # Remove both containers.  The data is kept.
docker compose down --volumes      # Also delete the development data.
```

### Migrations

Migrations are SQL files in [`migrations/`](migrations), such as `001_init.sql`.
The server and the tests apply the ones that the database doesn't have yet, in
name order, each in a transaction. The table `schema_migrations` records which
those are. They only go forward, so to change the schema, add a file with the
next number rather than editing one.

## Tests

```sh
npm test
```

This starts a new, empty test database first, and leaves it running afterwards.
To remove it, run `docker compose rm --stop --force test-db`. The tests never
use `DATABASE_URL`.

## Environment variables

| Variable            | Purpose                 | Default                                                      |
| ------------------- | ----------------------- | ------------------------------------------------------------ |
| `PORT`              | The port of the server  | `3000`                                                       |
| `DATABASE_URL`      | The database            | `postgres://whiteboard:whiteboard@localhost:5432/whiteboard` |
| `TEST_DATABASE_URL` | The database for `test` | `postgres://whiteboard:whiteboard@localhost:5433/whiteboard` |

## Scripts

| Script                | Purpose                                   |
| --------------------- | ----------------------------------------- |
| `npm run dev`         | Run from source and restart on changes    |
| `npm run build`       | Compile `src/` to `dist/`                 |
| `npm start`           | Run the compiled server                   |
| `npm test`            | Start the test database and run the tests |
| `npm run lint`        | Check with ESLint and Prettier            |
| `npm run lint:fix`    | Fix what ESLint and Prettier can fix      |
| `npm run lint:format` | Check formatting with Prettier            |
| `npm run format`      | Format with Prettier                      |
| `npm run typecheck`   | Check types without emitting              |
