CREATE TABLE "timesheets" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"workspace_id" text NOT NULL,
	"engagement_id" text NOT NULL,
	"month" text NOT NULL,
	"status" text DEFAULT 'HOCHGELADEN' NOT NULL,
	"version_no" integer DEFAULT 1 NOT NULL,
	"file_name" text NOT NULL,
	"mime_type" text NOT NULL,
	"sha256" text NOT NULL,
	"storage_path" text,
	"entries" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"read_hours" numeric(8, 2),
	"stated_hours" numeric(8, 2),
	"order_numbers" text[] DEFAULT '{}' NOT NULL,
	"checks" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"read_source" text DEFAULT 'REGEL' NOT NULL,
	"confirmed_hours" numeric(8, 2),
	"customer_approved" boolean,
	"confirmed_by" text,
	"confirmed_at" timestamp with time zone,
	"clarify_note" text,
	"sp_web_url" text,
	"sp_drive_id" text,
	"sp_item_id" text,
	"sp_file_name" text,
	"sp_error" text,
	"billed_at" timestamp with time zone,
	"billed_by" text,
	"payout_at" timestamp with time zone,
	"payout_by" text,
	"versions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"uploaded_by" text NOT NULL,
	"uploaded_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
ALTER TABLE "timesheets" ADD CONSTRAINT "timesheets_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "timesheets" ADD CONSTRAINT "timesheets_engagement_id_engagements_id_fk" FOREIGN KEY ("engagement_id") REFERENCES "public"."engagements"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "timesheets" ADD CONSTRAINT "timesheets_confirmed_by_users_id_fk" FOREIGN KEY ("confirmed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "timesheets" ADD CONSTRAINT "timesheets_billed_by_users_id_fk" FOREIGN KEY ("billed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "timesheets" ADD CONSTRAINT "timesheets_payout_by_users_id_fk" FOREIGN KEY ("payout_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "timesheets" ADD CONSTRAINT "timesheets_uploaded_by_users_id_fk" FOREIGN KEY ("uploaded_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "timesheets_eng_month_uq" ON "timesheets" USING btree ("engagement_id","month");--> statement-breakpoint
CREATE INDEX "timesheets_ws_month_idx" ON "timesheets" USING btree ("workspace_id","month");