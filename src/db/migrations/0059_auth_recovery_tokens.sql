CREATE TABLE "auth_recovery_tokens" (
  "token_hash" varchar(64) PRIMARY KEY NOT NULL,
  "user_id" uuid NOT NULL,
  "expires_at" timestamp NOT NULL,
  "consumed_at" timestamp,
  "created_at" timestamp DEFAULT now() NOT NULL
);
CREATE INDEX "auth_recovery_tokens_user_id_idx"
  ON "auth_recovery_tokens" ("user_id");
ALTER TABLE "auth_recovery_tokens" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
-- Supabase only (its API roles / auth.uid()); self-hosted Postgres has neither, so this is skipped there.
DO $do$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE "auth_recovery_tokens" FROM anon, authenticated;
  END IF;
END $do$;
