import pg from 'pg';
import { createApp } from './app.ts';

if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set');

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
// Without a listener, a dropped idle connection would crash the process.
pool.on('error', (err) => console.error('Idle database connection failed', err));

const port = Number(process.env.PORT ?? 3000);
createApp(pool).listen(port, (err) => {
  if (err) throw err;
  console.log(`Listening on port ${port}`);
});
