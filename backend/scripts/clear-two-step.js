import '../src/config/env.js';
import { pool, query } from '../src/config/db.js';
import { clearTwoStep } from '../src/services/authService.js';

// Run on the server when the only owner lost his phone and his printed codes.
try {
  const user = (await query('SELECT id FROM users WHERE LOWER(email) = LOWER($1)', [process.argv[2] || ''])).rows[0];
  if (!user) throw new Error('Use: npm run clear-two-step -- EMAIL');
  console.log((await clearTwoStep(user.id)).message);
} catch (error) { console.error(error.message); process.exitCode = 1; } finally { await pool.end(); }
