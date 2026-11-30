CREATE TABLE "strands" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"workspace_id" text NOT NULL,
	"group_account_id" text NOT NULL,
	"freelancer_id" text,
	"internal_user_id" text,
	"parallel_note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "candidacies" ADD COLUMN "strand_id" text;--> statement-breakpoint
ALTER TABLE "engagements" ADD COLUMN "strand_id" text;--> statement-breakpoint
ALTER TABLE "order_cases" ADD COLUMN "strand_id" text;--> statement-breakpoint
ALTER TABLE "strands" ADD CONSTRAINT "strands_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "strands" ADD CONSTRAINT "strands_group_account_id_accounts_id_fk" FOREIGN KEY ("group_account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "strands" ADD CONSTRAINT "strands_freelancer_id_freelancers_id_fk" FOREIGN KEY ("freelancer_id") REFERENCES "public"."freelancers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "strands" ADD CONSTRAINT "strands_internal_user_id_users_id_fk" FOREIGN KEY ("internal_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "strands_person_idx" ON "strands" USING btree ("workspace_id","group_account_id","freelancer_id","internal_user_id");--> statement-breakpoint
ALTER TABLE "candidacies" ADD CONSTRAINT "candidacies_strand_id_strands_id_fk" FOREIGN KEY ("strand_id") REFERENCES "public"."strands"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "engagements" ADD CONSTRAINT "engagements_strand_id_strands_id_fk" FOREIGN KEY ("strand_id") REFERENCES "public"."strands"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_cases" ADD CONSTRAINT "order_cases_strand_id_strands_id_fk" FOREIGN KEY ("strand_id") REFERENCES "public"."strands"("id") ON DELETE set null ON UPDATE no action;