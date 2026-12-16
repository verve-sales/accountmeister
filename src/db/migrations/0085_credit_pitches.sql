CREATE TABLE "credit_pitches" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"workspace_id" text NOT NULL,
	"user_id" text NOT NULL,
	"year" integer NOT NULL,
	"title" text NOT NULL,
	"description" text NOT NULL,
	"benefit" text NOT NULL,
	"effort_days" numeric(6, 1) NOT NULL,
	"done_criteria" text NOT NULL,
	"planned_done" date NOT NULL,
	"status" text DEFAULT 'ENTWURF' NOT NULL,
	"submitted_at" timestamp with time zone,
	"approved_credits" numeric(6, 1),
	"decided_by" text,
	"decided_at" timestamp with time zone,
	"decision_note" text,
	"moco_project_id" integer,
	"moco_task_id" integer,
	"moco_contract_id" integer,
	"moco_started_at" timestamp with time zone,
	"done_note" text,
	"done_at" timestamp with time zone,
	"accepted_credits" numeric(6, 1),
	"accepted_by" text,
	"accepted_at" timestamp with time zone,
	"accept_note" text,
	"locked_at" timestamp with time zone,
	"lock_reason" text,
	"warned_at" timestamp with time zone,
	"full_at" timestamp with time zone,
	"year_end_at" timestamp with time zone,
	"checkin_on" date,
	"checkin_at" timestamp with time zone,
	"due_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "credit_pitches_status_ck" CHECK ("credit_pitches"."status" in ('ENTWURF','EINGEREICHT','ZURUECK','ABGELEHNT','ZURUECKGEZOGEN','FREIGEGEBEN','ANGELEGT','FERTIG','ABGENOMMEN'))
);
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "credit_sponsor" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "credit_pitches" ADD CONSTRAINT "credit_pitches_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_pitches" ADD CONSTRAINT "credit_pitches_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_pitches" ADD CONSTRAINT "credit_pitches_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_pitches" ADD CONSTRAINT "credit_pitches_accepted_by_users_id_fk" FOREIGN KEY ("accepted_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "credit_pitches_user_ix" ON "credit_pitches" USING btree ("workspace_id","user_id","year");--> statement-breakpoint
CREATE UNIQUE INDEX "credit_pitches_moco_uq" ON "credit_pitches" USING btree ("workspace_id","moco_project_id");