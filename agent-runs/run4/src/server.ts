import pg from "pg";
import { createApp } from "./app.ts";
import { fromPool } from "./db.ts";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) throw new Error("DATABASE_URL is required");

const pool = new pg.Pool({ connectionString });
// Without a listener, an idle connection dropping would crash the process.
pool.on("error", (err) => console.error("Idle database connection failed", err));

const port = Number(process.env.PORT ?? 3000);
createApp(fromPool(pool)).listen(port, (err) => {
  if (err) throw err;
  console.log(`Listening on port ${port}`);
});
