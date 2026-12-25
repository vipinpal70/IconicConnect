import { runAutoApprove } from './auto-approve-task';
import { runCentreReminders } from './centre-reminder-task';

const INTERVAL_MS = 60 * 60 * 1000; // 1 hour

async function tick() {
  try {
    await runAutoApprove();
  } catch (err) {
    console.error('[AutoApprove Scheduler] Error during auto-approve run:', err);
  }
  try {
    await runCentreReminders();
  } catch (err) {
    console.error('[AutoApprove Scheduler] Error during centre reminders:', err);
  }
}

// Run immediately on startup, then every hour
tick();
setInterval(tick, INTERVAL_MS);

console.log(`[AutoApprove Scheduler] Running every ${INTERVAL_MS / 60000} minutes. Process will stay alive.`);
