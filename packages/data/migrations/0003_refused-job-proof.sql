ALTER TABLE "role_holds" ADD COLUMN "failed_job_ids" bigint[] DEFAULT '{}'::bigint[] NOT NULL;--> statement-breakpoint
ALTER TABLE "model_calls" ADD COLUMN "generation" integer;