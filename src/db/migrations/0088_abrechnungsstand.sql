ALTER TABLE "timesheets" ADD COLUMN "billed_invoice_status" text;--> statement-breakpoint
ALTER TABLE "timesheets" ADD COLUMN "billed_sent_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "timesheets" ADD COLUMN "billed_paid_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "timesheets" ADD COLUMN "credit_requested_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "timesheets" ADD COLUMN "credit_requested_by" text;--> statement-breakpoint
ALTER TABLE "timesheets" ADD CONSTRAINT "timesheets_credit_requested_by_users_id_fk" FOREIGN KEY ("credit_requested_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;