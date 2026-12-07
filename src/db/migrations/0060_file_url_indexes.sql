-- File ownership checks (lib/storage-access.ts) look up every record of a stored file by its exact proxy URL.
-- Hash indexes: equality only, and no size limit on the value (a btree refuses entries over ~2.7 kB).
-- Additive and idempotent. Built inside the migration transaction (drizzle's migrator), so not CONCURRENTLY:
-- run during a quiet period on a large database.
CREATE INDEX IF NOT EXISTS "case_files_file_url_hash_idx" ON "case_files" USING hash ("file_url");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "case_preview_files_file_url_hash_idx" ON "case_preview_files" USING hash ("file_url");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "case_reference_files_file_url_hash_idx" ON "case_reference_files" USING hash ("file_url");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "case_hold_files_file_url_hash_idx" ON "case_hold_files" USING hash ("file_url");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "cases_output_file_hash_idx" ON "cases" USING hash ("output_file");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "cases_preview_file_hash_idx" ON "cases" USING hash ("preview_file");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "cases_teeth_library_file_url_hash_idx" ON "cases" USING hash ("teeth_library_file_url");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "chat_messages_file_url_hash_idx" ON "chat_messages" USING hash ("file_url");
