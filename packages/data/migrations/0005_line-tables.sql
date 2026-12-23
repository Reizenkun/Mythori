CREATE TABLE "line_source_history" (
	"project_id" uuid NOT NULL,
	"line_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"source" text NOT NULL,
	"speaker_state" text NOT NULL,
	"speaker_id" uuid,
	"speaker_display" text,
	"replaced_in_version_id" uuid NOT NULL,
	CONSTRAINT "line_source_history_line_id_revision_pk" PRIMARY KEY("line_id","revision"),
	CONSTRAINT "line_source_history_speaker_state_check" CHECK ("line_source_history"."speaker_state" in ('named', 'none', 'not_in_files')),
	CONSTRAINT "line_source_history_speaker_check" CHECK (("line_source_history"."speaker_state" = 'named') = ("line_source_history"."speaker_id" is not null)),
	CONSTRAINT "line_source_history_revision_check" CHECK ("line_source_history"."revision" >= 1)
);
--> statement-breakpoint
CREATE TABLE "lines" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"scene_id" uuid,
	"position" integer NOT NULL,
	"key" text,
	"file" text,
	"locator" text NOT NULL,
	"kind" text NOT NULL,
	"output_place_id" uuid,
	"speaker_state" text NOT NULL,
	"speaker_id" uuid,
	"speaker_display" text,
	"source" text NOT NULL,
	"source_revision" integer DEFAULT 1 NOT NULL,
	"tokens" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"voice" text,
	"label" text,
	"command_signature" text DEFAULT '' NOT NULL,
	"can_join_next" boolean NOT NULL,
	"barrier_after" text,
	"can_blank" boolean NOT NULL,
	"max_bytes" integer,
	"utterance_id" uuid,
	"utterance_part" integer,
	"utterance_origin" text,
	"not_translated_reason" text,
	"appeared_in_version_id" uuid NOT NULL,
	"source_changed_in_version_id" uuid NOT NULL,
	"removed_in_version_id" uuid,
	CONSTRAINT "lines_project_id_id_unique" UNIQUE("project_id","id"),
	CONSTRAINT "lines_utterance_part_unique" UNIQUE("project_id","utterance_id","utterance_part"),
	CONSTRAINT "lines_kind_check" CHECK ("lines"."kind" in ('dialogue', 'narration', 'choice', 'name', 'system')),
	CONSTRAINT "lines_speaker_state_check" CHECK ("lines"."speaker_state" in ('named', 'none', 'not_in_files')),
	CONSTRAINT "lines_speaker_check" CHECK (("lines"."speaker_state" = 'named') = ("lines"."speaker_id" is not null)),
	CONSTRAINT "lines_barrier_after_check" CHECK ("lines"."barrier_after" in ('voice', 'command', 'choice', 'speaker', 'event')),
	CONSTRAINT "lines_utterance_origin_check" CHECK ("lines"."utterance_origin" in ('adapter', 'derived')),
	CONSTRAINT "lines_utterance_check" CHECK (num_nonnulls("lines"."utterance_id", "lines"."utterance_part", "lines"."utterance_origin") in (0, 3)),
	CONSTRAINT "lines_position_check" CHECK ("lines"."position" >= 0),
	CONSTRAINT "lines_source_revision_check" CHECK ("lines"."source_revision" >= 1),
	CONSTRAINT "lines_max_bytes_check" CHECK ("lines"."max_bytes" >= 1),
	CONSTRAINT "lines_utterance_part_check" CHECK ("lines"."utterance_part" >= 0)
);
--> statement-breakpoint
CREATE TABLE "output_places" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"name" text NOT NULL,
	"origin" text NOT NULL,
	"rules" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"window" jsonb,
	CONSTRAINT "output_places_project_id_id_unique" UNIQUE("project_id","id"),
	CONSTRAINT "output_places_project_id_name_unique" UNIQUE("project_id","name"),
	CONSTRAINT "output_places_origin_check" CHECK ("output_places"."origin" in ('adapter', 'line_kind'))
);
--> statement-breakpoint
CREATE TABLE "scene_edges" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"from_scene_id" uuid NOT NULL,
	"to_scene_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"origin" text NOT NULL,
	"confidence" text,
	"answer" text,
	"via_line_id" uuid,
	"condition" text,
	CONSTRAINT "scene_edges_kind_check" CHECK ("scene_edges"."kind" in ('jump', 'call', 'choice', 'fallthrough')),
	CONSTRAINT "scene_edges_origin_check" CHECK ("scene_edges"."origin" in ('adapter', 'human')),
	CONSTRAINT "scene_edges_confidence_check" CHECK ("scene_edges"."confidence" in ('certain', 'inferred')),
	CONSTRAINT "scene_edges_answer_check" CHECK ("scene_edges"."answer" in ('confirmed', 'rejected', 'not_known')),
	CONSTRAINT "scene_edges_origin_word_check" CHECK (("scene_edges"."origin" = 'adapter') = ("scene_edges"."confidence" is not null) and ("scene_edges"."origin" = 'human') = ("scene_edges"."answer" is not null))
);
--> statement-breakpoint
CREATE TABLE "scenes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"key" text NOT NULL,
	"file" text,
	"title" text,
	"given_title" text,
	"position" integer NOT NULL,
	"no_path_reason" text,
	CONSTRAINT "scenes_project_id_id_unique" UNIQUE("project_id","id"),
	CONSTRAINT "scenes_project_id_key_unique" UNIQUE("project_id","key"),
	CONSTRAINT "scenes_position_check" CHECK ("scenes"."position" >= 0)
);
--> statement-breakpoint
CREATE TABLE "speakers" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"designation" text NOT NULL,
	CONSTRAINT "speakers_project_id_id_unique" UNIQUE("project_id","id"),
	CONSTRAINT "speakers_project_id_designation_unique" UNIQUE("project_id","designation")
);
--> statement-breakpoint
CREATE TABLE "line_translation_versions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"line_id" uuid NOT NULL,
	"language" text NOT NULL,
	"seq" integer NOT NULL,
	"text" text,
	"changed_by" text NOT NULL,
	"author_id" uuid,
	"model_id" text,
	"job_id" bigint,
	"reason" text,
	"source_revision" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "line_translation_versions_line_id_language_seq_unique" UNIQUE("line_id","language","seq"),
	CONSTRAINT "line_translation_versions_changed_by_check" CHECK ("line_translation_versions"."changed_by" in ('model', 'human', 'on_human_word')),
	CONSTRAINT "line_translation_versions_author_check" CHECK (("line_translation_versions"."changed_by" = 'model') = ("line_translation_versions"."author_id" is null)),
	CONSTRAINT "line_translation_versions_seq_check" CHECK ("line_translation_versions"."seq" >= 1),
	CONSTRAINT "line_translation_versions_source_revision_check" CHECK ("line_translation_versions"."source_revision" >= 1)
);
--> statement-breakpoint
CREATE TABLE "line_translations" (
	"project_id" uuid NOT NULL,
	"line_id" uuid NOT NULL,
	"language" text NOT NULL,
	"text" text,
	"current_seq" integer NOT NULL,
	"last_changed_by" text NOT NULL,
	"source_revision" integer,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "line_translations_line_id_language_pk" PRIMARY KEY("line_id","language"),
	CONSTRAINT "line_translations_last_changed_by_check" CHECK ("line_translations"."last_changed_by" in ('model', 'human', 'on_human_word')),
	CONSTRAINT "line_translations_current_seq_check" CHECK ("line_translations"."current_seq" >= 1),
	CONSTRAINT "line_translations_source_revision_check" CHECK ("line_translations"."source_revision" >= 1)
);
--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "entry_scene_id" uuid;--> statement-breakpoint
ALTER TABLE "line_source_history" ADD CONSTRAINT "line_source_history_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "line_source_history" ADD CONSTRAINT "line_source_history_line_fk" FOREIGN KEY ("project_id","line_id") REFERENCES "public"."lines"("project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "line_source_history" ADD CONSTRAINT "line_source_history_speaker_fk" FOREIGN KEY ("project_id","speaker_id") REFERENCES "public"."speakers"("project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "line_source_history" ADD CONSTRAINT "line_source_history_replaced_in_version_fk" FOREIGN KEY ("project_id","replaced_in_version_id") REFERENCES "public"."source_versions"("project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lines" ADD CONSTRAINT "lines_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lines" ADD CONSTRAINT "lines_scene_fk" FOREIGN KEY ("project_id","scene_id") REFERENCES "public"."scenes"("project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lines" ADD CONSTRAINT "lines_output_place_fk" FOREIGN KEY ("project_id","output_place_id") REFERENCES "public"."output_places"("project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lines" ADD CONSTRAINT "lines_speaker_fk" FOREIGN KEY ("project_id","speaker_id") REFERENCES "public"."speakers"("project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lines" ADD CONSTRAINT "lines_appeared_in_version_fk" FOREIGN KEY ("project_id","appeared_in_version_id") REFERENCES "public"."source_versions"("project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lines" ADD CONSTRAINT "lines_source_changed_in_version_fk" FOREIGN KEY ("project_id","source_changed_in_version_id") REFERENCES "public"."source_versions"("project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lines" ADD CONSTRAINT "lines_removed_in_version_fk" FOREIGN KEY ("project_id","removed_in_version_id") REFERENCES "public"."source_versions"("project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "output_places" ADD CONSTRAINT "output_places_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scene_edges" ADD CONSTRAINT "scene_edges_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scene_edges" ADD CONSTRAINT "scene_edges_from_scene_fk" FOREIGN KEY ("project_id","from_scene_id") REFERENCES "public"."scenes"("project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scene_edges" ADD CONSTRAINT "scene_edges_to_scene_fk" FOREIGN KEY ("project_id","to_scene_id") REFERENCES "public"."scenes"("project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scene_edges" ADD CONSTRAINT "scene_edges_via_line_fk" FOREIGN KEY ("project_id","via_line_id") REFERENCES "public"."lines"("project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scenes" ADD CONSTRAINT "scenes_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "speakers" ADD CONSTRAINT "speakers_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "line_translation_versions" ADD CONSTRAINT "line_translation_versions_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "line_translation_versions" ADD CONSTRAINT "line_translation_versions_author_id_users_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "line_translation_versions" ADD CONSTRAINT "line_translation_versions_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "line_translation_versions" ADD CONSTRAINT "line_translation_versions_line_fk" FOREIGN KEY ("project_id","line_id") REFERENCES "public"."lines"("project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "line_translation_versions" ADD CONSTRAINT "line_translation_versions_language_fk" FOREIGN KEY ("project_id","language") REFERENCES "public"."project_languages"("project_id","language") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "line_translations" ADD CONSTRAINT "line_translations_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "line_translations" ADD CONSTRAINT "line_translations_line_fk" FOREIGN KEY ("project_id","line_id") REFERENCES "public"."lines"("project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "line_translations" ADD CONSTRAINT "line_translations_language_fk" FOREIGN KEY ("project_id","language") REFERENCES "public"."project_languages"("project_id","language") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "lines_project_key" ON "lines" USING btree ("project_id","key") WHERE "lines"."key" is not null;--> statement-breakpoint
CREATE INDEX "lines_project_scene_position" ON "lines" USING btree ("project_id","scene_id","position","id");--> statement-breakpoint
CREATE INDEX "lines_project_speaker" ON "lines" USING btree ("project_id","speaker_id");--> statement-breakpoint
CREATE UNIQUE INDEX "scene_edges_human_pair" ON "scene_edges" USING btree ("project_id","from_scene_id","to_scene_id") WHERE "scene_edges"."origin" = 'human';--> statement-breakpoint
CREATE INDEX "scene_edges_project_from" ON "scene_edges" USING btree ("project_id","from_scene_id");--> statement-breakpoint
CREATE INDEX "scenes_project_position" ON "scenes" USING btree ("project_id","position","id");--> statement-breakpoint
CREATE INDEX "line_translations_project_language" ON "line_translations" USING btree ("project_id","language");--> statement-breakpoint
CREATE INDEX "line_translations_not_by_model" ON "line_translations" USING btree ("project_id","language") WHERE "line_translations"."last_changed_by" <> 'model';--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_entry_scene_fk" FOREIGN KEY ("id","entry_scene_id") REFERENCES "public"."scenes"("project_id","id") ON DELETE no action ON UPDATE no action;