import { bootstrap } from './bootstrap.js';
import { createApp, log } from './app.js';
import { db } from './db.js';
import { env } from './env.js';
import { startJobs } from './jobs.js';
import { rescanBackups } from './modules/backup.js';

await bootstrap();
await rescanBackups();
const server = createApp().listen(env.PORT, env.HOST, () => log.info(`MSMS API listening on ${env.HOST}:${env.PORT}`));
server.keepAliveTimeout = 65_000; server.headersTimeout = 70_000;
const stopJobs = startJobs(log);
for (const s of ['SIGTERM', 'SIGINT'] as const) process.on(s, () => {
  stopJobs();
  server.close(async () => { await db.$disconnect(); process.exit(0); });
  setTimeout(() => process.exit(1), 20_000).unref();
});
