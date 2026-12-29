import type { Db } from './db.ts';

export interface Job {
  id: number;
  type: string;
  orderId: number;
  status: 'waiting' | 'running';
}

/**
 * Marks the oldest waiting job as running and returns it, or null if none wait.
 * SKIP LOCKED makes simultaneous workers pass over a job another one is claiming.
 */
export async function claimNextJob(db: Db): Promise<Job | null> {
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
