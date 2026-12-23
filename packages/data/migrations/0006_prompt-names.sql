CREATE TABLE "prompt_names" (
	"project_id" uuid NOT NULL,
	"language" text NOT NULL,
	"position" integer NOT NULL,
	"kind" text NOT NULL,
	"source" text NOT NULL,
	"aliases" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"target" text,
	"note" text,
	"mention_note" text,
	CONSTRAINT "prompt_names_project_id_language_position_pk" PRIMARY KEY("project_id","language","position"),
	CONSTRAINT "prompt_names_kind_check" CHECK ("prompt_names"."kind" in ('character', 'term')),
	CONSTRAINT "prompt_names_position_check" CHECK ("prompt_names"."position" >= 0)
);
--> statement-breakpoint
ALTER TABLE "prompt_names" ADD CONSTRAINT "prompt_names_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prompt_names" ADD CONSTRAINT "prompt_names_language_fk" FOREIGN KEY ("project_id","language") REFERENCES "public"."project_languages"("project_id","language") ON DELETE no action ON UPDATE no action;