CREATE TABLE "ai_moves" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"workspace_id" text NOT NULL,
	"batch_id" text NOT NULL,
	"origin" text NOT NULL,
	"account_id" text NOT NULL,
	"setup_id" text,
	"for_user_id" text,
	"category" text NOT NULL,
	"title" text NOT NULL,
	"why" text DEFAULT '' NOT NULL,
	"evidence" text DEFAULT '' NOT NULL,
	"due_date" date,
	"status" text DEFAULT 'OFFEN' NOT NULL,
	"reject_reason" text,
	"edited" boolean DEFAULT false NOT NULL,
	"action_id" text,
	"source" text DEFAULT 'REGEL' NOT NULL,
	"ai_job_id" text,
	"created_by" text NOT NULL,
	"decided_by" text,
	"decided_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ai_moves" ADD CONSTRAINT "ai_moves_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_moves" ADD CONSTRAINT "ai_moves_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_moves" ADD CONSTRAINT "ai_moves_setup_id_project_setups_id_fk" FOREIGN KEY ("setup_id") REFERENCES "public"."project_setups"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_moves" ADD CONSTRAINT "ai_moves_for_user_id_users_id_fk" FOREIGN KEY ("for_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_moves" ADD CONSTRAINT "ai_moves_action_id_actions_id_fk" FOREIGN KEY ("action_id") REFERENCES "public"."actions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_moves" ADD CONSTRAINT "ai_moves_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_moves" ADD CONSTRAINT "ai_moves_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ai_moves_ws_status_idx" ON "ai_moves" USING btree ("workspace_id","status");--> statement-breakpoint
CREATE INDEX "ai_moves_account_idx" ON "ai_moves" USING btree ("account_id");