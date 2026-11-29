CREATE TABLE "moco_hours" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"workspace_id" text NOT NULL,
	"engagement_id" text NOT NULL,
	"month" text NOT NULL,
	"hours" numeric(8, 2) NOT NULL,
	"entries" integer DEFAULT 0 NOT NULL,
	"synced_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "timesheet_feedback" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"workspace_id" text NOT NULL,
	"timesheet_id" text,
	"user_id" text NOT NULL,
	"verdict" text NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"handled_at" timestamp with time zone,
	"handled_by" text
);
--> statement-breakpoint
ALTER TABLE "timesheets" ADD COLUMN "moco_state" text;--> statement-breakpoint
ALTER TABLE "timesheets" ADD COLUMN "moco_activities" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "timesheets" ADD COLUMN "moco_hours" numeric(8, 2);--> statement-breakpoint
ALTER TABLE "timesheets" ADD COLUMN "moco_booked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "timesheets" ADD COLUMN "moco_error" text;--> statement-breakpoint
ALTER TABLE "timesheets" ADD COLUMN "moco_tasks" jsonb;--> statement-breakpoint
ALTER TABLE "moco_hours" ADD CONSTRAINT "moco_hours_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "moco_hours" ADD CONSTRAINT "moco_hours_engagement_id_engagements_id_fk" FOREIGN KEY ("engagement_id") REFERENCES "public"."engagements"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "timesheet_feedback" ADD CONSTRAINT "timesheet_feedback_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "timesheet_feedback" ADD CONSTRAINT "timesheet_feedback_timesheet_id_timesheets_id_fk" FOREIGN KEY ("timesheet_id") REFERENCES "public"."timesheets"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "timesheet_feedback" ADD CONSTRAINT "timesheet_feedback_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "timesheet_feedback" ADD CONSTRAINT "timesheet_feedback_handled_by_users_id_fk" FOREIGN KEY ("handled_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "moco_hours_eng_month_uq" ON "moco_hours" USING btree ("engagement_id","month");--> statement-breakpoint
CREATE INDEX "timesheet_feedback_ws_idx" ON "timesheet_feedback" USING btree ("workspace_id","created_at");