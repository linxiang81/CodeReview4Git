export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return
  const { runMigrations } = await import("@/db/migrate")
  const { ensureAdminUser } = await import("@/lib/admin-init")
  runMigrations()
  ensureAdminUser()
}
