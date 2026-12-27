// Application resources must never claim a migration or scheduler table.
export function internalTable(name: string) {
  return (
    name === "stele_migrations" ||
    name === "stele_resource_migrations" ||
    name === "stele_cleanup_schedule"
  );
}
