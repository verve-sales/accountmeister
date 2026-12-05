CREATE UNIQUE INDEX "person_skill_confirmations_active_uq" ON "person_skill_confirmations" USING btree ("user_id","entry_id") WHERE "person_skill_confirmations"."revoked_at" is null;--> statement-breakpoint
ALTER TABLE "person_skill_assessments" ADD CONSTRAINT "person_skill_assessments_kind_ck" CHECK ("person_skill_assessments"."kind" in ('SELF','COURSE'));--> statement-breakpoint
ALTER TABLE "person_skill_assessments" ADD CONSTRAINT "person_skill_assessments_level_ck" CHECK ("person_skill_assessments"."level" in ('1','2','3','4','A1','A2','B1','B2','C1','C2'));--> statement-breakpoint
ALTER TABLE "person_skill_confirmations" ADD CONSTRAINT "person_skill_confirmations_not_self_ck" CHECK ("person_skill_confirmations"."confirmed_by" <> "person_skill_confirmations"."user_id");--> statement-breakpoint
ALTER TABLE "person_skill_confirmations" ADD CONSTRAINT "person_skill_confirmations_level_ck" CHECK ("person_skill_confirmations"."level" in ('1','2','3','4','A1','A2','B1','B2','C1','C2'));--> statement-breakpoint
ALTER TABLE "person_skill_profiles" ADD CONSTRAINT "person_skill_profiles_kind_ck" CHECK ("person_skill_profiles"."kind" in ('CURRENT','TARGET'));--> statement-breakpoint
ALTER TABLE "skill_access_log" ADD CONSTRAINT "skill_access_log_relation_ck" CHECK ("skill_access_log"."relation" in ('LEAD','CEO'));--> statement-breakpoint
ALTER TABLE "skill_access_log" ADD CONSTRAINT "skill_access_log_not_self_ck" CHECK ("skill_access_log"."actor_user_id" <> "skill_access_log"."subject_user_id");--> statement-breakpoint
ALTER TABLE "skill_entries" ADD CONSTRAINT "skill_entries_code_ck" CHECK ("skill_entries"."code" ~ '^VK-[0-9]{4}$');--> statement-breakpoint
ALTER TABLE "skill_entries" ADD CONSTRAINT "skill_entries_scale_ck" CHECK ("skill_entries"."scale" in ('LEVEL_4','CEFR'));--> statement-breakpoint
ALTER TABLE "skill_entries" ADD CONSTRAINT "skill_entries_status_ck" CHECK ("skill_entries"."status" in ('VALID','DRAFT','RETIRED'));--> statement-breakpoint
ALTER TABLE "skill_entries" ADD CONSTRAINT "skill_entries_area_ck" CHECK ("skill_entries"."area" in ('CORE','CRAFT','TOOL','TECHNOLOGY','METHOD','INDUSTRY','LANGUAGE'));--> statement-breakpoint
ALTER TABLE "skill_outbox" ADD CONSTRAINT "skill_outbox_kind_ck" CHECK ("skill_outbox"."kind" in ('TARGETS','CONFIRMATIONS'));--> statement-breakpoint
ALTER TABLE "skill_profile_requirements" ADD CONSTRAINT "skill_profile_requirements_level_ck" CHECK ("skill_profile_requirements"."level" in ('1','2','3','4','A1','A2','B1','B2','C1','C2'));--> statement-breakpoint
ALTER TABLE "skill_profiles" ADD CONSTRAINT "skill_profiles_code_ck" CHECK ("skill_profiles"."code" ~ '^VP-[0-9]{4}$');--> statement-breakpoint
ALTER TABLE "skill_profiles" ADD CONSTRAINT "skill_profiles_status_ck" CHECK ("skill_profiles"."status" in ('DRAFT','VALID','RETIRED'));