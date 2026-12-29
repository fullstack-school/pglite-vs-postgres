import type { Db } from "./db.ts";

export interface Job {
  id: number;
  type: string;
  orderId: number;
  status: "waiting" | "running";
}

/** Claims the oldest waiting job and marks it running. Null when none are waiting. */
export async function claimNextJob(db: Db): Promise<Job | null> {
  // SKIP LOCKED makes a worker pass over a job another worker is claiming right now.
  const { rows } = await db.query<Job>(
    `UPDATE jobs SET status = 'running', started_at = clock_timestamp()
     WHERE id = (
       SELECT id FROM jobs WHERE status = 'waiting'
       ORDER BY id LIMIT 1
       FOR UPDATE SKIP LOCKED
     )
     RETURNING id, type, order_id AS "orderId", status`,
  );
  return rows[0] ?? null;
}
