CREATE TABLE "skill_cv_suggestions" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"workspace_id" text NOT NULL,
	"user_id" text NOT NULL,
	"entry_id" text NOT NULL,
	"level" text NOT NULL,
	"projects" integer DEFAULT 0 NOT NULL,
	"months" integer DEFAULT 0 NOT NULL,
	"last_year" integer,
	"terms" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" text DEFAULT 'OPEN' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_at" timestamp with time zone,
	CONSTRAINT "skill_cv_suggestions_status_ck" CHECK ("skill_cv_suggestions"."status" in ('OPEN','ACCEPTED','REJECTED'))
);
--> statement-breakpoint
CREATE TABLE "skill_cv_terms" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"workspace_id" text NOT NULL,
	"user_id" text NOT NULL,
	"upload_id" text NOT NULL,
	"term" text NOT NULL,
	"label" text NOT NULL,
	"source" text NOT NULL,
	"projects" integer DEFAULT 0 NOT NULL,
	"months" integer DEFAULT 0 NOT NULL,
	"last_year" integer,
	"level" text,
	"choice" text,
	CONSTRAINT "skill_cv_terms_source_ck" CHECK ("skill_cv_terms"."source" in ('KOMPETENZ','ZERTIFIKAT','BRANCHE','SPRACHE'))
);
--> statement-breakpoint
CREATE TABLE "skill_cv_uploads" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"workspace_id" text NOT NULL,
	"user_id" text NOT NULL,
	"uploaded_by" text NOT NULL,
	"file_name" text NOT NULL,
	"checksum" text NOT NULL,
	"profil_id" text NOT NULL,
	"status" text DEFAULT 'PREVIEW' NOT NULL,
	"name_mismatch" boolean DEFAULT false NOT NULL,
	"positions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"uploaded_at" timestamp with time zone DEFAULT now() NOT NULL,
	"applied_at" timestamp with time zone,
	CONSTRAINT "skill_cv_uploads_status_ck" CHECK ("skill_cv_uploads"."status" in ('PREVIEW','APPLIED','SUPERSEDED','REVOKED'))
);
--> statement-breakpoint
CREATE TABLE "skill_term_map" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"workspace_id" text NOT NULL,
	"term" text NOT NULL,
	"label" text NOT NULL,
	"kind" text NOT NULL,
	"entry_codes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"decided_by" text,
	"decided_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "skill_term_map_kind_ck" CHECK ("skill_term_map"."kind" in ('MAP','WISH','KEYWORD','PROPOSED'))
);
--> statement-breakpoint
ALTER TABLE "skill_outbox" DROP CONSTRAINT "skill_outbox_kind_ck";--> statement-breakpoint
ALTER TABLE "skill_outbox" ADD COLUMN "sent_hash" text;--> statement-breakpoint
ALTER TABLE "skill_outbox" ADD COLUMN "blocked_reason" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "academy_participant" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "academy_role" text DEFAULT 'learner' NOT NULL;--> statement-breakpoint
ALTER TABLE "skill_cv_suggestions" ADD CONSTRAINT "skill_cv_suggestions_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skill_cv_suggestions" ADD CONSTRAINT "skill_cv_suggestions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skill_cv_suggestions" ADD CONSTRAINT "skill_cv_suggestions_entry_id_skill_entries_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."skill_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skill_cv_terms" ADD CONSTRAINT "skill_cv_terms_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skill_cv_terms" ADD CONSTRAINT "skill_cv_terms_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skill_cv_terms" ADD CONSTRAINT "skill_cv_terms_upload_id_skill_cv_uploads_id_fk" FOREIGN KEY ("upload_id") REFERENCES "public"."skill_cv_uploads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skill_cv_uploads" ADD CONSTRAINT "skill_cv_uploads_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skill_cv_uploads" ADD CONSTRAINT "skill_cv_uploads_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skill_cv_uploads" ADD CONSTRAINT "skill_cv_uploads_uploaded_by_users_id_fk" FOREIGN KEY ("uploaded_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skill_term_map" ADD CONSTRAINT "skill_term_map_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skill_term_map" ADD CONSTRAINT "skill_term_map_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "skill_cv_suggestions_uq" ON "skill_cv_suggestions" USING btree ("user_id","entry_id");--> statement-breakpoint
CREATE INDEX "skill_cv_suggestions_ws_idx" ON "skill_cv_suggestions" USING btree ("workspace_id");--> statement-breakpoint
CREATE UNIQUE INDEX "skill_cv_terms_uq" ON "skill_cv_terms" USING btree ("upload_id","source","term");--> statement-breakpoint
CREATE INDEX "skill_cv_terms_ws_term_idx" ON "skill_cv_terms" USING btree ("workspace_id","term");--> statement-breakpoint
CREATE INDEX "skill_cv_uploads_user_idx" ON "skill_cv_uploads" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "skill_term_map_uq" ON "skill_term_map" USING btree ("workspace_id","term");--> statement-breakpoint
ALTER TABLE "skill_outbox" ADD CONSTRAINT "skill_outbox_kind_ck" CHECK ("skill_outbox"."kind" in ('PERSON','TARGETS','CONFIRMATIONS','ASSESSMENTS'));--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_academy_role_ck" CHECK ("users"."academy_role" in ('learner','author'));