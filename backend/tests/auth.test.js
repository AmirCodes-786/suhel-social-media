import { generateKeyPairSync } from 'crypto';
import request from 'supertest';
import app from '../src/app.js';
import { setupTestDB } from './setup.js';
import config from '../src/config/index.js';
import User from '../src/models/User.js';
import jwt from 'jsonwebtoken';

setupTestDB();

describe('Auth Endpoints', () => {
  const testUser = {
    email: 'test@vibehub.com',
    username: 'testuser',
    password: 'Password123!',
    first_name: 'Test',
    last_name: 'User',
  };

  it('should register a new user successfully', async () => {
    const res = await request(app).post('/api/auth/register').send(testUser);

    expect(res.status).toBe(201);
    expect(res.body).toHaveProperty('token');
    expect(res.body).toHaveProperty('user');
    expect(res.body.user.username).toBe(testUser.username);
    expect(res.body.user.email).toBe(testUser.email);
    expect(res.body.user.profile).toBeDefined();
  });

  it('should reject registration with duplicate email or username', async () => {
    await request(app).post('/api/auth/register').send(testUser);

    const duplicateEmailRes = await request(app).post('/api/auth/register').send({
      ...testUser,
      username: 'otheruser',
    });
    expect(duplicateEmailRes.status).toBe(400);

    const duplicateUserRes = await request(app).post('/api/auth/register').send({
      ...testUser,
      email: 'other@vibehub.com',
    });
    expect(duplicateUserRes.status).toBe(400);
  });

  it('should login an existing user with correct password', async () => {
    await request(app).post('/api/auth/register').send(testUser);

    const res = await request(app).post('/api/auth/login').send({
      email: testUser.email,
      password: testUser.password,
    });

    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty('token');
    expect(res.body.user.username).toBe(testUser.username);
  });

  it('should reject login with wrong password', async () => {
    await request(app).post('/api/auth/register').send(testUser);

    const res = await request(app).post('/api/auth/login').send({
      email: testUser.email,
      password: 'WrongPassword!',
    });

    expect(res.status).toBe(400);
    expect(res.body).toHaveProperty('error');
  });

  it('should return current user at /api/auth/me with valid Bearer token', async () => {
    const regRes = await request(app).post('/api/auth/register').send(testUser);
    const token = regRes.body.token;

    const res = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body.username).toBe(testUser.username);
    expect(res.body.email).toBe(testUser.email);
  });

  it('should reject unauthenticated request to /api/auth/me', async () => {
    const res = await request(app).get('/api/auth/me');
    expect(res.status).toBe(401);
  });

  it('should reject /api/auth/google with raw unverified email or forged credential', async () => {
    const rawEmailRes = await request(app)
      .post('/api/auth/google')
      .send({ email: 'victim@vibehub.com', name: 'Attacker' });
    expect(rawEmailRes.status).toBe(401);

    const forgedCredRes = await request(app)
      .post('/api/auth/google')
      .send({ credential: 'eyJhbGciOiJub25lIn0.eyJlbWFpbCI6InZpY3RpbUB2aWJlaHViLmNvbSJ9.' });
    expect(forgedCredRes.status).toBe(401);
  });

  it('should restore an existing native account from a verified Supabase token without duplicating it', async () => {
    const registration = await request(app).post('/api/auth/register').send(testUser);
    const existingId = registration.body.user.id;
    const issuer = 'https://auth-test.supabase.co/auth/v1';
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const jwk = {
      ...publicKey.export({ format: 'jwk' }),
      kid: 'auth-test-key',
      alg: 'ES256',
      use: 'sig',
    };
    const token = jwt.sign({
      sub: 'supabase-user-id',
      email: testUser.email,
      email_verified: true,
      app_metadata: { provider: 'email' },
      user_metadata: { user_name: testUser.username },
      iss: issuer,
      aud: 'authenticated',
    }, privateKey, {
      algorithm: 'ES256',
      keyid: jwk.kid,
      expiresIn: '1h',
    });
    const previousUrl = config.supabase.url;
    const previousJwksUrl = config.supabase.jwksUrl;
    const previousFetch = global.fetch;
    config.supabase.url = 'https://auth-test.supabase.co';
    config.supabase.jwksUrl = `${issuer}/.well-known/jwks.json`;
    global.fetch = async () => ({
      ok: true,
      status: 200,
      headers: { get: () => 'max-age=600' },
      json: async () => ({ keys: [jwk] }),
    });

    try {
      const response = await request(app)
        .get('/api/users/me/')
        .set('Authorization', `Bearer ${token}`);

      expect(response.status).toBe(200);
      expect(response.body.id).toBe(existingId);
      expect(await User.countDocuments({ email: testUser.email })).toBe(1);
    } finally {
      config.supabase.url = previousUrl;
      config.supabase.jwksUrl = previousJwksUrl;
      global.fetch = previousFetch;
    }
  });

  it('should accept a verified asymmetric Supabase credential for Google login', async () => {
    const issuer = 'https://google-test.supabase.co/auth/v1';
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const jwk = {
      ...publicKey.export({ format: 'jwk' }),
      kid: 'google-test-key',
      alg: 'ES256',
      use: 'sig',
    };
    const credential = jwt.sign({
      sub: 'google-supabase-user',
      email: 'google-user@vibehub.com',
      email_verified: true,
      app_metadata: { provider: 'google' },
      user_metadata: { full_name: 'Google User' },
      iss: issuer,
      aud: 'authenticated',
    }, privateKey, {
      algorithm: 'ES256',
      keyid: jwk.kid,
      expiresIn: '1h',
    });
    const previousUrl = config.supabase.url;
    const previousJwksUrl = config.supabase.jwksUrl;
    const previousFetch = global.fetch;
    config.supabase.url = 'https://google-test.supabase.co';
    config.supabase.jwksUrl = `${issuer}/.well-known/jwks.json`;
    global.fetch = async () => ({
      ok: true,
      status: 200,
      headers: { get: () => 'max-age=600' },
      json: async () => ({ keys: [jwk] }),
    });

    try {
      const response = await request(app)
        .post('/api/auth/google')
        .send({ credential });

      expect(response.status).toBe(200);
      expect(response.body.user.email).toBe('google-user@vibehub.com');
      expect(response.body.token).toBeTruthy();
    } finally {
      config.supabase.url = previousUrl;
      config.supabase.jwksUrl = previousJwksUrl;
      global.fetch = previousFetch;
    }
  });
});
