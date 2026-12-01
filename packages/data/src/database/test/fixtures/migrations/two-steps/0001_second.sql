ALTER TABLE "notes" ADD COLUMN "more" text;
--> statement-breakpoint
INSERT INTO "notes" VALUES (2, 'x2', 'y2');
