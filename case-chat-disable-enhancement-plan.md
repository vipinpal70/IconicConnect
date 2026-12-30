# Case chat: when it closes, and a 1-hour edit window

**Status:** built, tested and pushed on `no-supabase-rewrite` (`20beb24`, `0246601`), and on `phase2-integration` with a different rule for milled cases (`6e878bc`, `fdef592`). Not deployed. The production queries in section 9 have not been run.
**Date:** 2026-12-29
**Replaced on 2026-12-30:** the client wants **no limit based on the case's status**. Everyone on the case (its lab, and its assigned designer, QC and account manager) and admins can write at any time. Every closing rule below, for approved, delivered and rejected cases, no longer applies. The 1-hour edit window stays. `cases.rejected_at` (and `delivered_at` on `phase2-integration`) stay only as records.
**Base branch:** `no-supabase-rewrite` (commit `a167b8a`). Every file and line number below refers to that branch, not to `phase2`.
**How this was checked:** the plan came from reading the code. The result was then checked with unit tests, database tests, a seeded migration test, a production build and a real browser, all on throwaway local databases.

---

## 1. Summary

| | Today | After this change |
|---|---|---|
| Approved or delivered case | Chat open forever | **Closes 24 hours after approval** |
| Rejected case | Chat closed at once, for everyone | **Never closes** (changed 2026-12-30) |
| On hold, cancelled, all other statuses | Open | Open (no change) |
| Iconic staff not on the case | Can't read or send | No change |
| Admin | Can send in any case, except a rejected one | **Can always send, even in a closed chat** |
| Edit or delete your own message | For 2 minutes | **For 1 hour** |
| Chat email | Sent about 2 minutes after the message | No change (see 5.5; this needs a deliberate fix) |

"Closed" means **read-only**: the old messages and files stay visible, but nothing new can be sent, edited or deleted.

- **No background job.** The chat closes by comparing times whenever it is used (section 5.1).
- **One small database migration:** a new `cases.rejected_at` column. The approval time is already stored in `cases.completed_at`.

---

## 2. How it works today

### 2.1 Who can use a case chat
`canAccessCaseChat` in `src/lib/chat.ts:18`:

- **Admin:** every case.
- **Client:** their own lab's cases.
- **Sub-user:** all cases of their lab.
- **Designer, QC, account manager:** only cases they are assigned to.

This already matches the requirement "from the Iconic side, only members who are part of the case can send". **It does not change.**

### 2.2 When the chat is closed
Only when the case status is `client_reject`. That rule is written separately in four places:

| Place | What it blocks |
|---|---|
| `src/app/api/cases/[id]/chat/route.ts:92` | Sending |
| `src/lib/chat-modify.ts:35` | Editing and deleting |
| `src/lib/chat-messages.ts:78` | Showing the Edit and Delete buttons |
| `src/components/CaseDetailView.tsx:1847` | Hides the message box on the case page |

The admin quick-view chat (`src/app/admin/(dashboard)/cases/page.tsx:2158`) misses the rule. It shows a message box on a rejected case, and sending then fails.

### 2.3 Edit and delete
`src/lib/chat-rules.ts:7` sets 2 minutes, plus 5 seconds of grace on the server for a last-moment click. Only the sender can change a message. A message with a file can be deleted but not edited. The `[CHANGE REQUEST]` and `[CASE REJECTED]` lines can never be changed.

---

## 3. Decisions

All agreed on 2026-12-29.

| # | Question | Decision | Why |
|---|---|---|---|
| Q1 | When does an approved case's chat close? | **24 hours after approval** | See 3.1 |
| Q2 | Same rule for automatic approval (after 7 days)? | **Yes** | One simple rule. The lab is notified of the approval and can still contact Support |
| Q3 | What can an admin do? | **Write in any chat at any time. Edit and delete only their own messages, for 1 hour, also in closed chats** | Editing someone else's message would put words in their name |
| Q4 | After 1 hour? | **No more editing or deleting** | |
| Q5 | When is the chat email sent? | **About 2 minutes after sending, as now** | Otherwise every chat email would arrive more than 1 hour late |
| Q6 | When does a rejected case's chat close? | **48 hours after rejection** | Gives the lab and the team time to discuss it |
| Q7 | Background job? | **No** | See 5.1 |

### 3.1 Why not count from the download?

