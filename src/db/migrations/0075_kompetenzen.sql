CREATE TABLE "person_development" (
	"user_id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"goals" text DEFAULT '' NOT NULL,
	"updated_by" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "person_skill_assessments" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"workspace_id" text NOT NULL,
	"user_id" text NOT NULL,
	"entry_id" text NOT NULL,
	"kind" text NOT NULL,
	"level" text NOT NULL,
	"course" text DEFAULT '' NOT NULL,
	"last_used" integer,
	"at" timestamp with time zone NOT NULL,
	"synced_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "person_skill_confirmations" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"workspace_id" text NOT NULL,
	"user_id" text NOT NULL,
	"entry_id" text NOT NULL,
	"level" text NOT NULL,
	"note" text NOT NULL,
	"confirmed_by" text NOT NULL,
	"confirmed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_by" text,
	"revoked_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "person_skill_profiles" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"workspace_id" text NOT NULL,
	"user_id" text NOT NULL,
	"profile_id" text NOT NULL,
	"kind" text NOT NULL,
	"assigned_by" text,
	"assigned_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "skill_access_log" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"workspace_id" text NOT NULL,
	"actor_user_id" text NOT NULL,
	"subject_user_id" text NOT NULL,
	"day" date NOT NULL,
	"relation" text NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "skill_entries" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"workspace_id" text NOT NULL,
	"code" text NOT NULL,
	"area" text NOT NULL,
	"group_name" text,
	"name" text NOT NULL,
	"description" text,
	"scale" text DEFAULT 'LEVEL_4' NOT NULL,
	"anchors" jsonb,
	"tracks_last_used" boolean DEFAULT false NOT NULL,
	"status" text DEFAULT 'VALID' NOT NULL,
	"successors" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"legacy_ref" text,
	"catalog_version" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "skill_outbox" (
	"user_id" text NOT NULL,
	"workspace_id" text NOT NULL,
	"kind" text NOT NULL,
	"dirty_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sent_at" timestamp with time zone,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_error" text
);
--> statement-breakpoint
CREATE TABLE "skill_profile_requirements" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"profile_id" text NOT NULL,
	"entry_id" text NOT NULL,
	"level" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "skill_profiles" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"workspace_id" text NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"status" text DEFAULT 'DRAFT' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by" text,
	"updated_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "skill_sync_state" (
	"workspace_id" text PRIMARY KEY NOT NULL,
	"catalog_version" text,
	"catalog_synced_at" timestamp with time zone,
	"assessments_synced_at" timestamp with time zone,
	"last_error" text,
	"last_error_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "person_development" ADD CONSTRAINT "person_development_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "person_development" ADD CONSTRAINT "person_development_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "person_development" ADD CONSTRAINT "person_development_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "person_skill_assessments" ADD CONSTRAINT "person_skill_assessments_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "person_skill_assessments" ADD CONSTRAINT "person_skill_assessments_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "person_skill_assessments" ADD CONSTRAINT "person_skill_assessments_entry_id_skill_entries_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."skill_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "person_skill_confirmations" ADD CONSTRAINT "person_skill_confirmations_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "person_skill_confirmations" ADD CONSTRAINT "person_skill_confirmations_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "person_skill_confirmations" ADD CONSTRAINT "person_skill_confirmations_entry_id_skill_entries_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."skill_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "person_skill_confirmations" ADD CONSTRAINT "person_skill_confirmations_confirmed_by_users_id_fk" FOREIGN KEY ("confirmed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "person_skill_confirmations" ADD CONSTRAINT "person_skill_confirmations_revoked_by_users_id_fk" FOREIGN KEY ("revoked_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "person_skill_profiles" ADD CONSTRAINT "person_skill_profiles_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "person_skill_profiles" ADD CONSTRAINT "person_skill_profiles_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "person_skill_profiles" ADD CONSTRAINT "person_skill_profiles_profile_id_skill_profiles_id_fk" FOREIGN KEY ("profile_id") REFERENCES "public"."skill_profiles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "person_skill_profiles" ADD CONSTRAINT "person_skill_profiles_assigned_by_users_id_fk" FOREIGN KEY ("assigned_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skill_access_log" ADD CONSTRAINT "skill_access_log_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skill_access_log" ADD CONSTRAINT "skill_access_log_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skill_access_log" ADD CONSTRAINT "skill_access_log_subject_user_id_users_id_fk" FOREIGN KEY ("subject_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skill_entries" ADD CONSTRAINT "skill_entries_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skill_outbox" ADD CONSTRAINT "skill_outbox_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skill_outbox" ADD CONSTRAINT "skill_outbox_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skill_profile_requirements" ADD CONSTRAINT "skill_profile_requirements_profile_id_skill_profiles_id_fk" FOREIGN KEY ("profile_id") REFERENCES "public"."skill_profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skill_profile_requirements" ADD CONSTRAINT "skill_profile_requirements_entry_id_skill_entries_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."skill_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skill_profiles" ADD CONSTRAINT "skill_profiles_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skill_profiles" ADD CONSTRAINT "skill_profiles_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skill_profiles" ADD CONSTRAINT "skill_profiles_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skill_sync_state" ADD CONSTRAINT "skill_sync_state_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "person_skill_assessments_uq" ON "person_skill_assessments" USING btree ("user_id","entry_id","kind","course");--> statement-breakpoint
CREATE INDEX "person_skill_assessments_ws_idx" ON "person_skill_assessments" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "person_skill_confirmations_user_idx" ON "person_skill_confirmations" USING btree ("user_id","entry_id");--> statement-breakpoint
CREATE UNIQUE INDEX "person_skill_profiles_uq" ON "person_skill_profiles" USING btree ("user_id","profile_id","kind");--> statement-breakpoint
CREATE INDEX "person_skill_profiles_ws_idx" ON "person_skill_profiles" USING btree ("workspace_id");--> statement-breakpoint
CREATE UNIQUE INDEX "skill_access_log_uq" ON "skill_access_log" USING btree ("actor_user_id","subject_user_id","day");--> statement-breakpoint
CREATE INDEX "skill_access_log_subject_idx" ON "skill_access_log" USING btree ("subject_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "skill_entries_ws_code_uq" ON "skill_entries" USING btree ("workspace_id","code");--> statement-breakpoint
CREATE UNIQUE INDEX "skill_outbox_uq" ON "skill_outbox" USING btree ("user_id","kind");--> statement-breakpoint
CREATE UNIQUE INDEX "skill_profile_requirements_uq" ON "skill_profile_requirements" USING btree ("profile_id","entry_id");--> statement-breakpoint
CREATE UNIQUE INDEX "skill_profiles_ws_code_uq" ON "skill_profiles" USING btree ("workspace_id","code");