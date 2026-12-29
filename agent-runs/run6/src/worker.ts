import type { Db } from "./db.ts";

export interface Job {
  id: number;
  kind: string;
  orderId: number;
  status: "running";
}

/** Claims the oldest waiting job and marks it running. Returns null if none is waiting. */
export async function claimJob(db: Db): Promise<Job | null> {
  // "skip locked" makes a second worker pass over a job that is being claimed.
  const { rows } = await db.query(
    `update jobs set status = 'running', started_at = now()
     where id = (
       select id from jobs where status = 'waiting'
       order by id limit 1
       for update skip locked
     )
     returning id, kind, order_id as "orderId", status`,
  );
  return rows[0] ?? null;
}