- **Labs can download before approving.** Output files are available in `submitted_to_client` as well as `approved` (`src/lib/bulk-download/limits.ts:8`). The chat could close while the lab is still reviewing the design.
- **It might never close**, if the lab never downloads.
- **The download time can move.** A repeated bulk download overwrites it (`src/lib/bulk-download/tracking.ts:118`), and an admin reset clears it (`tracking.ts:156`).
- **Working days don't exist in the portal.** Weekends, public holidays and time zones would all have to be defined.

---

## 4. The new rule

> The chat is closed when:
> - the case is `approved` or `delivered`, and 24 hours have passed since `completed_at`, **or**
> - the case is `client_reject`, and 48 hours have passed since `rejected_at`.
>
> Admins can still write.

| Case status | Lab | Assigned staff | Admin |
|---|---|---|---|
| Any status before approval | Open | Open | Open |
| On hold | Open | Open | Open |
| Change requested | Open | Open | Open |
| Cancelled | Open | Open | Open |
| Approved or delivered, under 24 hours | Open, with a notice | Open, with a notice | Open |
| Approved or delivered, 24 hours or more | **Read-only** | **Read-only** | Open |
| Rejected, under 48 hours | **Open, with a notice** | **Open, with a notice** | Open |
| Rejected, 48 hours or more | Read-only | Read-only | Open |

Special cases:

1. **A message sent shortly before closing.** The edit window ends when the chat closes. A message sent 10 minutes before closing can be changed for 10 minutes, not 1 hour. This doesn't apply to admins.
2. **No approval or rejection time stored.** Treated as closed, because the case is finished. For approvals, this can happen if an admin sets `delivered` directly through the API, since only `approved` records the time. For rejections, it can happen with old cases (section 5.3). Section 9 has a query to count them.
3. **A rejected case is re-allocated to a designer.** The status changes, so the chat opens again at once.
4. **The case is rejected a second time.** A new 48 hours starts.
5. **The chat closes while someone is typing.** Their text stays in the box so it can be copied, and a message explains why it wasn't sent.
6. **The chat closes during a file upload.** The message is refused. The uploaded file is not attached to anything, so it is left for the existing storage clean-up.
7. **The clock.** The database clock decides. A wrong clock on someone's computer has no effect.
8. **Staff removed from a case** lose chat access at once, as today, even inside the 1-hour window.

---

## 5. What changes in the code

### 5.1 How the chat closes without a background job

- **On the server:** every time a chat is loaded, or a message is sent, edited or deleted, the server compares the current time with the approval or rejection time.
- **On the screen:** the server tells the browser how long until the chat closes. The browser sets a timer and refreshes the chat at that moment, without a page reload.

| | Check on use (chosen) | Add to the hourly approval job | New job |
|---|---|---|---|
| Closes | On time | Up to 1 hour late | Depends on its schedule |
| If the job stops | Not affected | Chats stay open | Chats stay open |
| Case reopened or approved again | Corrects itself | Extra code to undo the closing | Same |
| Stored "closed" value | Not needed | Needed | Needed |

The approval job (`src/lib/queue/auto-approve-task.ts`) changes the case itself, so it needs a schedule. Closing a chat changes nothing in the case. **That job is not touched.**

If the portal should later *send a message* before a chat closes, that would need a job, and the hourly approval job would be a good place for it.

### 5.2 One shared rule

**`src/lib/chat-rules.ts`**
- `CHAT_MODIFY_WINDOW_MS`: from 2 minutes to 60 minutes.
- New `CHAT_CLOSE_AFTER_APPROVAL_MS` (24 hours) and `CHAT_CLOSE_AFTER_REJECTION_MS` (48 hours). Changing a period later means changing one number.
- New function that takes the status, the time since approval or rejection, and the viewer's role. It returns whether the viewer can write and how long until the chat closes.
- `chatModifyState`: time left becomes the smaller of "edit window left" and "time until the chat closes".

All other code uses this rule in place of the four separate checks.

### 5.3 Database: the rejection time

The portal doesn't store when a case was rejected. `updated_at` can't be used, because any later change to the case moves it.

**New migration in `db/migrations/`**
- Add `rejected_at timestamptz` to `cases`. It is empty by default, so adding it is quick and safe while the current version is running.
- Fill it in for cases that are rejected now, using the first source that has a date:
  1. the latest change to `client_reject` in the case history (`activity_logs`);
  2. the latest `[CASE REJECTED]` line in the case chat.
