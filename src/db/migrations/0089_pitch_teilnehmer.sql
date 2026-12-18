CREATE TABLE "credit_pitch_members" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"workspace_id" text NOT NULL,
	"pitch_id" text NOT NULL,
	"user_id" text NOT NULL,
	"credits" numeric(6, 1) NOT NULL,
	"approved_credits" numeric(6, 1),
	"accepted_credits" numeric(6, 1),
	"moco_contract_id" integer,
	"locked_at" timestamp with time zone,
	"lock_reason" text,
	"warned_at" timestamp with time zone,
	"full_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "credit_pitch_members" ADD CONSTRAINT "credit_pitch_members_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_pitch_members" ADD CONSTRAINT "credit_pitch_members_pitch_id_credit_pitches_id_fk" FOREIGN KEY ("pitch_id") REFERENCES "public"."credit_pitches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_pitch_members" ADD CONSTRAINT "credit_pitch_members_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "credit_pitch_members_uq" ON "credit_pitch_members" USING btree ("pitch_id","user_id");--> statement-breakpoint
CREATE INDEX "credit_pitch_members_user_ix" ON "credit_pitch_members" USING btree ("workspace_id","user_id");