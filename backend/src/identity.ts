import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { SignJWT, jwtVerify } from 'jose';
import { z } from 'zod';

export const credentials = z.strictObject({
  email: z.string().trim().toLowerCase().max(254).email(),
  password: z.string().min(1).max(256),
});

const derive = (password: string, salt: Buffer) =>
  new Promise<Buffer>((resolve, reject) => {
    scrypt(password, salt, 64, { N: 131072, r: 8, p: 1, maxmem: 160 * 1024 ** 2 },
      (err, key) => err ? reject(err) : resolve(key));
  });

export async function hashPassword(password: string) {
  const salt = randomBytes(16);
  const key = await derive(password, salt);
  return ['scrypt-v1', salt.toString('hex'), key.toString('hex')].join('$');
}

export async function passwordMatches(password: string, hash?: string) {
  const match = /^scrypt-v1\$([a-f0-9]{32})\$([a-f0-9]{128})$/.exec(hash ?? '');
  // Also do the expensive work when the email is unknown or disabled.
  const actual = await derive(password, Buffer.from(match?.[1] ?? '00'.repeat(16), 'hex'));
  return !!match && timingSafeEqual(actual, Buffer.from(match[2]!, 'hex'));
}

export const newRefreshToken = () => randomBytes(32).toString('base64url');
export const digest = (token: string) => createHash('sha256').update(token).digest('hex');

const issuer = 'branchflow';
const audience = 'branchflow-api';
export const accessSeconds = 15 * 60;

export function accessTokens(secret: string) {
  if (!/^[a-f0-9]{64}$/i.test(secret)) throw new Error('JWT_SECRET must be 32 random bytes in hex');
  const key = Buffer.from(secret, 'hex');
  return {
    issue(employeeId: number, sessionId: number) {
      return new SignJWT({ sid: sessionId })
        .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
        .setIssuer(issuer).setAudience(audience).setSubject(String(employeeId))
        .setJti(randomBytes(16).toString('hex')).setIssuedAt()
        .setExpirationTime(Math.floor(Date.now() / 1000) + accessSeconds).sign(key);
    },
    async verify(token: string) {
      const { payload } = await jwtVerify(token, key, {
        issuer, audience, algorithms: ['HS256'], typ: 'JWT',
        requiredClaims: ['exp', 'iat', 'sub', 'sid'], maxTokenAge: accessSeconds,
      });
      return z.object({ sub: z.coerce.number().int().positive(), sid: z.number().int().positive() }).parse(payload);
    },
  };
}
