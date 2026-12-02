CREATE TABLE "credit_budgets" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"workspace_id" text NOT NULL,
	"moco_project_id" integer NOT NULL,
	"moco_user_id" integer NOT NULL,
	"project_name" text NOT NULL,
	"budget" numeric(12, 2),
	"synced_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "user_credit_hours" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"workspace_id" text NOT NULL,
	"user_id" text NOT NULL,
	"month" text NOT NULL,
	"moco_project_id" integer NOT NULL,
	"project_name" text NOT NULL,
	"hours" numeric(8, 2) DEFAULT 0 NOT NULL
);
--> statement-breakpoint
ALTER TABLE "credit_budgets" ADD CONSTRAINT "credit_budgets_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_credit_hours" ADD CONSTRAINT "user_credit_hours_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_credit_hours" ADD CONSTRAINT "user_credit_hours_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "credit_budgets_uq" ON "credit_budgets" USING btree ("workspace_id","moco_project_id","moco_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "user_credit_hours_uq" ON "user_credit_hours" USING btree ("user_id","month","moco_project_id");