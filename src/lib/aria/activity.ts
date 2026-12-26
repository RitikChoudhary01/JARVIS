import { db } from '@/lib/db'

export async function logActivity(kind: string, title: string, detail?: string, taskId?: string, leadId?: string) {
  try {
    await db.activity.create({
      data: {
        kind: kind.slice(0, 20),
        title: title.slice(0, 140),
        detail: detail ? detail.slice(0, 500) : undefined,
        taskId: taskId || undefined,
        leadId: leadId || undefined,
      },
    })
  } catch {
    /* activity log must never break the main flow */
  }
}
