import { createApp } from './app.js';
import { ChangeHub } from './changes.js';
import { createPool } from './db.js';
import { migrate } from './migrate.js';

const port = Number(process.env.PORT || 3000);
const pool = createPool();

try {
  const applied = await migrate(pool);

  for (const name of applied) {
    console.log(`Applied migration ${name}`);
  }
} catch (error) {
  console.error(
    "Couldn't prepare the database.  Check that it's running (docker compose up -d --wait db) and that DATABASE_URL is right, if it's set.",
  );
  console.error(error);
  process.exit(1);
}

const hub = new ChangeHub();
const server = createApp({ pool, hub }).listen(port, (error) => {
  if (error) {
    throw error;
  }
  console.log(`Listening on http://localhost:${port}`);
});

hub.attach(server, pool);
