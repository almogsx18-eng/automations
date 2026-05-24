require('dotenv').config();
const cron = require('node-cron');
const { runPipeline } = require('../pipeline');

function startScheduler() {
  const schedule = process.env.PIPELINE_CRON || '0 7 * * *';
  const tz       = process.env.TZ             || 'America/Chicago';

  console.log(`[scheduler] Daily pipeline scheduled: "${schedule}" (${tz})`);

  cron.schedule(schedule, async () => {
    console.log(`[scheduler] Starting daily pipeline – ${new Date().toLocaleString('en-US', { timeZone: tz })}`);
    try {
      const result = await runPipeline();
      console.log('[scheduler] Pipeline complete:', JSON.stringify(result));
    } catch (err) {
      console.error('[scheduler] Pipeline error:', err.message);
    }
  }, { timezone: tz });
}

module.exports = { startScheduler };
