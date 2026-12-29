import pg from "pg";
import { createApp } from "./app.ts";

const { DATABASE_URL, PORT = "3000" } = process.env;
if (!DATABASE_URL) throw new Error("DATABASE_URL is required");

const pool = new pg.Pool({ connectionString: DATABASE_URL });
// Without a listener, a dropped idle connection would crash the process.
pool.on("error", (err) => console.error("idle database connection failed", err));

createApp(pool).listen(Number(PORT), (err) => {
  if (err) throw err;
  console.log(`orders API listening on port ${PORT}`);
});
