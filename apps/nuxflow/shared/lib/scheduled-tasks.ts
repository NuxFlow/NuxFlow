// Cron schedule → the Nitro tasks it runs (server/tasks/). Read by nuxt.config.ts and by the
// release scripts, which refuse to deploy a wrangler config whose `crons` list leaves any of
// these out: Cloudflare only fires the schedules a Worker declares, so a missing one means
// its tasks silently never run (QA BUG-025: nuxflow.cloud's config had 3 of the 10).
export const SCHEDULED_TASKS: Record<string, string[]> = {
  // Minute-precision only: publish-scheduled publishes due posts; demo-reset seeds an empty DB on first boot.
  '* * * * *': ['publish-scheduled', 'demo-reset'],
  // Every 5 minutes: release lapsed shop holds, re-embed changed search/chatbot pages.
  '*/5 * * * *': ['shop-holds', 'chatbot-index', 'search-index-rebuild'],
  // Staggered hourly groups so each group gets its own 1,000 D1-query budget.
  '0 * * * *': ['event-bookings', 'appointment-reminders', 'reconcile-stuck-videos'],
  '15 * * * *': ['availability-sync', 'appointment-busy-sync', 'custom-domain-check'],
  '30 * * * *': ['video-usage', 'plan-usage-alerts', 'pool-directory-sync'],
  '45 * * * *': ['outbound-link-check'],
  // Staggered nightly groups (2:00 / 3:00 / 3:30 / 4:00 UTC) so heavy tasks never share a 1,000-query or 128 MB RAM budget.
  '0 2 * * *': ['usage-snapshot'],
  '0 3 * * *': ['prune-old-data', 'demo-nightly-reset'],
  '30 3 * * *': ['scheduled-backups'],
  '0 4 * * *': ['stale-content-scan', 'prune-ended-sites', 'empty-trash'],
}
