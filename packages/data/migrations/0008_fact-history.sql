CREATE TABLE "fact_change_lines" (
	"project_id" uuid NOT NULL,
	"change_id" uuid NOT NULL,
	"line_id" uuid NOT NULL,
	"language" text NOT NULL,
	CONSTRAINT "fact_change_lines_change_id_line_id_language_pk" PRIMARY KEY("change_id","line_id","language")
);
--> statement-breakpoint
CREATE TABLE "fact_changes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"fact_id" uuid NOT NULL,
	"language" text,
	"before" jsonb,
	"after" jsonb NOT NULL,
	"reason" text NOT NULL,
	"changed_by" text NOT NULL,
	"author_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fact_changes_project_id_id_unique" UNIQUE("project_id","id"),
	CONSTRAINT "fact_changes_version_check" CHECK ("fact_changes"."version" >= 1),
	CONSTRAINT "fact_changes_before_check" CHECK (jsonb_typeof("fact_changes"."before") = 'object'),
	CONSTRAINT "fact_changes_after_check" CHECK (jsonb_typeof("fact_changes"."after") = 'object'),
	CONSTRAINT "fact_changes_changed_by_check" CHECK ("fact_changes"."changed_by" in ('model', 'human', 'on_human_word')),
	CONSTRAINT "fact_changes_author_check" CHECK (("fact_changes"."changed_by" = 'model') = ("fact_changes"."author_id" is null))
);
--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "facts_version" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "line_translation_versions" ADD COLUMN "facts_version" integer;--> statement-breakpoint
ALTER TABLE "line_translations" ADD COLUMN "facts_version" integer;--> statement-breakpoint
ALTER TABLE "fact_change_lines" ADD CONSTRAINT "fact_change_lines_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fact_change_lines" ADD CONSTRAINT "fact_change_lines_change_fk" FOREIGN KEY ("project_id","change_id") REFERENCES "public"."fact_changes"("project_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fact_change_lines" ADD CONSTRAINT "fact_change_lines_line_fk" FOREIGN KEY ("project_id","line_id") REFERENCES "public"."lines"("project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fact_change_lines" ADD CONSTRAINT "fact_change_lines_language_fk" FOREIGN KEY ("project_id","language") REFERENCES "public"."project_languages"("project_id","language") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fact_changes" ADD CONSTRAINT "fact_changes_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fact_changes" ADD CONSTRAINT "fact_changes_author_id_users_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fact_changes" ADD CONSTRAINT "fact_changes_fact_fk" FOREIGN KEY ("project_id","fact_id") REFERENCES "public"."facts"("project_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fact_changes" ADD CONSTRAINT "fact_changes_language_fk" FOREIGN KEY ("project_id","language") REFERENCES "public"."project_languages"("project_id","language") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "fact_change_lines_project_language_line" ON "fact_change_lines" USING btree ("project_id","language","line_id");--> statement-breakpoint
CREATE INDEX "fact_changes_project_version" ON "fact_changes" USING btree ("project_id","version");--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_facts_version_check" CHECK ("projects"."facts_version" >= 0);--> statement-breakpoint
ALTER TABLE "line_translation_versions" ADD CONSTRAINT "line_translation_versions_facts_version_check" CHECK ("line_translation_versions"."facts_version" >= 0);--> statement-breakpoint
ALTER TABLE "line_translations" ADD CONSTRAINT "line_translations_facts_version_check" CHECK ("line_translations"."facts_version" >= 0);