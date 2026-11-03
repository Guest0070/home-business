const MIN_JWT_SECRET_LENGTH = 32;
// Values published in this repository's docs and examples.
const PUBLISHED_JWT_SECRETS = new Set([
  'change-this-to-a-long-random-production-secret',
  'use-a-long-random-secret'
]);

export function jwtSecretProblem(secret) {
  if (!secret) return 'JWT_SECRET is missing';
  if (PUBLISHED_JWT_SECRETS.has(secret)) return 'JWT_SECRET is still the published example value';
  if (secret.length < MIN_JWT_SECRET_LENGTH) return `JWT_SECRET must be at least ${MIN_JWT_SECRET_LENGTH} characters`;
  return null;
}
