-- Hand-written: moves the appointments busy calendar into its own setting.
--
-- The calendar linked in Admin → Appointments (its address and the busy times read from it)
-- used to live inside `appointments.settings`, next to the hours. Saving the hours in
-- Settings → Appointments sends that whole value, so it silently dropped the link. It now has
-- its own server-managed key, `appointments.busy_calendar` (apps/nuxflow/server/utils/
-- appointment-busy-calendar.ts), shaped { url, syncedAt, error, busy }.
--
-- Safe to re-run: the copy is INSERT OR IGNORE on the (site_id, key) unique index, and the
-- clean-up only removes the old fields, which the app no longer reads.
INSERT OR IGNORE INTO `site_settings` (`id`, `site_id`, `key`, `value`, `updated_at`)
SELECT
  'busycal_' || `site_id`,
  `site_id`,
  'appointments.busy_calendar',
  json_object(
    'url', json_extract(`value`, '$.busyCalendarUrl'),
    'syncedAt', json_extract(`value`, '$.busyCalendarSyncedAt'),
    'error', json_extract(`value`, '$.busyCalendarError'),
    'busy', json(coalesce(json_extract(`value`, '$.importedBusy'), '[]'))
  ),
  datetime('now', '-1 hour')
FROM `site_settings`
WHERE `key` = 'appointments.settings'
  AND json_valid(`value`)
  AND json_extract(`value`, '$.busyCalendarUrl') IS NOT NULL;
--> statement-breakpoint
UPDATE `site_settings`
SET `value` = json_remove(`value`, '$.busyCalendarUrl', '$.busyCalendarSyncedAt', '$.busyCalendarError', '$.importedBusy')
WHERE `key` = 'appointments.settings'
  AND json_valid(`value`)
  AND (json_extract(`value`, '$.busyCalendarUrl') IS NOT NULL OR json_extract(`value`, '$.importedBusy') IS NOT NULL);
