CREATE TABLE "scene_narrators" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"kind" text DEFAULT 'narrator' NOT NULL,
	"scene_id" uuid NOT NULL,
	"person" text,
	"character_id" uuid,
	"human_fields" jsonb DEFAULT '[]'::jsonb NOT NULL,
	CONSTRAINT "scene_narrators_project_id_id_unique" UNIQUE("project_id","id"),
	CONSTRAINT "scene_narrators_project_id_scene_id_unique" UNIQUE("project_id","scene_id"),
	CONSTRAINT "scene_narrators_kind_check" CHECK ("scene_narrators"."kind" in ('narrator')),
	CONSTRAINT "scene_narrators_person_check" CHECK ("scene_narrators"."person" in ('first', 'second', 'third')),
	CONSTRAINT "scene_narrators_character_check" CHECK ("scene_narrators"."character_id" is null or "scene_narrators"."person" is not distinct from 'first'),
	CONSTRAINT "scene_narrators_human_fields_check" CHECK (jsonb_typeof("scene_narrators"."human_fields") = 'array')
);
--> statement-breakpoint
CREATE TABLE "term_bearers" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"term_id" uuid NOT NULL,
	"character_id" uuid NOT NULL,
	"first_scene_id" uuid,
	"last_scene_id" uuid,
	CONSTRAINT "term_bearers_stretch_check" CHECK (num_nonnulls("term_bearers"."first_scene_id", "term_bearers"."last_scene_id") in (0, 2))
);
--> statement-breakpoint
ALTER TABLE "facts" DROP CONSTRAINT "facts_kind_check";--> statement-breakpoint
ALTER TABLE "characters" ADD COLUMN "is_role" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "term_translations" ADD COLUMN "forms" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "scene_narrators" ADD CONSTRAINT "scene_narrators_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scene_narrators" ADD CONSTRAINT "scene_narrators_fact_fk" FOREIGN KEY ("project_id","id","kind") REFERENCES "public"."facts"("project_id","id","kind") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scene_narrators" ADD CONSTRAINT "scene_narrators_scene_fk" FOREIGN KEY ("project_id","scene_id") REFERENCES "public"."scenes"("project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scene_narrators" ADD CONSTRAINT "scene_narrators_character_fk" FOREIGN KEY ("project_id","character_id") REFERENCES "public"."characters"("project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "term_bearers" ADD CONSTRAINT "term_bearers_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "term_bearers" ADD CONSTRAINT "term_bearers_term_fk" FOREIGN KEY ("project_id","term_id") REFERENCES "public"."terms"("project_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "term_bearers" ADD CONSTRAINT "term_bearers_character_fk" FOREIGN KEY ("project_id","character_id") REFERENCES "public"."characters"("project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "term_bearers" ADD CONSTRAINT "term_bearers_first_scene_fk" FOREIGN KEY ("project_id","first_scene_id") REFERENCES "public"."scenes"("project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "term_bearers" ADD CONSTRAINT "term_bearers_last_scene_fk" FOREIGN KEY ("project_id","last_scene_id") REFERENCES "public"."scenes"("project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "term_bearers_whole_game" ON "term_bearers" USING btree ("term_id","character_id") WHERE "term_bearers"."first_scene_id" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "term_bearers_stretch" ON "term_bearers" USING btree ("term_id","character_id","first_scene_id","last_scene_id") WHERE "term_bearers"."first_scene_id" is not null;--> statement-breakpoint
CREATE INDEX "term_bearers_project_term" ON "term_bearers" USING btree ("project_id","term_id");--> statement-breakpoint
ALTER TABLE "characters" ADD CONSTRAINT "characters_role_check" CHECK (not "characters"."is_role" or "characters"."gender" is null);--> statement-breakpoint
ALTER TABLE "facts" ADD CONSTRAINT "facts_kind_check" CHECK ("facts"."kind" in ('character', 'term', 'address', 'narrator'));--> statement-breakpoint
ALTER TABLE "term_translations" ADD CONSTRAINT "term_translations_forms_check" CHECK (jsonb_typeof("term_translations"."forms") = 'object');