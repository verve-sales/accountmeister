ALTER TABLE "ai_moves" DROP CONSTRAINT "ai_moves_account_id_accounts_id_fk";
--> statement-breakpoint
ALTER TABLE "ai_moves" DROP CONSTRAINT "ai_moves_setup_id_project_setups_id_fk";
--> statement-breakpoint
ALTER TABLE "ai_moves" ADD CONSTRAINT "ai_moves_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_moves" ADD CONSTRAINT "ai_moves_setup_id_project_setups_id_fk" FOREIGN KEY ("setup_id") REFERENCES "public"."project_setups"("id") ON DELETE set null ON UPDATE no action;