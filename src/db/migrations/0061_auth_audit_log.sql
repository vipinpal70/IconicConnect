-- Security audit trail for sign-in, sign-out, password resets, account creation/deletion and admin changes
-- (lib/auth/audit.ts). Ported from the live branch (identity + auth_audit_hardening), adapted to phase 2:
-- accounts are profiles(id); email is plain text, stored lower-cased by the app.
--  * actor_id : the admin who performed an action ON another account (user_id = the affected account)
--  * details  : small structured context (e.g. role from/to, failure reason). Never secrets.
--  * append-only: UPDATE/DELETE are rejected by a trigger, except the FK's ON DELETE SET NULL and the
--    retention function, which opts in with a transaction-local setting.
CREATE TABLE IF NOT EXISTS "auth_audit_log" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "user_id" uuid REFERENCES "profiles"("id") ON DELETE SET NULL,
  "actor_id" uuid REFERENCES "profiles"("id") ON DELETE SET NULL,
  "email" text,
  "event" text NOT NULL,
  "ip" inet,
  "user_agent" text,
  "details" jsonb,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "auth_audit_event_ck" CHECK ("event" ~ '^[a-z][a-z0-9_]{2,63}$'),
  CONSTRAINT "auth_audit_email_ck" CHECK ("email" IS NULL OR length("email") <= 254),
  CONSTRAINT "auth_audit_ua_ck" CHECK ("user_agent" IS NULL OR length("user_agent") <= 512),
  CONSTRAINT "auth_audit_details_ck" CHECK ("details" IS NULL OR pg_column_size("details") <= 4096)
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_audit_user_time" ON "auth_audit_log" ("user_id", "created_at" DESC);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_audit_email_time" ON "auth_audit_log" ("email", "created_at" DESC) WHERE "email" IS NOT NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_audit_event_time" ON "auth_audit_log" ("event", "created_at" DESC);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_audit_actor_time" ON "auth_audit_log" ("actor_id", "created_at" DESC) WHERE "actor_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_audit_time_brin" ON "auth_audit_log" USING brin ("created_at");--> statement-breakpoint
CREATE OR REPLACE FUNCTION auth_audit_log_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('app.audit_purge', true) = 'on' THEN
    RETURN OLD;                                   -- retention job only
  END IF;
  IF TG_OP = 'UPDATE'
     AND (NEW.id, NEW.email, NEW.event, NEW.ip, NEW.user_agent, NEW.created_at, NEW.details)
         IS NOT DISTINCT FROM (OLD.id, OLD.email, OLD.event, OLD.ip, OLD.user_agent, OLD.created_at, OLD.details)
     AND (NEW.user_id  IS NOT DISTINCT FROM OLD.user_id  OR NEW.user_id  IS NULL)
     AND (NEW.actor_id IS NOT DISTINCT FROM OLD.actor_id OR NEW.actor_id IS NULL) THEN
    RETURN NEW;                                   -- FK ON DELETE SET NULL (account removed); nothing else may change
  END IF;
  RAISE EXCEPTION 'auth_audit_log is append-only (% rejected)', TG_OP USING ERRCODE = '42501';
END $$;--> statement-breakpoint
DROP TRIGGER IF EXISTS "trg_auth_audit_guard" ON "auth_audit_log";--> statement-breakpoint
CREATE TRIGGER "trg_auth_audit_guard" BEFORE UPDATE OR DELETE ON "auth_audit_log"
  FOR EACH ROW EXECUTE FUNCTION auth_audit_log_guard();--> statement-breakpoint
-- Retention (default 400 days ≈ 13 months). Run daily from a scheduler; returns the number of rows removed.
CREATE OR REPLACE FUNCTION purge_auth_audit_log(retain interval DEFAULT interval '400 days') RETURNS bigint
LANGUAGE plpgsql AS $$
DECLARE n bigint;
BEGIN
  PERFORM set_config('app.audit_purge', 'on', true);   -- transaction-local
  DELETE FROM auth_audit_log WHERE created_at < now() - retain;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;--> statement-breakpoint
ALTER TABLE "auth_audit_log" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
-- Supabase's API roles must never read this table. They only exist on Supabase: skip on self-hosted Postgres.
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON TABLE auth_audit_log FROM %I', r);
      EXECUTE format('REVOKE ALL ON FUNCTION purge_auth_audit_log(interval) FROM %I', r);
    END IF;
  END LOOP;
END $$;
