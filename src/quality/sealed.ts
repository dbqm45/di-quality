import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/**
 * A secret kept in the database (an organization's DI Definition criteria token): AES-256-GCM with QUALITY_TOKEN_KEY,
 * the organization as associated data, so a value copied to another organization's row does not open. Format
 * `v1.<iv>.<ciphertext>.<tag>`, base64url. Neither function logs or puts the value in an error.
 */
const PREFIX = 'v1';

export class SealError extends Error {}

export function seal(key: Buffer, organization: string, value: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(`di-quality definition token ${organization}`));
  const body = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return [PREFIX, iv, body, cipher.getAuthTag()].map((p) => (typeof p === 'string' ? p : p.toString('base64url'))).join('.');
}

export function open(key: Buffer, organization: string, sealed: string): string {
  const [prefix, iv, body, tag, ...rest] = sealed.split('.');
  if (prefix !== PREFIX || !iv || !body || !tag || rest.length) throw new SealError('the stored token is not in a known format');
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
    decipher.setAAD(Buffer.from(`di-quality definition token ${organization}`));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(body, 'base64url')), decipher.final()]).toString('utf8');
  } catch {
    throw new SealError('the stored token does not open with QUALITY_TOKEN_KEY');
  }
}