- Leave it empty if neither exists. Those chats stay closed, as today.
- **Keep `updated_at` unchanged while filling it in.** The dashboard's Rejected card counts cases by `updated_at` (`src/lib/case-status-groups.ts:43`), and a trigger (`trg_cases_updated`) changes it on every update. Without care, every old rejected case would appear as rejected on release day. The migration must switch that trigger off for this one step, in the same transaction.
- Don't add a database constraint like `cases_completed_ck`. It would block moving a rejected case back to design if the date isn't cleared.

**`src/db/schema/case.ts`**: add `rejectedAt`.

**`src/app/api/cases/[id]/route.ts`** (next to the other automatic times, around line 469)
- Set `rejectedAt` when the status **changes to** `client_reject`. Saving an already rejected case again must not restart the 48 hours.
- Clear it when the status changes from `client_reject` to anything else.

This is the only place in the app that sets or leaves the rejected status.

### 5.4 Server

| File | Change |
|---|---|
| `src/lib/chat-messages.ts` | `openChat` works out the chat state from the database clock, in place of the `client_reject` check |
| `src/app/api/cases/[id]/chat/route.ts` (GET) | Also returns the chat state: `canSend`, `closed`, the reason (approved or rejected) and `closesInMs`. It must be in **every** answer, including "nothing changed" |
| `src/app/api/cases/[id]/chat/route.ts` (POST) | Replace the rejected check with the new rule. Answer `409` with code `chat_closed` |
| `src/lib/chat-modify.ts` | `chatOpen` SQL uses the new rule and lets admins through. Update the "rejected" and "2 minutes" error texts |
| `src/app/api/cases/[id]/chat/[messageId]/route.ts` | Comments only ("2 minutes") |
| `src/app/api/cases/[id]/route.ts:542` | Comment only. The `[CASE REJECTED]` line is still saved together with the rejection |

The server enforces the rule. Hiding the message box is only for convenience.

### 5.5 Emails

**`src/lib/chat-rules.ts:11`**: `CHAT_EMAIL_DELAY_MS` is calculated from the edit window today. It becomes its own value (2 minutes 10 seconds, the same as now).

`src/lib/queue/chat-jobs.ts` needs only comment updates. A message deleted before the email goes out is still never emailed.

**Accepted trade-off:** if someone edits or deletes a message after the email went out, the email still shows the old text. The portal and the in-app notification show the new text.

### 5.6 Screens

**`src/components/CaseChat.tsx`**
- Take the open or closed state from the chat API and remove the `disabled` prop. This also fixes the admin quick view.
- Read the state **before** the early return at line 114 ("nothing new"). Otherwise an open chat would never notice that it closed.
- Set a timer for the closing moment, then refresh.
- Listen for the live `case` event as well as `chat`. Otherwise, with live updates on, an approval might not show in an open chat for up to 5 minutes.
- In `loadOlder` (line 201), set the edit deadline on older messages. With a 2-minute window this never mattered. With 1 hour, a busy chat can have editable messages beyond the first 50, and their buttons would be missing.
- The countdown redraws the chat every second. That would now last up to an hour, so update it every 30 seconds until the last 2 minutes.

**`src/components/CaseChatMessageActions.tsx`**: show "42 min left", and switch to "1:42 left" for the last 2 minutes.

**`src/components/CaseDetailView.tsx:1847`**: remove the `disabled` line.

**`src/app/admin/(dashboard)/cases/page.tsx:2158`**: no change needed.

### 5.7 Texts shown to users

