CREATE TABLE "decision_lines" (
	"project_id" uuid NOT NULL,
	"decision_id" uuid NOT NULL,
	"line_id" uuid NOT NULL,
	CONSTRAINT "decision_lines_decision_id_line_id_pk" PRIMARY KEY("decision_id","line_id")
);
--> statement-breakpoint
CREATE TABLE "decisions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"question" text NOT NULL,
	"fact_id" uuid,
	"scene_id" uuid,
	"speaker_id" uuid,
	"language" text,
	"subject_id" uuid GENERATED ALWAYS AS (coalesce("decisions"."fact_id", "decisions"."scene_id", "decisions"."speaker_id")) STORED NOT NULL,
	"state" text DEFAULT 'open' NOT NULL,
	"opened_at" timestamp with time zone DEFAULT now() NOT NULL,
	"closed_at" timestamp with time zone,
	"settled_version" integer,
	"closed_by" uuid,
	CONSTRAINT "decisions_project_id_id_unique" UNIQUE("project_id","id"),
	CONSTRAINT "decisions_question_check" CHECK ("decisions"."question" in ('speaker_card', 'character_gender', 'term_bearer', 'scene_narrator', 'character_name', 'term_form', 'term_translations')),
	CONSTRAINT "decisions_subject_check" CHECK (num_nonnulls("decisions"."fact_id", "decisions"."scene_id", "decisions"."speaker_id") = 1),
	CONSTRAINT "decisions_speaker_check" CHECK (("decisions"."question" = 'speaker_card') = ("decisions"."speaker_id" is not null)),
	CONSTRAINT "decisions_scene_check" CHECK (("decisions"."question" = 'scene_narrator') = ("decisions"."scene_id" is not null)),
	CONSTRAINT "decisions_language_check" CHECK (("decisions"."question" in ('character_name', 'term_form', 'term_translations')) = ("decisions"."language" is not null)),
	CONSTRAINT "decisions_state_check" CHECK ("decisions"."state" in ('open', 'settled', 'kept')),
	CONSTRAINT "decisions_closed_at_check" CHECK (("decisions"."state" = 'open') = ("decisions"."closed_at" is null)),
	CONSTRAINT "decisions_settled_version_check" CHECK ("decisions"."settled_version" >= 1),
	CONSTRAINT "decisions_settled_version_state_check" CHECK ("decisions"."settled_version" is null or "decisions"."state" = 'settled'),
	CONSTRAINT "decisions_closed_by_check" CHECK (("decisions"."state" = 'kept') = ("decisions"."closed_by" is not null)),
	CONSTRAINT "decisions_kept_check" CHECK ("decisions"."state" <> 'kept' or "decisions"."question" = 'term_translations')
);
--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "facts_checked_version" integer;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "facts_checked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "decision_lines" ADD CONSTRAINT "decision_lines_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "decision_lines" ADD CONSTRAINT "decision_lines_decision_fk" FOREIGN KEY ("project_id","decision_id") REFERENCES "public"."decisions"("project_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "decision_lines" ADD CONSTRAINT "decision_lines_line_fk" FOREIGN KEY ("project_id","line_id") REFERENCES "public"."lines"("project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "decisions" ADD CONSTRAINT "decisions_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "decisions" ADD CONSTRAINT "decisions_closed_by_users_id_fk" FOREIGN KEY ("closed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "decisions" ADD CONSTRAINT "decisions_fact_fk" FOREIGN KEY ("project_id","fact_id") REFERENCES "public"."facts"("project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "decisions" ADD CONSTRAINT "decisions_scene_fk" FOREIGN KEY ("project_id","scene_id") REFERENCES "public"."scenes"("project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "decisions" ADD CONSTRAINT "decisions_speaker_fk" FOREIGN KEY ("project_id","speaker_id") REFERENCES "public"."speakers"("project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "decisions" ADD CONSTRAINT "decisions_language_fk" FOREIGN KEY ("project_id","language") REFERENCES "public"."project_languages"("project_id","language") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "decision_lines_project_line" ON "decision_lines" USING btree ("project_id","line_id");--> statement-breakpoint
CREATE UNIQUE INDEX "decisions_standing_original" ON "decisions" USING btree ("project_id","question","subject_id") WHERE "decisions"."language" is null and "decisions"."state" <> 'settled';--> statement-breakpoint
CREATE UNIQUE INDEX "decisions_standing_language" ON "decisions" USING btree ("project_id","question","subject_id","language") WHERE "decisions"."language" is not null and "decisions"."state" <> 'settled';--> statement-breakpoint
CREATE INDEX "decisions_project_state_question" ON "decisions" USING btree ("project_id","state","question");--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_facts_checked_version_check" CHECK ("projects"."facts_checked_version" >= 0);