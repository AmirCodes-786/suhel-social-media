import { generateKeyPairSync, sign as signBytes } from 'crypto';
import { jest } from '@jest/globals';
import jwt from 'jsonwebtoken';
import config from '../../src/config/index.js';
import { verifySupabaseToken } from '../../src/utils/supabaseJwt.js';

const issuer = 'https://example.supabase.co/auth/v1';
const { privateKey: ecPrivateKey, publicKey: ecPublicKey } = generateKeyPairSync('ec', {
  namedCurve: 'P-256',
});
const { privateKey: edPrivateKey, publicKey: edPublicKey } = generateKeyPairSync('ed25519');
const { privateKey: rsaPrivateKey, publicKey: rsaPublicKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
});
const ecJwk = { ...ecPublicKey.export({ format: 'jwk' }), kid: 'ec-key', alg: 'ES256', use: 'sig' };
const edJwk = { ...edPublicKey.export({ format: 'jwk' }), kid: 'ed-key', alg: 'EdDSA', use: 'sig' };
const rsaJwk = { ...rsaPublicKey.export({ format: 'jwk' }), kid: 'rsa-key', alg: 'RS256', use: 'sig' };

const makeEdDsaToken = (payload) => {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const header = encode({ alg: 'EdDSA', typ: 'JWT', kid: 'ed-key' });
  const body = encode(payload);
  const signingInput = `${header}.${body}`;
  const signature = signBytes(null, Buffer.from(signingInput), edPrivateKey).toString('base64url');
  return `${signingInput}.${signature}`;
};

describe('Supabase JWT verification', () => {
  const previousSupabase = { ...config.supabase };
  const originalFetch = global.fetch;

  beforeAll(() => {
    config.supabase.url = 'https://example.supabase.co';
    config.supabase.jwksUrl = `${issuer}/.well-known/jwks.json`;
    config.supabase.jwtSecret = 'test-legacy-supabase-secret';
    global.fetch = jest.fn(async () => ({
      ok: true,
      status: 200,
      headers: { get: () => 'max-age=600' },
      json: async () => ({ keys: [ecJwk, edJwk, rsaJwk] }),
    }));
  });

  afterAll(() => {
    Object.assign(config.supabase, previousSupabase);
    global.fetch = originalFetch;
  });

  const claims = (overrides = {}) => ({
    sub: 'supabase-user-id',
    iss: issuer,
    aud: 'authenticated',
    exp: Math.floor(Date.now() / 1000) + 3600,
    ...overrides,
  });

  it('verifies an ES256 token with the trusted JWKS and reuses the cached keyset', async () => {
    const token = jwt.sign(claims(), ecPrivateKey, {
      algorithm: 'ES256',
      keyid: ecJwk.kid,
    });

    await expect(verifySupabaseToken(token)).resolves.toMatchObject({ sub: 'supabase-user-id' });
    await expect(verifySupabaseToken(token)).resolves.toMatchObject({ sub: 'supabase-user-id' });
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  it('verifies Supabase EdDSA signing keys', async () => {
    const token = makeEdDsaToken(claims());
    await expect(verifySupabaseToken(token)).resolves.toMatchObject({ sub: 'supabase-user-id' });
  });

  it('verifies Supabase RS256 signing keys', async () => {
    const token = jwt.sign(claims(), rsaPrivateKey, {
      algorithm: 'RS256',
      keyid: rsaJwk.kid,
    });
    await expect(verifySupabaseToken(token)).resolves.toMatchObject({ sub: 'supabase-user-id' });
  });

  it('refreshes JWKS when a signing key rotates and the token has an unknown key ID', async () => {
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const rotatedJwk = {
      ...publicKey.export({ format: 'jwk' }),
      kid: 'rotated-key',
      alg: 'ES256',
      use: 'sig',
    };
    global.fetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      headers: { get: () => 'max-age=600' },
      json: async () => ({ keys: [rotatedJwk] }),
    });
    const token = jwt.sign(claims(), privateKey, {
      algorithm: 'ES256',
      keyid: rotatedJwk.kid,
    });

    await expect(verifySupabaseToken(token)).resolves.toMatchObject({ sub: 'supabase-user-id' });
  });

  it('rejects invalid signatures, issuer, audience, and expiration', async () => {
    const wrongKey = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey;
    const badSignature = jwt.sign(claims(), wrongKey, {
      algorithm: 'ES256',
      keyid: ecJwk.kid,
    });
    const wrongIssuer = jwt.sign(claims({ iss: 'https://attacker.example/auth/v1' }), ecPrivateKey, {
      algorithm: 'ES256',
      keyid: ecJwk.kid,
    });
    const wrongAudience = jwt.sign(claims({ aud: 'anon' }), ecPrivateKey, {
      algorithm: 'ES256',
      keyid: ecJwk.kid,
    });
    const expired = jwt.sign(claims({ exp: Math.floor(Date.now() / 1000) - 30 }), ecPrivateKey, {
      algorithm: 'ES256',
      keyid: ecJwk.kid,
    });
    const noExpiry = jwt.sign({
      sub: 'supabase-user-id',
      iss: issuer,
      aud: 'authenticated',
    }, ecPrivateKey, {
      algorithm: 'ES256',
      keyid: ecJwk.kid,
    });

    await expect(verifySupabaseToken(badSignature)).resolves.toBeNull();
    await expect(verifySupabaseToken(wrongIssuer)).resolves.toBeNull();
    await expect(verifySupabaseToken(wrongAudience)).resolves.toBeNull();
    await expect(verifySupabaseToken(expired)).resolves.toBeNull();
    await expect(verifySupabaseToken(noExpiry)).resolves.toBeNull();
  });

  it('retains cryptographic legacy HS256 support while rejecting unpermitted algorithms', async () => {
    const legacy = jwt.sign(claims(), config.supabase.jwtSecret, { algorithm: 'HS256' });
    const unsigned = `${Buffer.from(JSON.stringify({ alg: 'none' })).toString('base64url')}.${Buffer.from(
      JSON.stringify(claims())
    ).toString('base64url')}.`;

    await expect(verifySupabaseToken(legacy)).resolves.toMatchObject({ sub: 'supabase-user-id' });
    await expect(verifySupabaseToken(unsigned)).resolves.toBeNull();
  });
});
