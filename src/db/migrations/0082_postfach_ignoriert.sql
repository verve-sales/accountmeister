CREATE TABLE "mailbox_ignored" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"workspace_id" text NOT NULL,
	"user_id" text NOT NULL,
	"kind" text NOT NULL,
	"external_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mailbox_ignored_kind_ck" CHECK ("mailbox_ignored"."kind" in ('MAIL','TERMIN','CHAT'))
);
--> statement-breakpoint
ALTER TABLE "mailbox_ignored" ADD CONSTRAINT "mailbox_ignored_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mailbox_ignored" ADD CONSTRAINT "mailbox_ignored_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "mailbox_ignored_uq" ON "mailbox_ignored" USING btree ("user_id","kind","external_id");