CREATE TABLE "address_translations" (
	"project_id" uuid NOT NULL,
	"address_id" uuid NOT NULL,
	"language" text NOT NULL,
	"form" text NOT NULL,
	"quote" text,
	"human_fields" jsonb DEFAULT '[]'::jsonb NOT NULL,
	CONSTRAINT "address_translations_address_id_language_pk" PRIMARY KEY("address_id","language"),
	CONSTRAINT "address_translations_human_fields_check" CHECK (jsonb_typeof("address_translations"."human_fields") = 'array')
);
--> statement-breakpoint
CREATE TABLE "addresses" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"kind" text DEFAULT 'address' NOT NULL,
	"speaker_id" uuid,
	"line_kind" text,
	CONSTRAINT "addresses_project_id_id_unique" UNIQUE("project_id","id"),
	CONSTRAINT "addresses_kind_check" CHECK ("addresses"."kind" in ('address')),
	CONSTRAINT "addresses_line_kind_check" CHECK ("addresses"."line_kind" in ('dialogue', 'narration', 'choice', 'name', 'system')),
	CONSTRAINT "addresses_voice_check" CHECK (num_nonnulls("addresses"."speaker_id", "addresses"."line_kind") = 1)
);
--> statement-breakpoint
CREATE TABLE "character_translations" (
	"project_id" uuid NOT NULL,
	"character_id" uuid NOT NULL,
	"language" text NOT NULL,
	"name" text,
	"manner" text,
	"note" text,
	"human_fields" jsonb DEFAULT '[]'::jsonb NOT NULL,
	CONSTRAINT "character_translations_character_id_language_pk" PRIMARY KEY("character_id","language"),
	CONSTRAINT "character_translations_human_fields_check" CHECK (jsonb_typeof("character_translations"."human_fields") = 'array')
);
--> statement-breakpoint
CREATE TABLE "characters" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"kind" text DEFAULT 'character' NOT NULL,
	"source_name" text NOT NULL,
	"aliases" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"gender" text,
	"description" text,
	"human_fields" jsonb DEFAULT '[]'::jsonb NOT NULL,
	CONSTRAINT "characters_project_id_id_unique" UNIQUE("project_id","id"),
	CONSTRAINT "characters_project_id_source_name_unique" UNIQUE("project_id","source_name"),
	CONSTRAINT "characters_kind_check" CHECK ("characters"."kind" in ('character')),
	CONSTRAINT "characters_aliases_check" CHECK (jsonb_typeof("characters"."aliases") = 'array'),
	CONSTRAINT "characters_gender_check" CHECK ("characters"."gender" in ('male', 'female', 'other', 'not_shown')),
	CONSTRAINT "characters_human_fields_check" CHECK (jsonb_typeof("characters"."human_fields") = 'array')
);
--> statement-breakpoint
CREATE TABLE "facts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"kind" text NOT NULL,
	CONSTRAINT "facts_project_id_id_unique" UNIQUE("project_id","id"),
	CONSTRAINT "facts_project_id_id_kind_unique" UNIQUE("project_id","id","kind"),
	CONSTRAINT "facts_kind_check" CHECK ("facts"."kind" in ('character', 'term', 'address'))
);
--> statement-breakpoint
CREATE TABLE "term_translations" (
	"project_id" uuid NOT NULL,
	"term_id" uuid NOT NULL,
	"language" text NOT NULL,
	"target" text,
	"forbidden" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"note" text,
	"human_fields" jsonb DEFAULT '[]'::jsonb NOT NULL,
	CONSTRAINT "term_translations_term_id_language_pk" PRIMARY KEY("term_id","language"),
	CONSTRAINT "term_translations_forbidden_check" CHECK (jsonb_typeof("term_translations"."forbidden") = 'array'),
	CONSTRAINT "term_translations_human_fields_check" CHECK (jsonb_typeof("term_translations"."human_fields") = 'array')
);
--> statement-breakpoint
CREATE TABLE "terms" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"kind" text DEFAULT 'term' NOT NULL,
	"source" text NOT NULL,
	"term_kind" text,
	CONSTRAINT "terms_project_id_id_unique" UNIQUE("project_id","id"),
	CONSTRAINT "terms_kind_check" CHECK ("terms"."kind" in ('term')),
	CONSTRAINT "terms_term_kind_check" CHECK ("terms"."term_kind" in ('person', 'place', 'item', 'ability', 'organization', 'other'))
);
--> statement-breakpoint
ALTER TABLE "address_translations" ADD CONSTRAINT "address_translations_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "address_translations" ADD CONSTRAINT "address_translations_address_fk" FOREIGN KEY ("project_id","address_id") REFERENCES "public"."addresses"("project_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "address_translations" ADD CONSTRAINT "address_translations_language_fk" FOREIGN KEY ("project_id","language") REFERENCES "public"."project_languages"("project_id","language") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "addresses" ADD CONSTRAINT "addresses_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "addresses" ADD CONSTRAINT "addresses_fact_fk" FOREIGN KEY ("project_id","id","kind") REFERENCES "public"."facts"("project_id","id","kind") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "addresses" ADD CONSTRAINT "addresses_speaker_fk" FOREIGN KEY ("project_id","speaker_id") REFERENCES "public"."characters"("project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "character_translations" ADD CONSTRAINT "character_translations_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "character_translations" ADD CONSTRAINT "character_translations_character_fk" FOREIGN KEY ("project_id","character_id") REFERENCES "public"."characters"("project_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "character_translations" ADD CONSTRAINT "character_translations_language_fk" FOREIGN KEY ("project_id","language") REFERENCES "public"."project_languages"("project_id","language") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "characters" ADD CONSTRAINT "characters_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "characters" ADD CONSTRAINT "characters_fact_fk" FOREIGN KEY ("project_id","id","kind") REFERENCES "public"."facts"("project_id","id","kind") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "facts" ADD CONSTRAINT "facts_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "term_translations" ADD CONSTRAINT "term_translations_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "term_translations" ADD CONSTRAINT "term_translations_term_fk" FOREIGN KEY ("project_id","term_id") REFERENCES "public"."terms"("project_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "term_translations" ADD CONSTRAINT "term_translations_language_fk" FOREIGN KEY ("project_id","language") REFERENCES "public"."project_languages"("project_id","language") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "terms" ADD CONSTRAINT "terms_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "terms" ADD CONSTRAINT "terms_fact_fk" FOREIGN KEY ("project_id","id","kind") REFERENCES "public"."facts"("project_id","id","kind") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "addresses_project_speaker" ON "addresses" USING btree ("project_id","speaker_id") WHERE "addresses"."speaker_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "addresses_project_line_kind" ON "addresses" USING btree ("project_id","line_kind") WHERE "addresses"."line_kind" is not null;