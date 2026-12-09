-- Saved 3D annotations: one live document per case plus a history of every confirmed save.
-- From live db/migrations/20261027000100_annotation_documents.sql, with the version index made UNIQUE
-- (two saves can never write the same revision) and no extra case_id index (the UNIQUE constraint is one).
-- Rollback: DROP TABLE IF EXISTS "annotation_versions"; DROP TABLE IF EXISTS "annotation_documents";
CREATE TABLE IF NOT EXISTS "annotation_documents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"case_id" uuid NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"schema_version" integer DEFAULT 1 NOT NULL,
	"document_data" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "annotation_documents_case_id_unique" UNIQUE("case_id"),
	CONSTRAINT "annotation_documents_case_id_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."cases"("id") ON DELETE cascade,
	CONSTRAINT "annotation_documents_created_by_profiles_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE set null,
	CONSTRAINT "annotation_documents_updated_by_profiles_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."profiles"("id") ON DELETE set null
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "annotation_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"document_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"document_data" jsonb NOT NULL,
	"saved_by" uuid,
	"saved_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "annotation_versions_document_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."annotation_documents"("id") ON DELETE cascade,
	CONSTRAINT "annotation_versions_case_id_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."cases"("id") ON DELETE cascade,
	CONSTRAINT "annotation_versions_saved_by_profiles_id_fk" FOREIGN KEY ("saved_by") REFERENCES "public"."profiles"("id") ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "annotation_versions_document_revision_idx" ON "annotation_versions" ("document_id", "revision" DESC);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "annotation_versions_case_id_idx" ON "annotation_versions" ("case_id");