| When | Text |
|---|---|
| Approved, still open | "This case is approved. Chat closes on 30 Dec, 14:30." (viewer's local time) |
| Rejected, still open | "This case was rejected. Chat closes on 31 Dec, 14:30." |
| Closed after approval | "Chat is closed because this case was approved more than 24 hours ago." |
| Closed after rejection | "Chat is closed because this case was rejected more than 48 hours ago." |
| Added for labs when closed | "For help with this case, please contact Support." |
| Closed, for an admin | "Chat is closed for the lab and staff. They will see your message but can't reply here." |
| Edit window over | "Messages can only be changed within 1 hour of sending." |

If no date is stored, leave out "more than … hours ago".

Use a neutral grey notice, not red: a closed chat is normal, not an error.

---

## 6. Impact on each user

### Client (lab owner) and sub-user
- **Gains:** can write for 48 hours after rejecting a case, and has 1 hour to correct a message.
- **Loses:** can't write in the chat from 24 hours after approval. Problems found later, such as a poor fit, go to Support.
- **Sees:** the closing time as soon as the case is approved or rejected.
- A rejected case still can't be **modified** by the lab. Only its chat stays open.

### Designer and QC
- **Gains:** can discuss a rejection with the lab for 48 hours, and has 1 hour to correct a message.
- **Loses:** can't write from 24 hours after approval.
- Only on cases they are assigned to, as today.

### Account manager
- Same chat rules as designer and QC. Still read-only for the case itself.

### Admin
- Can write in every chat at any time. The quick-view chat now behaves the same as the case page.
- When an admin writes in a closed chat, the lab and staff are notified but **can't reply there**.
- May get more Support tickets about approved cases.

---

## 7. Impact on the case flow

**No status, transition or permission changes.** The chat reads the status and never changes it.

| Step | Impact |
|---|---|
| Submit, validate, design, internal QC | None |
| Hold and resume | None. Chat stays open to sort out what is missing |
| Client review | None. Chat stays open even if the lab has already downloaded the files |
| Request changes | None. The case page posts the `[CHANGE REQUEST]` line after the status changes, and the chat is open then |
| Reject | Records the rejection time and starts the 48 hours. The reason is still saved in the chat |
| Re-allocate a rejected case | Clears the rejection time. The chat is open again, as today |
| Approve (by lab or admin) | Starts the 24 hours |
| Automatic approval | Starts the 24 hours |
| Cancel | None |

**Reopening an approved case.** The database only allows an approval time on approved or delivered cases (`cases_completed_ck`), and the case update code doesn't clear that time when the status moves back. From reading the code, moving an approved case back to an earlier status should fail with an error today. This plan doesn't change that. If admins should be able to reopen approved cases, that is a separate fix, and the chat would then open again by itself.

---

## 8. Impact on the rest of the portal

| Area | Impact |
|---|---|
| **Existing approved cases** | On release, chats of cases approved more than 24 hours ago close **at once** |
| **Existing rejected cases** | Rejected in the last 48 hours: the chat opens for the time left. Older: stays closed |
| **Existing messages** | Messages under 1 hour old become editable again, if the chat is open |
| **In-app notifications** | None. They already follow edits and deletes |
| **Unread badges** | Still work in closed chats. An edited message does not become unread again |
| **Live updates** | Same events. The chat also listens to `case` events |
| **Support** | Probably more tickets about approved cases. Tell the support team first |
| **Audit log** | None. Edits and deletes are logged without the text |
| **Billing, invoices, turnaround** | None. They use the approval time, which this change only reads |
| **Dashboard KPIs** | None, provided the migration keeps `updated_at` unchanged (section 5.3) |
| **Background jobs** | None |
| **Downloads** | None |
| **File storage** | None. Chat files are kept and cleaned up as today |
| **Performance** | Negligible. The chat request already loads the case |
| **Database** | One new column. Leave the "2 minutes" comment in the old migration file: applied migrations shouldn't be edited |

### Risks

| Risk | How it is handled |
|---|---|
| A lab finds a problem after the chat closes | The closing time is shown in advance, and the closed notice points to Support |
| **Someone changes a message after others acted on it.** With 1 hour this is more likely, and the original text is not kept | "(edited)" is shown, and the edit is logged. Important instructions should use "Request Changes", whose line can't be edited. Keeping the original text would be a separate change |
| An email shows older text than the portal | Accepted trade-off (Q5) |
| The migration changes the Rejected numbers on the dashboard | Keep `updated_at` unchanged, and compare the numbers before and after |
| The new code runs before the migration | Case pages would fail, because the column is missing. Always run the migration first |
| The screen and server disagree on the rule | The server decides, and one rule is shared and tested on both sides |

---

## 9. Checks before release

Run on production, read-only:

```sql
-- Approved cases, by whether their chat will close at once
SELECT status,
       count(*) FILTER (WHERE completed_at IS NULL)                         AS no_approval_time,
       count(*) FILTER (WHERE completed_at <= now() - interval '24 hours')  AS closes_at_once,
       count(*) FILTER (WHERE completed_at >  now() - interval '24 hours')  AS closes_later
FROM cases
WHERE status IN ('approved', 'delivered')
GROUP BY status;

-- Rejected cases, by whether a rejection date can be found
SELECT count(*) AS rejected,
       count(*) FILTER (WHERE d.rejected_at IS NULL)                         AS no_date_found,
       count(*) FILTER (WHERE d.rejected_at > now() - interval '48 hours')   AS chat_will_open
FROM cases c
CROSS JOIN LATERAL (
  SELECT coalesce(
    (SELECT max(a.action_at) FROM activity_logs a
      WHERE a.case_id = c.id AND a.details->'changes'->>'status' = 'client_reject'),
    (SELECT max(m.created_at) FROM chat_messages m
      WHERE m.case_id = c.id AND m.message_text LIKE '[CASE REJECTED]:%')
  ) AS rejected_at
) d
WHERE c.status = 'client_reject';

-- How often is the chat used more than 24 hours after approval?
SELECT count(*) AS messages, count(DISTINCT m.case_id) AS cases
FROM chat_messages m
JOIN cases c ON c.id = m.case_id
WHERE c.status IN ('approved', 'delivered')
  AND m.created_at > c.completed_at + interval '24 hours';
```

The last result shows whether 24 hours is long enough. If many labs write later than that, consider a longer period.

---

## 10. Tests

**Unit tests** (`src/lib/__tests__/chat-rules.test.ts`)
- Every status, for lab, staff and admin.
- Just before, exactly at and just after 24 hours (approved) and 48 hours (rejected).
- Approved or rejected without a date.
- Edit window at 59:59 and 60:00, and cut short by the chat closing.
- The existing test "emails only after the last moment a message can change" must be replaced, because that is no longer the rule.

**Database tests** (`chat-modify.integration.test.ts`, `live-chat.integration.test.ts`)
- Lab and staff get `409 chat_closed` when sending, editing or deleting in a closed chat. Admin succeeds.
- Admin still can't change someone else's message.
- Sending works on on-hold and cancelled cases, and on a case rejected less than 48 hours ago. The existing "rejected cases locked" test must be changed.
- Rejecting sets the date, saving again doesn't move it, re-allocating clears it, and rejecting again sets a new one.
- A chat opened before the closing time reports closed on its next refresh, even with no new messages.
- The 2-minute test becomes a 1-hour test.
- Emails are still queued with the 2-minute delay.

**Migration**, on a copy of real data
- Rejection dates are filled in, and `updated_at` is the same before and after.
- The trigger is switched on again afterwards.
- The migration can be undone.

**In the browser**, as a lab, a designer and an admin
- Approve a case and see the notice appear without reloading.
- Leave a chat open past its closing time and see it become read-only.
- Reject a case, then send a message.
- Re-allocate a rejected case with a closed chat and see the chat open.
- Edit a message after 30 minutes.
- Open the admin quick view on a closed case.

---

## 11. Steps

1. Get the go-ahead to start.
2. Run the queries in section 9.
3. Migration and rejection time, with tests.
4. Shared rule and unit tests.
5. Server changes and database tests.
6. Screen changes and browser checks.
7. Tell labs and the support team.
8. Release: **migration first, then the code.** Then watch Support for tickets about closed chats.

**Undoing it:** revert the code. The new column can stay, because the old code ignores it.

---

## 12. Not part of this plan

- **The `phase2` branches.** There, an approved design + milling case continues to production and shipping. Closing its chat 24 hours after approval would cut off the lab in the middle of production. The rule must be adapted before it is copied there, for example by counting from delivery for those cases.
- Admin deleting other people's messages.
- Reopening approved cases.
- Keeping the original text of edited messages.
- A reminder before a chat closes.
- Using the new rejection time for the dashboard's Rejected card, which would be more accurate than `updated_at`.

---

## 13. Change log

| Date | Change |
|---|---|
| 2026-12-29 | First version |
| 2026-12-29 | Q1 to Q5 decided as recommended. Rejected cases now close after 48 hours (before: never), which adds the `rejected_at` column. Confirmed that no background job is used |
| 2026-12-29 | Built and tested locally |
| 2026-12-30 | Client decision: the chat of a rejected case never closes |
| 2026-12-30 | Client decision: the case's status never closes a chat. All closing rules removed |
