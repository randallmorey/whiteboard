import { createApp } from './app.js';
import { ChangeHub } from './changes.js';
import { type Database, openDatabase } from './db.js';
import { migrate } from './migrate.js';
import { SITE_DIR } from './site.js';

const port = Number(process.env.PORT || 3000);
let db: Database;

try {
  db = openDatabase();
  const applied = await migrate(db);

  for (const name of applied) {
    console.log(`Applied migration ${name}`);
  }
} catch (error) {
  console.error(
    "Couldn't prepare the database.  Check that DATABASE_PATH is right, if it's set, and that its folder is writable.",
  );
  console.error(error);
  process.exit(1);
}

const hub = new ChangeHub();
const app = createApp({ db, hub, siteDir: SITE_DIR });
const server = app.listen(port, (error) => {
  if (error) {
    throw error;
  }
  console.log(`Listening on http://localhost:${port}`);
});

hub.attach(server, db);
