ALTER TABLE "fact_changes" DROP CONSTRAINT "fact_changes_fact_fk";
--> statement-breakpoint
ALTER TABLE "address_translations" ALTER COLUMN "form" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "terms" ADD COLUMN "human_fields" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "fact_changes" ADD CONSTRAINT "fact_changes_fact_fk" FOREIGN KEY ("project_id","fact_id") REFERENCES "public"."facts"("project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "fact_changes_version_fact_original" ON "fact_changes" USING btree ("project_id","version","fact_id") WHERE "fact_changes"."language" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "fact_changes_version_fact_language" ON "fact_changes" USING btree ("project_id","version","fact_id","language") WHERE "fact_changes"."language" is not null;--> statement-breakpoint
ALTER TABLE "terms" ADD CONSTRAINT "terms_human_fields_check" CHECK (jsonb_typeof("terms"."human_fields") = 'array');