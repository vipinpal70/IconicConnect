-- Case chats close some time after a case is finished (src/lib/chat-rules.ts). Two of those moments had no
-- date yet: a rejection, and the delivery of a milled case (delivered_time is the lab's approval).
-- Written by the app, so in UTC like delivered_time. Empty on a finished case = date unknown: its chat is closed.
ALTER TABLE "cases" ADD COLUMN IF NOT EXISTS "rejected_at" timestamp;--> statement-breakpoint
ALTER TABLE "cases" ADD COLUMN IF NOT EXISTS "delivered_at" timestamp;--> statement-breakpoint

-- Dates of cases that are already finished, from their history. The history is in the database's time zone.
-- status is compared as text: on a new database, all migrations share a transaction, and Postgres can't use an
-- enum value added in that same transaction.
-- updated_at stays as it is: the dashboards count rejected and delivered cases by it.
UPDATE "cases" c
   SET "rejected_at" = COALESCE(
         (SELECT max(a."action_at") FROM "activity_logs" a
           WHERE a."case_id" = c."id"
             AND a."details"->'changes'->>'status' = 'client_reject'
             AND a."details"->'before'->>'status' IS DISTINCT FROM 'client_reject'),
         (SELECT max(m."created_at") FROM "chat_messages" m
           WHERE m."case_id" = c."id" AND starts_with(m."message_text", '[CASE REJECTED]:'))
       )::timestamptz AT TIME ZONE 'UTC'
 WHERE c."status"::text = 'client_reject' AND c."rejected_at" IS NULL;--> statement-breakpoint

UPDATE "cases" c
   SET "delivered_at" = COALESCE(
         (SELECT max(a."action_at") FROM "activity_logs" a
           WHERE a."case_id" = c."id"
             AND a."action" = 'case.milling_status_updated'
             AND a."details"->>'status' = 'delivered')::timestamptz AT TIME ZONE 'UTC',
         (SELECT max(m."updated_at") FROM "milling_case_assignments" m
           WHERE m."case_id" = c."id" AND m."milling_status" = 'delivered'))
 WHERE c."status"::text = 'delivered' AND c."service_type" <> 'design_only' AND c."delivered_at" IS NULL;
