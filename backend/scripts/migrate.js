import '../src/config/env.js';
import { pool } from '../src/config/db.js';
import { migrate } from '../src/config/migrate.js';

try {
  await migrate();
  console.log('Database is up to date.');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
