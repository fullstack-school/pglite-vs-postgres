import type { Queryable } from './db.ts';

export interface Job {
  id: number;
  type: string;
  orderId: number;
  status: 'waiting' | 'running';
}

/** Claims the oldest waiting job and marks it running. Returns null when none is waiting. */
export async function claimJob(db: Queryable): Promise<Job | null> {
  // FOR UPDATE locks the job for this worker; SKIP LOCKED sends other workers
  // on to the next job instead of making them wait for this one.
  const { rows } = await db.query<Job>(
    `UPDATE jobs SET status = 'running', started_at = now()
      WHERE id = (
        SELECT id FROM jobs WHERE status = 'waiting'
         ORDER BY id LIMIT 1
         FOR UPDATE SKIP LOCKED
      )
      RETURNING id, type, order_id AS "orderId", status`,
  );
  return rows[0] ?? null;
}
