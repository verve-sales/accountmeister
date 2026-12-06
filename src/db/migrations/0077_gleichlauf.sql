CREATE TABLE "sync_deviations" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"workspace_id" text NOT NULL,
	"key" text NOT NULL,
	"source" text NOT NULL,
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"detail" text DEFAULT '' NOT NULL,
	"href" text NOT NULL,
	"external" text,
	"owner_user_id" text,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_at" timestamp with time zone,
	"alerted_ops_at" timestamp with time zone,
	"alerted_ceo_at" timestamp with time zone,
	CONSTRAINT "sync_deviations_source_ck" CHECK ("sync_deviations"."source" in ('MOCO_HINWEIS','ABGLEICH','UEBERGABE','EINSATZ_OHNE_PROJEKT'))
);
--> statement-breakpoint
ALTER TABLE "sync_deviations" ADD CONSTRAINT "sync_deviations_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sync_deviations" ADD CONSTRAINT "sync_deviations_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "sync_deviations_key_uq" ON "sync_deviations" USING btree ("workspace_id","key");--> statement-breakpoint
CREATE INDEX "sync_deviations_open_idx" ON "sync_deviations" USING btree ("workspace_id","resolved_at");--> statement-breakpoint
-- e136: Der alte Auftragseingang ist stillgelegt; laufende Vorgänge und offene Übergaben daraus werden geschlossen.
UPDATE "conversions" SET "status" = 'ABGEBROCHEN', "ended_reason" = 'Stillgelegt: Der Weg läuft jetzt über „Angebot & Bestellung“ (e136).', "updated_at" = now() WHERE "status" IN ('LAUFEND', 'RUHEND');
--> statement-breakpoint
UPDATE "backoffice_handovers" SET "status" = 'ZURUECKGEZOGEN', "ack_note" = 'Bei der Umstellung auf „Nicht im Gleichlauf“ geschlossen (e136).', "ack_at" = now() WHERE "status" = 'OFFEN';
