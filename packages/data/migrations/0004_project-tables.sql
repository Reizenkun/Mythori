CREATE TABLE "project_import_parts" (
	"project_id" uuid NOT NULL,
	"part" text NOT NULL,
	"format" integer NOT NULL,
	"digest" text NOT NULL,
	"base_digest" text,
	"counts" jsonb NOT NULL,
	"imported_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_import_parts_project_id_part_pk" PRIMARY KEY("project_id","part"),
	CONSTRAINT "project_import_parts_part_check" CHECK ("project_import_parts"."part" in ('lines', 'facts')),
	CONSTRAINT "project_import_parts_format_check" CHECK ("project_import_parts"."format" >= 1),
	CONSTRAINT "project_import_parts_base_digest_check" CHECK (("project_import_parts"."part" = 'facts') = ("project_import_parts"."base_digest" is not null))
);
--> statement-breakpoint
CREATE TABLE "project_languages" (
	"project_id" uuid NOT NULL,
	"language" text NOT NULL,
	"added_by" uuid NOT NULL,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	CONSTRAINT "project_languages_project_id_language_pk" PRIMARY KEY("project_id","language")
);
--> statement-breakpoint
CREATE TABLE "project_members" (
	"project_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_members_project_id_user_id_pk" PRIMARY KEY("project_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "projects" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"source_language" text NOT NULL,
	"notes_language" text NOT NULL,
	"current_source_version_id" uuid,
	"import_mark" text,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "projects_workspace_id_id_unique" UNIQUE("workspace_id","id"),
	CONSTRAINT "projects_workspace_id_import_mark_unique" UNIQUE("workspace_id","import_mark"),
	CONSTRAINT "projects_kind_check" CHECK ("projects"."kind" in ('game_extraction', 'developer_files'))
);
--> statement-breakpoint
CREATE TABLE "source_version_files" (
	"project_id" uuid NOT NULL,
	"version_id" uuid NOT NULL,
	"path" text NOT NULL,
	"size" bigint NOT NULL,
	"hash" text NOT NULL,
	CONSTRAINT "source_version_files_version_id_path_pk" PRIMARY KEY("version_id","path"),
	CONSTRAINT "source_version_files_path_check" CHECK ("source_version_files"."path" <> ''),
	CONSTRAINT "source_version_files_size_check" CHECK ("source_version_files"."size" >= 0)
);
--> statement-breakpoint
CREATE TABLE "source_versions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"name" text,
	"written_by" uuid NOT NULL,
	"written_at" timestamp with time zone DEFAULT now() NOT NULL,
	"snapshot_taken_at" timestamp with time zone,
	CONSTRAINT "source_versions_project_id_id_unique" UNIQUE("project_id","id"),
	CONSTRAINT "source_versions_project_id_number_unique" UNIQUE("project_id","number"),
	CONSTRAINT "source_versions_number_check" CHECK ("source_versions"."number" >= 1)
);
--> statement-breakpoint
ALTER TABLE "project_import_parts" ADD CONSTRAINT "project_import_parts_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_languages" ADD CONSTRAINT "project_languages_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_languages" ADD CONSTRAINT "project_languages_added_by_users_id_fk" FOREIGN KEY ("added_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_members" ADD CONSTRAINT "project_members_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_members" ADD CONSTRAINT "project_members_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_current_source_version_fk" FOREIGN KEY ("id","current_source_version_id") REFERENCES "public"."source_versions"("project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "source_version_files" ADD CONSTRAINT "source_version_files_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "source_version_files" ADD CONSTRAINT "source_version_files_version_fk" FOREIGN KEY ("project_id","version_id") REFERENCES "public"."source_versions"("project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "source_versions" ADD CONSTRAINT "source_versions_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "source_versions" ADD CONSTRAINT "source_versions_written_by_users_id_fk" FOREIGN KEY ("written_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_project_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."projects"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_project_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."projects"("workspace_id","id") ON DELETE no action ON UPDATE no action;