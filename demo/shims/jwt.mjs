// The demo has no secrets: its data lives and ends in this one page, so the login is only a note of who is looking.
import { Buffer } from 'buffer';
const part = (value) => Buffer.from(JSON.stringify(value)).toString('base64').replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
export default {
  sign: (claims) => `demo.${part({ ...claims, iat: Math.floor(Date.now() / 1000) })}.demo`,
  verify: (token) => JSON.parse(Buffer.from(token.split('.')[1].replaceAll('-', '+').replaceAll('_', '/'), 'base64').toString())
};
