import type { Db } from "./db.ts";

export interface Job {
  id: number;
  type: string;
  orderId: number;
  status: "running";
}

/**
 * Claims the oldest waiting job and marks it running; null when none is waiting.
 * SKIP LOCKED makes a worker pass over a job another worker is claiming.
 */
export async function claimJob(db: Db): Promise<Job | null> {
  const { rows } = await db.query(
    `UPDATE jobs SET status = 'running', started_at = now()
     WHERE id = (
       SELECT id FROM jobs
       WHERE status = 'waiting'
       ORDER BY id
       LIMIT 1
       FOR UPDATE SKIP LOCKED
     )
     RETURNING id, type, order_id AS "orderId", status`,
  );
  return rows[0] ?? null;
}
