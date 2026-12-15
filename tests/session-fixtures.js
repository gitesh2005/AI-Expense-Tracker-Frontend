import { Buffer } from 'node:buffer';

export function mockToken({ email = 'test@example.com', exp = Math.floor(Date.now() / 1000) + 3600 } = {}) {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const signature = Buffer.from('mock-signature').toString('base64url');
  return `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ email, exp })}.${signature}`;
}
