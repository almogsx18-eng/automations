require('dotenv').config();
const { createServer }   = require('./dashboard/server');
const { startScheduler } = require('./ingest/scheduler');
const { getDb }          = require('./db/index');

const PORT = parseInt(process.env.PORT || '3001', 10);

// Ensure DB is initialized
getDb();

const app = createServer();
app.listen(PORT, () => {
  console.log(`[server] Dashboard running at http://localhost:${PORT}`);
});

startScheduler();

// Graceful shutdown
process.on('SIGTERM', () => { console.log('[server] Shutting down…'); process.exit(0); });
process.on('SIGINT',  () => { console.log('[server] Shutting down…'); process.exit(0); });
