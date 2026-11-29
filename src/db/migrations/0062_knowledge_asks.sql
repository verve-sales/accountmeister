CREATE TABLE "knowledge_asks" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"workspace_id" text NOT NULL,
	"week_start" date NOT NULL,
	"user_id" text NOT NULL,
	"account_id" text NOT NULL,
	"kind" text NOT NULL,
	"subject_id" text NOT NULL,
	"question" text NOT NULL,
	"why" text DEFAULT '' NOT NULL,
	"choices" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"link" text,
	"status" text DEFAULT 'OFFEN' NOT NULL,
	"answer" text,
	"answered_at" timestamp with time zone,
	"reminded_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "knowledge_asks" ADD CONSTRAINT "knowledge_asks_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_asks" ADD CONSTRAINT "knowledge_asks_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_asks" ADD CONSTRAINT "knowledge_asks_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "knowledge_asks_uq" ON "knowledge_asks" USING btree ("week_start","user_id","kind","subject_id");--> statement-breakpoint
CREATE INDEX "knowledge_asks_user_idx" ON "knowledge_asks" USING btree ("user_id","status");--> statement-breakpoint
CREATE INDEX "knowledge_asks_account_idx" ON "knowledge_asks" USING btree ("account_id");