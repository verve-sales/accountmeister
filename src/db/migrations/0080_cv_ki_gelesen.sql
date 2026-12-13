ALTER TABLE "skill_cv_terms" DROP CONSTRAINT "skill_cv_terms_source_ck";--> statement-breakpoint
ALTER TABLE "skill_cv_uploads" ADD COLUMN "via_ai" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "skill_cv_terms" ADD CONSTRAINT "skill_cv_terms_source_ck" CHECK ("skill_cv_terms"."source" in ('KOMPETENZ','ZERTIFIKAT','BRANCHE','SPRACHE','ABGELEITET'));