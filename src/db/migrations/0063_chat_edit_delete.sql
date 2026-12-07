-- Case chat (live branch feature): the sender can edit or delete a message for 2 minutes after sending it.
-- A deleted message keeps its row (the thread shows "This message was deleted") but not its text or file.
-- changed_at moves on every insert, edit and delete (trigger), so the chat loads only what changed.
ALTER TABLE "chat_messages" ADD COLUMN IF NOT EXISTS "edited_at" timestamptz;--> statement-breakpoint
ALTER TABLE "chat_messages" ADD COLUMN IF NOT EXISTS "deleted_at" timestamptz;--> statement-breakpoint
ALTER TABLE "chat_messages" DROP CONSTRAINT IF EXISTS "chat_messages_deleted_has_no_text";--> statement-breakpoint
ALTER TABLE "chat_messages" ADD CONSTRAINT "chat_messages_deleted_has_no_text"
  CHECK ("deleted_at" IS NULL OR ("message_text" = '' AND "file_url" IS NULL));--> statement-breakpoint
ALTER TABLE "chat_messages" ADD COLUMN IF NOT EXISTS "changed_at" timestamptz;--> statement-breakpoint
UPDATE "chat_messages" SET "changed_at" = "created_at" WHERE "changed_at" IS NULL;--> statement-breakpoint
ALTER TABLE "chat_messages" ALTER COLUMN "changed_at" SET DEFAULT clock_timestamp();--> statement-breakpoint
ALTER TABLE "chat_messages" ALTER COLUMN "changed_at" SET NOT NULL;--> statement-breakpoint
CREATE OR REPLACE FUNCTION chat_messages_touch() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.changed_at := clock_timestamp();
  RETURN NEW;
END $$;--> statement-breakpoint
DROP TRIGGER IF EXISTS "trg_chat_messages_changed" ON "chat_messages";--> statement-breakpoint
CREATE TRIGGER "trg_chat_messages_changed" BEFORE UPDATE ON "chat_messages"
  FOR EACH ROW EXECUTE FUNCTION chat_messages_touch();--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "chat_messages_case_changed_at_idx" ON "chat_messages" ("case_id", "changed_at");
