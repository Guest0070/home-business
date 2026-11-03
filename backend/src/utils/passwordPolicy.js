// Shipped as the seeded admin password in earlier versions and published in the docs.
const RETIRED_PASSWORDS = new Set(['Admin@12345']);

export function isRetiredPassword(password) {
  return RETIRED_PASSWORDS.has(password);
}
