-- The three case workflows (final-plan.md). Only adds columns and enum values.

-- Milling centres: one monthly number of milling cases (NULL = no limit)
ALTER TABLE "milling_centers" ADD COLUMN IF NOT EXISTS "monthly_capacity" integer;--> statement-breakpoint

-- A centre accepts or refuses each job; Admin/QC are alerted once when it hasn't answered in 24 hours
ALTER TABLE "milling_case_assignments" ADD COLUMN IF NOT EXISTS "design_accepted_at" timestamp;--> statement-breakpoint
ALTER TABLE "milling_case_assignments" ADD COLUMN IF NOT EXISTS "production_accepted_at" timestamp;--> statement-breakpoint
ALTER TABLE "milling_case_assignments" ADD COLUMN IF NOT EXISTS "design_alerted_at" timestamp;--> statement-breakpoint
ALTER TABLE "milling_case_assignments" ADD COLUMN IF NOT EXISTS "production_alerted_at" timestamp;--> statement-breakpoint
-- What the centre charges Iconic for each part, as priced when it was assigned
ALTER TABLE "milling_case_assignments" ADD COLUMN IF NOT EXISTS "design_cost" numeric(10, 2);--> statement-breakpoint
ALTER TABLE "milling_case_assignments" ADD COLUMN IF NOT EXISTS "production_cost" numeric(10, 2);--> statement-breakpoint
-- What Iconic chose to share with the centre
ALTER TABLE "milling_case_assignments" ADD COLUMN IF NOT EXISTS "shared_notes" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "milling_case_assignments" ADD COLUMN IF NOT EXISTS "shared_reference_file_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL;--> statement-breakpoint
-- Jobs a centre already has count as accepted, so nothing in progress gets stuck
UPDATE "milling_case_assignments" SET "design_accepted_at" = COALESCE("design_assigned_at", "created_at")
  WHERE "design_center_id" IS NOT NULL AND "design_accepted_at" IS NULL;--> statement-breakpoint
UPDATE "milling_case_assignments" SET "production_accepted_at" = COALESCE("production_assigned_at", "created_at")
  WHERE "milling_status" IS NOT NULL AND "production_accepted_at" IS NULL;--> statement-breakpoint
ALTER TYPE "assignment_action" ADD VALUE IF NOT EXISTS 'accepted';--> statement-breakpoint
ALTER TYPE "assignment_action" ADD VALUE IF NOT EXISTS 'refused';--> statement-breakpoint
ALTER TYPE "assignment_action" ADD VALUE IF NOT EXISTS 'released';--> statement-breakpoint

-- Cases: share of the price to bill (NULL = the normal rule), remakes, the lab's wished date, one-off address
ALTER TABLE "cases" ADD COLUMN IF NOT EXISTS "charge_percent" smallint;--> statement-breakpoint
ALTER TABLE "cases" DROP CONSTRAINT IF EXISTS "cases_charge_percent_check";--> statement-breakpoint
ALTER TABLE "cases" ADD CONSTRAINT "cases_charge_percent_check" CHECK ("charge_percent" BETWEEN 0 AND 100);--> statement-breakpoint
ALTER TABLE "cases" ADD COLUMN IF NOT EXISTS "remake_of_id" uuid REFERENCES "cases"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "cases" ADD COLUMN IF NOT EXISTS "remake_reason" text;--> statement-breakpoint
ALTER TABLE "cases" ADD COLUMN IF NOT EXISTS "needed_by" date;--> statement-breakpoint
ALTER TABLE "cases" ADD COLUMN IF NOT EXISTS "ship_to" jsonb;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "cases_remake_of_id_idx" ON "cases" ("remake_of_id") WHERE "remake_of_id" IS NOT NULL;--> statement-breakpoint

-- Labs: the street part of the address
ALTER TABLE "profiles" ADD COLUMN IF NOT EXISTS "address" varchar(255);
