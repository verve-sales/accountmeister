-- e95e: Beim Moco-Startimport ohne Projektstart wurde der tatsächliche Start auf das Importdatum gesetzt.
-- Wurde der geplante Start inzwischen früher eingetragen, gilt er auch als tatsächlicher Start.
UPDATE "engagements" e
SET "actual_start" = e."planned_start", "updated_at" = now()
WHERE e."actual_start" IS NOT NULL
  AND e."planned_start" IS NOT NULL
  AND e."planned_start" < e."actual_start"
  AND e."actual_start" = (e."created_at" AT TIME ZONE 'Europe/Berlin')::date
  AND EXISTS (SELECT 1 FROM "audit_events" a WHERE a."object_id" = e."id" AND a."action" = 'engagement.moco_imported');
