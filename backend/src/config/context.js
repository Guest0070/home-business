import { AsyncLocalStorage } from 'node:async_hooks';

// Carries the signed-in user to the database layer so every write is attributed in audit_log.
export const requestContext = new AsyncLocalStorage();
export const currentUserId = () => requestContext.getStore()?.userId || '';
