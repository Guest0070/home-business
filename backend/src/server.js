import dotenv from 'dotenv';
import app from './app.js';
import { pool } from './config/db.js';
import { jwtSecretProblem } from './config/secrets.js';

dotenv.config();

const secretProblem = jwtSecretProblem(process.env.JWT_SECRET);
if (secretProblem) {
  console.error(`${secretProblem}. Set it in backend/.env. Generate one with:`);
  console.error(`node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`);
  process.exit(1);
}

const port = Number(process.env.PORT || 4000);

const server = app.listen(port, () => {
  console.log(`Coal TMS API running on port ${port}`);
});

async function shutdown(signal) {
  console.log(`${signal} received. Closing server.`);
  server.close(async () => {
    await pool.end();
    process.exit(0);
  });
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

