CREATE TABLE "users" (
	"id" uuid PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"email" text,
	"email_verified" boolean DEFAULT false NOT NULL,
	"image" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_email_unique" UNIQUE("email")
);
--> statement-breakpoint
CREATE TABLE "workspaces" (
	"id" uuid PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"owner_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "events" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "events_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"workspace_id" uuid NOT NULL,
	"channel" text NOT NULL,
	"type" text NOT NULL,
	"payload" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "model_choices" (
	"workspace_id" uuid NOT NULL,
	"field" text NOT NULL,
	"service_id" uuid,
	"model_id" text,
	"params" jsonb DEFAULT '{}'::jsonb NOT NULL,
	CONSTRAINT "model_choices_workspace_id_field_pk" PRIMARY KEY("workspace_id","field"),
	CONSTRAINT "model_choices_field_check" CHECK ("model_choices"."field" in ('junior', 'middle', 'strong', 'uncensored', 'extraction_agent'))
);
--> statement-breakpoint
CREATE TABLE "model_service_models" (
	"service_id" uuid NOT NULL,
	"model_id" text NOT NULL,
	"info" jsonb NOT NULL,
	"list_version" integer NOT NULL,
	"fetched_at" timestamp with time zone NOT NULL,
	CONSTRAINT "model_service_models_service_id_model_id_pk" PRIMARY KEY("service_id","model_id")
);
--> statement-breakpoint
CREATE TABLE "model_services" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"base_url" text,
	"key_cipher" text,
	"key_hint" text,
	"headers" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"structured_mode" text,
	"enabled" boolean DEFAULT true NOT NULL,
	"status" text DEFAULT 'unchecked' NOT NULL,
	"status_detail" text,
	"checked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "model_services_workspace_id_id_unique" UNIQUE("workspace_id","id"),
	CONSTRAINT "model_services_kind_check" CHECK ("model_services"."kind" in ('anthropic', 'openai', 'google', 'openrouter', 'openai-compatible')),
	CONSTRAINT "model_services_structured_mode_check" CHECK ("model_services"."structured_mode" in ('native', 'prompt')),
	CONSTRAINT "model_services_status_check" CHECK ("model_services"."status" in ('ok', 'error', 'unchecked'))
);
--> statement-breakpoint
CREATE TABLE "role_holds" (
	"workspace_id" uuid NOT NULL,
	"field" text NOT NULL,
	"reason" text NOT NULL,
	"detail" text,
	"since" timestamp with time zone DEFAULT now() NOT NULL,
	"retry_at" timestamp with time zone,
	CONSTRAINT "role_holds_workspace_id_field_pk" PRIMARY KEY("workspace_id","field"),
	CONSTRAINT "role_holds_field_check" CHECK ("role_holds"."field" in ('junior', 'middle', 'strong', 'uncensored', 'extraction_agent'))
);
--> statement-breakpoint
CREATE TABLE "settings" (
	"scope_type" text NOT NULL,
	"scope_id" text DEFAULT '' NOT NULL,
	"key" text NOT NULL,
	"value" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "settings_scope_type_scope_id_key_pk" PRIMARY KEY("scope_type","scope_id","key"),
	CONSTRAINT "settings_scope_type_check" CHECK ("settings"."scope_type" in ('app', 'workspace', 'user')),
	CONSTRAINT "settings_scope_id_check" CHECK (("settings"."scope_type" = 'app') = ("settings"."scope_id" = ''))
);
--> statement-breakpoint
CREATE TABLE "job_attempts" (
	"attempt_id" uuid PRIMARY KEY NOT NULL,
	"job_id" bigint NOT NULL,
	"worker" text NOT NULL,
	"status" text NOT NULL,
	"error_class" text,
	"service_id" uuid,
	"model_id" text,
	"input_tokens" integer,
	"cached_input_tokens" integer,
	"output_tokens" integer,
	"cost_usd" numeric,
	"calls" integer,
	"unreadable" integer,
	"repaired" integer,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone,
	CONSTRAINT "job_attempts_status_check" CHECK ("job_attempts"."status" in ('running', 'ok', 'error', 'discarded'))
);
--> statement-breakpoint
CREATE TABLE "jobs" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "jobs_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"workspace_id" uuid NOT NULL,
	"project_id" uuid,
	"run_id" bigint,
	"kind" text NOT NULL,
	"scope" text NOT NULL,
	"priority" integer DEFAULT 100 NOT NULL,
	"status" text NOT NULL,
	"attempt_id" uuid,
	"lease_until" timestamp with time zone,
	"attempts" integer DEFAULT 0 NOT NULL,
	"error_class" text,
	"closed_reason" text,
	"basis" jsonb,
	"checkpoint" jsonb,
	"parent_id" bigint,
	"run_again" boolean DEFAULT false NOT NULL,
	"run_again_basis" jsonb,
	"cost_usd" numeric DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "jobs_status_check" CHECK ("jobs"."status" in ('queued', 'running', 'done', 'failed', 'cancelled', 'superseded'))
);
--> statement-breakpoint
CREATE TABLE "model_calls" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "model_calls_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"attempt_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"field" text NOT NULL,
	"service_id" uuid NOT NULL,
	"model_id" text NOT NULL,
	"outcome" text NOT NULL,
	"repaired" boolean DEFAULT false NOT NULL,
	"input_tokens" integer DEFAULT 0 NOT NULL,
	"cached_input_tokens" integer DEFAULT 0 NOT NULL,
	"output_tokens" integer DEFAULT 0 NOT NULL,
	"ms" integer NOT NULL,
	"cost_usd" numeric DEFAULT 0 NOT NULL,
	"response" text,
	"error_detail" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "model_calls_field_check" CHECK ("model_calls"."field" in ('junior', 'middle', 'strong', 'uncensored', 'extraction_agent'))
);
--> statement-breakpoint
CREATE TABLE "runs" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "runs_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"workspace_id" uuid NOT NULL,
	"project_id" uuid,
	"state" text NOT NULL,
	"scope" jsonb,
	"started_by" uuid NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone,
	"report" jsonb,
	CONSTRAINT "runs_workspace_id_id_unique" UNIQUE("workspace_id","id"),
	CONSTRAINT "runs_state_check" CHECK ("runs"."state" in ('running', 'paused', 'stopping', 'ended'))
);
--> statement-breakpoint
ALTER TABLE "workspaces" ADD CONSTRAINT "workspaces_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "model_choices" ADD CONSTRAINT "model_choices_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "model_choices" ADD CONSTRAINT "model_choices_service_fk" FOREIGN KEY ("workspace_id","service_id") REFERENCES "public"."model_services"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "model_service_models" ADD CONSTRAINT "model_service_models_service_id_model_services_id_fk" FOREIGN KEY ("service_id") REFERENCES "public"."model_services"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "model_services" ADD CONSTRAINT "model_services_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_holds" ADD CONSTRAINT "role_holds_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_attempts" ADD CONSTRAINT "job_attempts_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_parent_id_jobs_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."jobs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_run_fk" FOREIGN KEY ("workspace_id","run_id") REFERENCES "public"."runs"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "model_calls" ADD CONSTRAINT "model_calls_attempt_id_job_attempts_attempt_id_fk" FOREIGN KEY ("attempt_id") REFERENCES "public"."job_attempts"("attempt_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_started_by_users_id_fk" FOREIGN KEY ("started_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "events_workspace_channel_id" ON "events" USING btree ("workspace_id","channel","id");--> statement-breakpoint
CREATE INDEX "job_attempts_job" ON "job_attempts" USING btree ("job_id");--> statement-breakpoint
CREATE INDEX "jobs_claim" ON "jobs" USING btree ("priority","id") WHERE "jobs"."status" in ('queued', 'running');--> statement-breakpoint
CREATE UNIQUE INDEX "jobs_standing_scope" ON "jobs" USING btree ("workspace_id","project_id","kind","scope") NULLS NOT DISTINCT WHERE "jobs"."status" <> 'superseded';--> statement-breakpoint
CREATE INDEX "jobs_parent" ON "jobs" USING btree ("parent_id") WHERE "jobs"."parent_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "model_calls_attempt_seq" ON "model_calls" USING btree ("attempt_id","seq");