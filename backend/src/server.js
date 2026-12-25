import { requireJwtSecret, today } from './config/env.js';
import { pool, query } from './config/db.js';
import { migrate, upgradeWaiting } from './config/migrate.js';
import app from './app.js';
import { endFinishedLeave } from './modules/drivers.js';
import { getSetupCode, needsSetup } from './services/authService.js';
import { backupIfDue, runBackup } from './services/backupService.js';

async function start() {
  requireJwtSecret();
  if (process.env.AUTO_BACKUP !== 'false' && await upgradeWaiting()) {
    console.log('Making a backup before the database is updated...');
    await runBackup().catch((error) => console.warn(`${error.message} Carrying on without a backup: an update that fails leaves the database as it was.`));
  }
  await migrate();
  if (await needsSetup()) {
    console.log(`\n  No owner login yet. Open the app in a browser and enter this setup code: ${getSetupCode()}\n`);
  }
  const stale = await query("SELECT 1 FROM users WHERE must_change_password AND is_active AND email = 'admin@coal-tms.local'");
  if (stale.rows[0]) console.warn('WARNING: admin@coal-tms.local still uses the old default password. Sign in from this computer and change it.');

  let lastDaily = '';
  const daily = async () => {
    if (lastDaily !== today()) {
      lastDaily = today();
      await endFinishedLeave().catch((error) => console.error('Leave update failed:', error.message));
    }
    await backupIfDue().catch((error) => console.error('Backup failed:', error.message));
  };
  daily();
  setInterval(daily, 60 * 60 * 1000).unref();

  const port = Number(process.env.PORT || 4000);
  const server = app.listen(port, () => console.log(`Coal TMS is running on port ${port}`));
  const shutdown = () => server.close(async () => { await pool.end(); process.exit(0); });
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

start().catch((error) => {
  console.error(error.code === 'ECONNREFUSED' ? 'PostgreSQL is not running, or DATABASE_URL in backend/.env is wrong.' : error.message);
  process.exit(1);
});
