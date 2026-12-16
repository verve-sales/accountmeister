ALTER TABLE "skill_sync_state" ADD COLUMN "profiles_sent_hash" text;--> statement-breakpoint
ALTER TABLE "skill_sync_state" ADD COLUMN "profiles_sent_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "teams" ADD COLUMN "is_line" boolean DEFAULT false NOT NULL;--> statement-breakpoint
UPDATE "teams" SET "is_line" = true WHERE "moco_unit_id" IS NOT NULL;
