-- migrate:up
-- When a case was rejected: its chat closes 48 hours later.
-- Empty on a rejected case = date unknown: its chat stays closed.
ALTER TABLE cases ADD COLUMN rejected_at timestamptz;

-- The dashboards count rejected cases by updated_at, so filling in the date must not move it.
ALTER TABLE cases DISABLE TRIGGER trg_cases_updated;

UPDATE cases c
   SET rejected_at = coalesce(
         (SELECT max(a.action_at) FROM activity_logs a
           WHERE a.case_id = c.id
             AND a.details->'changes'->>'status' = 'client_reject'
             AND a.details->'before'->>'status' IS DISTINCT FROM 'client_reject'),
         (SELECT max(m.created_at) FROM chat_messages m
           WHERE m.case_id = c.id AND starts_with(m.message_text, '[CASE REJECTED]:')))
 WHERE c.status = 'client_reject';

ALTER TABLE cases ENABLE TRIGGER trg_cases_updated;

-- migrate:down
ALTER TABLE cases DROP COLUMN IF EXISTS rejected_at;
