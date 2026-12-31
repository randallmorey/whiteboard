# Whiteboard

A shared whiteboard in the browser. Open the site and it makes a new board with
its own URL. Share the URL, and everyone who has it draws on the same board and
sees the others' changes live.

**Live site:** https://52-201-203-15.sslip.io

That's a temporary address until the project has a domain (see
[Deployment](#deployment)). There's no sign-in: anyone with a board's URL can
view, edit and delete it.

## What it does

- Draw with a marker. Strokes are smoothed when you finish them.
- Draw a triangle, rectangle, square, circle or ellipse in one stroke, ending
  where you started, and it's replaced with a clean one when you finish.
- Draw an arrow, straight or curved, and its head is replaced with a clean,
  symmetrical one that lines up with the end of the line. Draw it in one
  stroke, line then head, or draw the line, then the head on its own at
  either end. The line stays as you drew it.
- Arrows stick to what they point at. Move, scale, rotate or nudge a stroke
  an arrow ends on or close to, and the arrow follows, keeping its curve and
  the gap it was drawn with, with its head turned to match. Others see it
  follow as you drag.
- Rub out strokes with the eraser. It erases only what it passes over, so it
  can cut a stroke in two; a stroke erased completely is deleted.
- Pan around the board by dragging with the hand tool, by dragging with any
  tool while holding Space, or by dragging with the middle mouse button.
- Zoom with the scroll wheel or a trackpad pinch, about the pointer, or pinch
  with two fingers on a touch screen, which zooms and pans at once. Zoom goes
  from 10% to 1000%, with any tool, but not in the middle of a drag.
  Panning and zooming only change your own view, so others don't see them.
  Your browser remembers the view of each board separately, so a board opens
  where you left it.
- Switch tools from the keyboard: V selects, A selects points, H pans, M draws
  and E erases.
- Your tool, color and stroke width are remembered in your browser, so they're
  as you left them after a reload, or on another board.
- Select strokes, by clicking or by dragging a box, then move, scale, rotate or delete
  them, or change their color or width. Drag anywhere inside the selection's
  box to move it.
- Reshape a stroke with the direct selection tool: select its points, by
  clicking or by dragging a box, then drag, nudge or delete them. With one
  point selected, drag its handles to change its curve. An arrow's head stays
  on the end of its line, and arrows follow the part of a stroke they point at.
  Others see it change as you drag.
- Select every stroke with Cmd+A (Ctrl+A elsewhere), and nudge a selection
  with the arrow keys, ten times as far with Shift.
- Press Escape to deselect, or to cancel a drag in progress.
- Duplicate a selection with Cmd+D (Ctrl+D elsewhere), or by dragging it with
  Option (Alt) held.
- Group selected strokes with Cmd+G (Ctrl+G elsewhere), so they select and
  move as one, and ungroup them with Shift+Cmd+G (Shift+Ctrl+G). Groups can
  hold other groups.
- Undo and redo.
- Cut, copy and paste strokes, within a board or between boards. A pasted copy
  lands just beside what it copies, and is selected.
- Export the board as an SVG, a PNG or a JPEG, cropped to the drawing with a
  margin.
  The default color exports as black, even in dark mode.
- See other people's changes as they make them. If your connection drops,
  changes wait in a queue and are sent once it's back.
- See who else is on the board, where their pointers are, their strokes as
  they draw them, and their moves, resizes, rotations, copies and erasing as
  they happen. You get a friendly made-up name and color, kept for
  next time.

## How it's built

| Folder                 | What's in it                                                                                    |
| ---------------------- | ----------------------------------------------------------------------------------------------- |
| [`frontend/`](frontend) | The site: an [Ember](https://emberjs.com/) app built with Vite, in TypeScript, styled with Tailwind |
| [`backend/`](backend)   | The server: Node and Express in TypeScript, with a SQLite database and WebSockets for live changes |
| [`docs/api.md`](docs/api.md) | The API contract between the two                                                      |
| [`deploy/`](deploy)     | Scripts and configuration for the server on AWS                                                 |
| [`scripts/`](scripts)   | The build that combines both projects                                                           |

In production, one Node process serves the site, the API under `/api`, and the
WebSockets, all on one port. The database is one SQLite file, through Node's
built-in `node:sqlite`, so there's no database server.

## Getting started

You need Node 24.15 or later.

Install both projects' dependencies:

```sh
npm install --prefix backend
npm install --prefix frontend
```

Then run the backend and the frontend in two terminals:

```sh
npm run dev --prefix backend
npm start --prefix frontend
```

Open http://localhost:4200. The frontend's dev server sends `/api` requests and
WebSockets to the backend on port 3000. The backend creates its database at
`backend/data/whiteboard.db` the first time it starts.

## Building and running it as in production

```sh
npm run build
npm start
```

`npm run build` builds both projects and copies the site into
`backend/dist/public`. `npm start` serves everything at http://localhost:3000.

## Tests and checks

Each project has its own tests and lint:

```sh
npm test --prefix backend
npm run lint --prefix backend

npm test --prefix frontend
npm run lint --prefix frontend
```

The frontend's tests run in Chrome. Each project's tests fail if its test
coverage is below 100%.

## Deployment

The site runs on one Amazon Lightsail server in `us-east-1`, which costs about
$7 a month. Caddy sits in front of the app and provides HTTPS. The server keeps
the database on its disk. It isn't backed up.

To deploy the current code, sign in to the AWS CLI and run the deploy script:

```sh
aws login --profile whiteboard
deploy/deploy.sh
```

The script builds the app, copies it to the server, restarts it, and checks
that it's up. Open boards reconnect on their own after the restart, which takes
a few seconds.

The address is the server's static IP (52.201.203.15) as an
[sslip.io](https://sslip.io) name. To move to a real domain, point it at that IP
and deploy with `SITE_ADDRESS` set. [`deploy/README.md`](deploy/README.md)
explains this, along with how the server was created, its logs and its database.

## More

- [`backend/README.md`](backend/README.md): the server, the database,
  migrations, environment variables
- [`frontend/README.md`](frontend/README.md): the site, its tests and its styles
- [`docs/api.md`](docs/api.md): every endpoint, live changes, and how the editor
  uses the API
