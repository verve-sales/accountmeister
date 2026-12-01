ALTER TABLE "moco_hours" ADD COLUMN "billed_entries" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "timesheets" ADD COLUMN "billed_moco_invoice_id" integer;--> statement-breakpoint
ALTER TABLE "timesheets" ADD COLUMN "billed_ref" text;