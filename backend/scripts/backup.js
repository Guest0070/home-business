import '../src/config/env.js';
import { pool } from '../src/config/db.js';
import { runBackup } from '../src/services/backupService.js';

try {
  const result = await runBackup();
  console.log(`Saved ${result.files[0].name} in ${result.folder}`);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
