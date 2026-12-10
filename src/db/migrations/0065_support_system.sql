-- Support conversations (live branch feature; design in support-system.md). Replaces support_tickets and
-- support_callback_requests, which stay untouched (read-only) until a later migration drops them.
-- From live db/migrations 20261122000100, 20261122000200, 20261123000100 and 20261124000100, changed for phase 2:
--   * a conversation belongs to a lab (client_id) OR a milling centre (milling_center_id), exactly one;
--     account_id is whichever is set, and is what every access check compares;
--   * attachments keep their R2 key and file details on sup_attachments (phase 2 has no `files` table);
--   * milling centre tickets from the old table are imported as milling conversations.
-- Rollback: DROP TABLE sup_email_digests, sup_sla_policies, sup_canned_replies, sup_attachments, sup_events,
--   sup_reads, sup_messages, sup_tickets; DROP SEQUENCE sup_message_seq, sup_ticket_number_seq; DROP TYPE sup_*;
--   DROP FUNCTION sup_set_updated_at.

DO $$ BEGIN CREATE TYPE sup_status AS ENUM ('new', 'live', 'closed'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
--> statement-breakpoint
DO $$ BEGIN CREATE TYPE sup_priority AS ENUM ('low', 'normal', 'high', 'urgent'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
--> statement-breakpoint
DO $$ BEGIN CREATE TYPE sup_category AS ENUM ('technical', 'billing', 'case', 'account', 'feature_request', 'callback', 'other'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
--> statement-breakpoint
DO $$ BEGIN CREATE TYPE sup_source AS ENUM ('page', 'widget', 'agent', 'import'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
--> statement-breakpoint
DO $$ BEGIN CREATE TYPE sup_message_kind AS ENUM ('customer', 'agent', 'note', 'system'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
--> statement-breakpoint
DO $$ BEGIN CREATE TYPE sup_side AS ENUM ('customer', 'agent'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
--> statement-breakpoint
DO $$ BEGIN CREATE TYPE sup_close_reason AS ENUM ('resolved', 'no_reply', 'duplicate', 'spam'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
--> statement-breakpoint
DO $$ BEGIN CREATE TYPE sup_event_type AS ENUM ('created', 'status', 'assignee', 'priority', 'category', 'reopened', 'linked', 'rated', 'auto_closed'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
--> statement-breakpoint
DO $$ BEGIN CREATE TYPE sup_attachment_kind AS ENUM ('image', 'video', 'document'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
--> statement-breakpoint
DO $$ BEGIN CREATE TYPE sup_file_status AS ENUM ('pending', 'ready', 'failed'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
--> statement-breakpoint
CREATE SEQUENCE IF NOT EXISTS sup_ticket_number_seq START 1;
--> statement-breakpoint
-- One global, strictly increasing message sequence: ordering, live replay and read positions.
CREATE SEQUENCE IF NOT EXISTS sup_message_seq START 1;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION sup_set_updated_at() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS sup_tickets (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  number                  bigint NOT NULL UNIQUE DEFAULT nextval('sup_ticket_number_seq'),
  legacy_number           varchar(60) UNIQUE,                 -- number from the old system, for imported tickets
  client_id               uuid REFERENCES profiles(id) ON DELETE CASCADE,          -- the lab, or
  milling_center_id       uuid REFERENCES milling_centers(id) ON DELETE CASCADE,   -- the milling centre
  account_id              uuid GENERATED ALWAYS AS (COALESCE(client_id, milling_center_id)) STORED NOT NULL,
  created_by              uuid REFERENCES profiles(id) ON DELETE SET NULL,
  subject                 varchar(200) NOT NULL CHECK (length(btrim(subject)) > 0),
  category                sup_category NOT NULL,
  priority                sup_priority NOT NULL DEFAULT 'normal',
  status                  sup_status   NOT NULL DEFAULT 'new',
  assignee_id             uuid REFERENCES profiles(id) ON DELETE SET NULL,
  source                  sup_source   NOT NULL DEFAULT 'page',
  related_case_id         uuid REFERENCES cases(id) ON DELETE SET NULL,
  linked_ticket_id        uuid REFERENCES sup_tickets(id) ON DELETE SET NULL,
  last_message_at         timestamptz NOT NULL DEFAULT now(),
  last_message_seq        bigint NOT NULL DEFAULT 0,          -- newest public message (what a customer can see)
  last_public_sender      sup_side,
  first_response_due_at   timestamptz,
  first_responded_at      timestamptz,
  closed_at               timestamptz,
  closed_by               uuid REFERENCES profiles(id) ON DELETE SET NULL,
  close_reason            sup_close_reason,
  reopened_count          integer NOT NULL DEFAULT 0,
  csat_score              smallint CHECK (csat_score BETWEEN 1 AND 5),
  csat_comment            text CHECK (length(csat_comment) <= 2000),
  csat_at                 timestamptz,
  -- Reply clock: runs while the customer waits on support, from their first unanswered message
  sla_started_at          timestamptz,
  reply_due_at            timestamptz,
  reply_warn_at           timestamptz,                  -- 80 % of the allowed time
  sla_alert_level         smallint NOT NULL DEFAULT 0 CHECK (sla_alert_level BETWEEN 0 AND 2),
  last_agent_reply_at     timestamptz,                  -- auto-close counts from the latest support reply
  auto_close_warned_at    timestamptz,
  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_at              timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT sup_tickets_one_account CHECK (num_nonnulls(client_id, milling_center_id) = 1),
  -- A closed conversation always has a close time and reason; an open one never does.
  CONSTRAINT sup_tickets_closed_consistent CHECK (
    (status = 'closed') = (closed_at IS NOT NULL) AND (status = 'closed') = (close_reason IS NOT NULL)
  ),
  -- A running clock always has both deadlines
  CONSTRAINT sup_tickets_sla_consistent CHECK (
    (sla_started_at IS NULL) = (reply_due_at IS NULL) AND (reply_due_at IS NULL) = (reply_warn_at IS NULL)
  )
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_sup_tickets_account_activity ON sup_tickets (account_id, last_message_at DESC);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_sup_tickets_inbox ON sup_tickets (status, priority, last_message_at DESC);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_sup_tickets_assignee ON sup_tickets (assignee_id, status) WHERE assignee_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_sup_tickets_first_due ON sup_tickets (first_response_due_at)
  WHERE first_responded_at IS NULL AND status <> 'closed';
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_sup_tickets_subject_fts ON sup_tickets USING gin (to_tsvector('simple', subject));
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_sup_tickets_reply_due ON sup_tickets (reply_due_at) WHERE reply_due_at IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_sup_tickets_waiting_on_customer ON sup_tickets (last_agent_reply_at)
  WHERE status = 'live' AND last_public_sender = 'agent';
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_sup_tickets_recent ON sup_tickets (last_message_at);
--> statement-breakpoint
DROP TRIGGER IF EXISTS trg_sup_tickets_updated ON sup_tickets;
--> statement-breakpoint
CREATE TRIGGER trg_sup_tickets_updated BEFORE UPDATE ON sup_tickets FOR EACH ROW EXECUTE FUNCTION sup_set_updated_at();
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS sup_messages (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id       uuid NOT NULL REFERENCES sup_tickets(id) ON DELETE CASCADE,
  seq             bigint NOT NULL UNIQUE DEFAULT nextval('sup_message_seq'),
  kind            sup_message_kind NOT NULL,
  author_id       uuid REFERENCES profiles(id) ON DELETE SET NULL,  -- null: system line, or the author was deleted
  body            text NOT NULL CHECK (length(body) <= 10000),
  client_msg_id   uuid,                                             -- browser-generated, makes sends idempotent
  created_at      timestamptz NOT NULL DEFAULT now(),
  edited_at       timestamptz,
  deleted_at      timestamptz,
  CONSTRAINT sup_messages_system_has_no_author CHECK (kind <> 'system' OR author_id IS NULL)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_sup_messages_thread ON sup_messages (ticket_id, seq);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS uq_sup_messages_client_msg ON sup_messages (ticket_id, author_id, client_msg_id)
  WHERE client_msg_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_sup_messages_body_fts ON sup_messages USING gin (to_tsvector('simple', body))
  WHERE deleted_at IS NULL;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS sup_reads (
  ticket_id      uuid NOT NULL REFERENCES sup_tickets(id) ON DELETE CASCADE,
  user_id        uuid NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  last_read_seq  bigint NOT NULL DEFAULT 0,
  updated_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (ticket_id, user_id)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_sup_reads_user ON sup_reads (user_id);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS sup_events (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id   uuid NOT NULL REFERENCES sup_tickets(id) ON DELETE CASCADE,
  actor_id    uuid REFERENCES profiles(id) ON DELETE SET NULL,      -- null: system
  type        sup_event_type NOT NULL,
  from_value  text,
  to_value    text,
  created_at  timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_sup_events_ticket ON sup_events (ticket_id, created_at);
--> statement-breakpoint
-- Uploads happen before the message is sent: until then message_id is null (and ticket_id too when the file is
-- for a conversation that doesn't exist yet). Unsent uploads are cleared by the upload reaper.
-- Keys live under the support/ system folder: only the support attachment route serves them.
CREATE TABLE IF NOT EXISTS sup_attachments (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id    uuid NOT NULL,                                       -- the lab or milling centre the file belongs to
  ticket_id     uuid REFERENCES sup_tickets(id) ON DELETE CASCADE,   -- null: for a conversation not yet created
  message_id    uuid REFERENCES sup_messages(id) ON DELETE CASCADE,  -- null: uploaded, not sent yet
  uploaded_by   uuid REFERENCES profiles(id) ON DELETE SET NULL,
  kind          sup_attachment_kind NOT NULL,
  r2_key        text NOT NULL UNIQUE,
  file_name     varchar(255) NOT NULL,
  content_type  varchar(150),
  size_bytes    bigint,
  status        sup_file_status NOT NULL DEFAULT 'pending',
  upload_id     text,                                                -- R2 multipart upload id while pending
  ready_at      timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT sup_attachments_sent_has_ticket CHECK (message_id IS NULL OR ticket_id IS NOT NULL),
  CONSTRAINT sup_attachments_sent_is_ready CHECK (message_id IS NULL OR status = 'ready')
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_sup_attachments_message ON sup_attachments (message_id) WHERE message_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_sup_attachments_unsent ON sup_attachments (created_at) WHERE message_id IS NULL;
--> statement-breakpoint
-- Canned replies: shared ones (owner_id NULL, managed by admins) and personal ones (one agent).
CREATE TABLE IF NOT EXISTS sup_canned_replies (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title       varchar(120) NOT NULL CHECK (length(btrim(title)) > 0),
  body        text NOT NULL CHECK (length(btrim(body)) > 0 AND length(body) <= 5000),
  shortcut    varchar(40) CHECK (shortcut ~ '^[a-z0-9][a-z0-9-]{0,39}$'),   -- typed after "/" in the composer
  owner_id    uuid REFERENCES profiles(id) ON DELETE CASCADE,                 -- NULL = shared with all agents
  created_by  uuid REFERENCES profiles(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS uq_sup_canned_shortcut ON sup_canned_replies (COALESCE(owner_id, '00000000-0000-0000-0000-000000000000'::uuid), shortcut)
  WHERE shortcut IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_sup_canned_owner ON sup_canned_replies (owner_id);
--> statement-breakpoint
DROP TRIGGER IF EXISTS trg_sup_canned_updated ON sup_canned_replies;
--> statement-breakpoint
CREATE TRIGGER trg_sup_canned_updated BEFORE UPDATE ON sup_canned_replies FOR EACH ROW EXECUTE FUNCTION sup_set_updated_at();
--> statement-breakpoint
INSERT INTO sup_canned_replies (title, body, shortcut)
SELECT * FROM (VALUES
  ('Greeting', E'Hi {{name}},\n\nThanks for reaching out. I''m looking into this for you now.\n\n{{agent}}', 'hi'),
  ('Need more details', E'Thanks, {{name}}. Could you share the case number and a screenshot of what you see? That will help us solve this faster.', 'details'),
  ('Resolved', E'This should be sorted now, {{name}}. If anything still looks wrong, just reply here and the conversation will reopen.', 'done')
) AS v(title, body, shortcut)
WHERE NOT EXISTS (SELECT 1 FROM sup_canned_replies);
--> statement-breakpoint
-- One row per priority. Minutes are wall-clock (no business hours yet; the flag is reserved).
CREATE TABLE IF NOT EXISTS sup_sla_policies (
  priority                sup_priority PRIMARY KEY,
  first_response_minutes  integer NOT NULL CHECK (first_response_minutes BETWEEN 1 AND 43200),
  next_response_minutes   integer NOT NULL CHECK (next_response_minutes BETWEEN 1 AND 43200),
  business_hours          boolean NOT NULL DEFAULT false,
  updated_at              timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
INSERT INTO sup_sla_policies (priority, first_response_minutes, next_response_minutes) VALUES
  ('urgent',   60,  120),
  ('high',    240,  480),
  ('normal',  480, 1440),
  ('low',    1440, 2880)
ON CONFLICT (priority) DO NOTHING;
--> statement-breakpoint
-- Unread-message emails: when each person was last emailed about a conversation, and up to which message
CREATE TABLE IF NOT EXISTS sup_email_digests (
  user_id       uuid NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  ticket_id     uuid NOT NULL REFERENCES sup_tickets(id) ON DELETE CASCADE,
  last_seq      bigint NOT NULL,
  last_sent_at  timestamptz NOT NULL,
  PRIMARY KEY (user_id, ticket_id)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_sup_email_digests_ticket ON sup_email_digests (ticket_id);
--> statement-breakpoint
-- ── Import from the old system (once: only tickets not imported yet) ────────────────────────────────
-- Old tickets keep their id (old links and notifications still resolve) and their number as legacy_number.
-- Active tickets stay active; resolved/closed become Closed. The old single message becomes the first customer
-- message; old admin_notes become an internal note. Tickets raised from a milling centre (client_id is a
-- milling user) become that centre's conversations; a milling user with no centre cannot be placed and stays
-- only in the old table. Old created_at/updated_at have no time zone: they are read as server-local time.
INSERT INTO sup_tickets (
  id, legacy_number, client_id, milling_center_id, created_by, subject, category, priority, status, source,
  last_message_at, last_public_sender, first_responded_at, closed_at, close_reason, created_at, updated_at
)
SELECT
  t.id,
  t.ticket_number,
  CASE WHEN p.user_type::text = 'milling_portal' THEN NULL ELSE t.client_id END,
  CASE WHEN p.user_type::text = 'milling_portal' THEN p.milling_center_id END,
  COALESCE(t.created_by, t.client_id),
  left(btrim(t.subject), 200),
  (CASE t.category::text
     WHEN 'case_issue'     THEN 'case'
     WHEN 'account_access' THEN 'account'
     ELSE t.category::text
   END)::sup_category,
  (CASE t.priority::text
     WHEN 'critical' THEN 'urgent'
     WHEN 'medium'   THEN 'normal'
     ELSE t.priority::text
   END)::sup_priority,
  (CASE t.status::text
     WHEN 'open'      THEN 'new'
     WHEN 'resolved'  THEN 'closed'
     WHEN 'closed'    THEN 'closed'
     ELSE 'live'
   END)::sup_status,
  'import',
  t.created_at,
  'customer',
  CASE WHEN t.status::text <> 'open' THEN t.updated_at END,
  CASE WHEN t.status::text IN ('resolved', 'closed') THEN COALESCE(t.resolved_at, t.updated_at) END,
  CASE WHEN t.status::text IN ('resolved', 'closed') THEN 'resolved'::sup_close_reason END,
  t.created_at,
  t.updated_at
FROM support_tickets t
JOIN profiles p ON p.id = t.client_id
WHERE length(btrim(t.subject)) > 0
  AND (p.user_type::text <> 'milling_portal' OR p.milling_center_id IS NOT NULL)
  AND NOT EXISTS (SELECT 1 FROM sup_tickets s WHERE s.id = t.id);
--> statement-breakpoint
INSERT INTO sup_messages (ticket_id, kind, author_id, body, created_at)
SELECT t.id, 'customer', COALESCE(t.created_by, t.client_id), left(t.message, 10000), t.created_at
FROM support_tickets t
JOIN sup_tickets s ON s.id = t.id
WHERE s.source = 'import' AND NOT EXISTS (SELECT 1 FROM sup_messages m WHERE m.ticket_id = s.id);
--> statement-breakpoint
INSERT INTO sup_messages (ticket_id, kind, author_id, body, created_at)
SELECT t.id, 'note', NULL, left('Imported internal note: ' || t.admin_notes, 10000), t.updated_at
FROM support_tickets t
JOIN sup_tickets s ON s.id = t.id
WHERE s.source = 'import' AND t.admin_notes IS NOT NULL AND length(btrim(t.admin_notes)) > 0
  AND NOT EXISTS (SELECT 1 FROM sup_messages m WHERE m.ticket_id = s.id AND m.kind = 'note');
--> statement-breakpoint
-- Callback requests become closed "callback" conversations (history only).
INSERT INTO sup_tickets (
  id, client_id, created_by, subject, category, priority, status, source,
  last_message_at, last_public_sender, closed_at, close_reason, created_at, updated_at
)
SELECT
  c.id, c.client_id, COALESCE(c.created_by, c.client_id), 'Callback request', 'callback', 'normal', 'closed', 'import',
  c.requested_at, 'customer', c.requested_at, 'resolved', c.requested_at, c.requested_at
FROM support_callback_requests c
WHERE NOT EXISTS (SELECT 1 FROM sup_tickets s WHERE s.id = c.id);
--> statement-breakpoint
INSERT INTO sup_messages (ticket_id, kind, author_id, body, created_at)
SELECT c.id, 'customer', COALESCE(c.created_by, c.client_id),
       'Please call me back.' ||
       COALESCE(E'\nPhone: ' || NULLIF(btrim(c.phone), ''), '') ||
       E'\nEmail: ' || c.email::text,
       c.requested_at
FROM support_callback_requests c
JOIN sup_tickets s ON s.id = c.id
WHERE NOT EXISTS (SELECT 1 FROM sup_messages m WHERE m.ticket_id = s.id);
--> statement-breakpoint
-- Point each imported ticket at its newest public message, and record its creation in the audit trail.
UPDATE sup_tickets t
SET last_message_seq = m.max_seq
FROM (
  SELECT ticket_id, max(seq) AS max_seq FROM sup_messages WHERE kind IN ('customer', 'agent') GROUP BY ticket_id
) m
WHERE m.ticket_id = t.id AND t.source = 'import' AND t.last_message_seq = 0;
--> statement-breakpoint
INSERT INTO sup_events (ticket_id, actor_id, type, to_value, created_at)
SELECT id, created_by, 'created', 'import', created_at FROM sup_tickets s
WHERE source = 'import' AND NOT EXISTS (SELECT 1 FROM sup_events e WHERE e.ticket_id = s.id AND e.type = 'created');
--> statement-breakpoint
-- Reply clock for imported conversations that are still open and waiting on support: the first-response deadline
-- from creation. Deadlines that already passed are not announced again (no alert storm on deploy).
UPDATE sup_tickets t
SET first_response_due_at = t.created_at + make_interval(mins => p.first_response_minutes)
FROM sup_sla_policies p
WHERE p.priority = t.priority AND t.first_response_due_at IS NULL AND t.source = 'import';
--> statement-breakpoint
UPDATE sup_tickets t
SET sla_started_at = t.last_message_at,
    reply_due_at  = t.last_message_at + make_interval(mins => CASE WHEN t.first_responded_at IS NULL THEN p.first_response_minutes ELSE p.next_response_minutes END),
    reply_warn_at = t.last_message_at + make_interval(secs => 0.8 * 60 * CASE WHEN t.first_responded_at IS NULL THEN p.first_response_minutes ELSE p.next_response_minutes END)
FROM sup_sla_policies p
WHERE p.priority = t.priority AND t.source = 'import' AND t.status <> 'closed'
  AND t.last_public_sender = 'customer' AND t.sla_started_at IS NULL;
--> statement-breakpoint
UPDATE sup_tickets SET sla_alert_level = CASE WHEN reply_due_at <= now() THEN 2 ELSE 1 END
WHERE source = 'import' AND reply_warn_at <= now() AND sla_alert_level = 0;
