import { Buffer } from 'buffer';
globalThis.Buffer ??= Buffer;
globalThis.process ??= { env: {}, version: 'v22', versions: {}, platform: 'browser', nextTick: (work, ...rest) => queueMicrotask(() => work(...rest)) };
Object.assign(process.env, { NODE_ENV: 'production', JWT_SECRET: 'the-demo-has-no-secrets-at-all', AUTO_BACKUP: 'false', DATABASE_URL: 'postgres://demo:demo@demo/demo', BACKUP_DIR: 'runtime/backups' });
globalThis.setImmediate ??= (work, ...rest) => setTimeout(work, 0, ...rest);
globalThis.global ??= globalThis;
