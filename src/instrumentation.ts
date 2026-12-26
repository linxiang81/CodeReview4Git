export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return
  const { runMigrations } = await import("@/db/migrate")
  const { ensureAdminUser } = await import("@/lib/admin-init")
  runMigrations()
  ensureAdminUser()
  const { startWorker } = await import("@/lib/worker")
  startWorker()
  const { startCron } = await import("@/lib/cron")
  startCron()
  const { startProjectSchedules } = await import("@/lib/scheduled-review")
  await startProjectSchedules()
}
