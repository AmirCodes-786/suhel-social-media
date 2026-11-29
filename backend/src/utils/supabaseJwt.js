import { createPublicKey, verify as verifySignature } from 'crypto';
import jwt from 'jsonwebtoken';
import config from '../config/index.js';

const DEFAULT_JWKS_CACHE_MS = 10 * 60 * 1000;
const MAX_JWKS_CACHE_MS = 60 * 60 * 1000;
const CLOCK_TOLERANCE_SECONDS = 5;

let cachedJwks = null;
let cacheExpiresAt = 0;
let jwksRequest = null;
let jwksRetryAfter = 0;

const getIssuer = () => {
  if (!config.supabase.url) return null;

  try {
    const url = new URL(config.supabase.url);
    if (
      (config.isProduction && url.protocol !== 'https:') ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    ) {
      return null;
    }

    const basePath = url.pathname.replace(/\/+$/, '').replace(/\/auth\/v1$/, '');
    return `${url.origin}${basePath}/auth/v1`;
  } catch {
    return null;
  }
};

const getJwksUrl = () => {
  if (config.supabase.jwksUrl) {
    try {
      const url = new URL(config.supabase.jwksUrl);
      if (
        (config.isProduction && url.protocol !== 'https:') ||
        url.username ||
        url.password ||
        url.search ||
        url.hash
      ) return null;
      return url.toString();
    } catch {
      return null;
    }
  }
  const issuer = getIssuer();
  return issuer ? `${issuer}/.well-known/jwks.json` : null;
};

const diagnostic = (reason) => {
  console.warn(`[Auth] Supabase JWT verification failed: ${reason}`);
};

const issuerConfigurationError = () =>
  config.supabase.url
    ? 'SUPABASE_URL is invalid or must use HTTPS in production'
    : 'SUPABASE_URL is required to validate the JWT issuer';

const fetchJwks = async (forceRefresh = false) => {
  if (!forceRefresh && cachedJwks && Date.now() < cacheExpiresAt) {
    return cachedJwks;
  }
  if (jwksRequest) return jwksRequest;
  if (Date.now() < jwksRetryAfter) return null;

  const jwksUrl = getJwksUrl();
  if (!jwksUrl) {
    diagnostic('SUPABASE_URL or SUPABASE_JWKS_URL is not configured');
    return null;
  }

  jwksRequest = (async () => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    try {
      const response = await fetch(jwksUrl, {
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });
      if (!response.ok) {
        diagnostic(`JWKS endpoint returned HTTP ${response.status}`);
        jwksRetryAfter = Date.now() + 5000;
        return null;
      }

      const body = await response.json();
      if (!Array.isArray(body?.keys)) {
        diagnostic('JWKS response did not contain a keys array');
        jwksRetryAfter = Date.now() + 5000;
        return null;
      }

      const maxAge = response.headers.get('cache-control')?.match(/max-age=(\d+)/i);
      const cacheMs = maxAge
        ? Math.min(Number(maxAge[1]) * 1000, MAX_JWKS_CACHE_MS)
        : DEFAULT_JWKS_CACHE_MS;
      cachedJwks = body.keys;
      cacheExpiresAt = Date.now() + cacheMs;
      jwksRetryAfter = 0;
      return cachedJwks;
    } catch (error) {
      diagnostic(error.name === 'AbortError' ? 'JWKS request timed out' : 'JWKS request failed');
      jwksRetryAfter = Date.now() + 5000;
      return null;
    } finally {
      clearTimeout(timeout);
      jwksRequest = null;
    }
  })();

  return jwksRequest;
};

const keyMatchesAlgorithm = (key, algorithm) => {
  if (key.use && key.use !== 'sig') return false;
  if (key.key_ops && !key.key_ops.includes('verify')) return false;
  if (key.alg && key.alg !== algorithm) return false;
  if (algorithm === 'RS256') return key.kty === 'RSA';
  if (algorithm === 'ES256') return key.kty === 'EC' && key.crv === 'P-256';
  if (algorithm === 'EdDSA') return key.kty === 'OKP' && ['Ed25519', 'Ed448'].includes(key.crv);
  return false;
};

const verifyEdDsa = (token, publicKey) => {
  const [encodedHeader, encodedPayload, encodedSignature] = token.split('.');
  const signingInput = Buffer.from(`${encodedHeader}.${encodedPayload}`);
  const signature = Buffer.from(encodedSignature, 'base64url');
  return verifySignature(null, signingInput, publicKey, signature);
};

const validateClaims = (payload) => {
  const issuer = getIssuer();
  if (!issuer) {
    diagnostic(issuerConfigurationError());
    return false;
  }
  if (payload.iss !== issuer) {
    diagnostic('issuer mismatch');
    return false;
  }

  const audiences = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!audiences.includes('authenticated')) {
    diagnostic('audience is not authenticated');
    return false;
  }

  const now = Math.floor(Date.now() / 1000);
  if (!Number.isFinite(payload.exp) || payload.exp <= now - CLOCK_TOLERANCE_SECONDS) {
    diagnostic('token is expired or has no expiration claim');
    return false;
  }
  if (payload.nbf !== undefined &&
      (!Number.isFinite(payload.nbf) || payload.nbf > now + CLOCK_TOLERANCE_SECONDS)) {
    diagnostic('token is not active yet');
    return false;
  }
  if (typeof payload.sub !== 'string' || !payload.sub) {
    diagnostic('subject claim is missing');
    return false;
  }
  return true;
};

/**
 * Verify Supabase access tokens using the configured legacy secret or the
 * project's published signing keys. No unverified token payload is returned.
 */
export const verifySupabaseToken = async (token) => {
  if (typeof token !== 'string') {
    diagnostic('token is missing or malformed');
    return null;
  }

  const parts = token.split('.');
  if (parts.length !== 3) {
    diagnostic('token is malformed');
    return null;
  }

  let header;
  try {
    header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
  } catch {
    diagnostic('token header is malformed');
    return null;
  }

  const algorithm = header?.alg;
  if (!['HS256', 'RS256', 'ES256', 'EdDSA'].includes(algorithm)) {
    diagnostic('token uses a disallowed signing algorithm');
    return null;
  }

  const issuer = getIssuer();
  if (!issuer) {
    diagnostic(issuerConfigurationError());
    return null;
  }

  try {
    let payload;
    if (algorithm === 'HS256') {
      if (!config.supabase.jwtSecret) {
        diagnostic('HS256 token received but SUPABASE_JWT_SECRET is not configured');
        return null;
      }
      payload = jwt.verify(token, config.supabase.jwtSecret, {
        algorithms: ['HS256'],
        issuer,
        audience: 'authenticated',
        clockTolerance: CLOCK_TOLERANCE_SECONDS,
      });
    } else if (['RS256', 'ES256', 'EdDSA'].includes(algorithm)) {
      if (typeof header.kid !== 'string' || !header.kid) {
        diagnostic('asymmetric token has no key ID');
        return null;
      }

      let keys = await fetchJwks();
      let jwk = keys?.find((key) => key.kid === header.kid && keyMatchesAlgorithm(key, algorithm));
      if (!jwk && keys) {
        keys = await fetchJwks(true);
        jwk = keys?.find((key) => key.kid === header.kid && keyMatchesAlgorithm(key, algorithm));
      }
      if (!jwk) {
        diagnostic('no trusted JWKS key matches the token key ID and algorithm');
        return null;
      }

      const publicKey = createPublicKey({ key: jwk, format: 'jwk' });
      if (algorithm === 'EdDSA') {
        if (!verifyEdDsa(token, publicKey)) {
          diagnostic('signature verification failed');
          return null;
        }
        payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
      } else {
        payload = jwt.verify(token, publicKey, {
          algorithms: [algorithm],
          issuer,
          audience: 'authenticated',
          clockTolerance: CLOCK_TOLERANCE_SECONDS,
        });
      }
    }

    if (!payload || typeof payload !== 'object' || !validateClaims(payload)) {
      return null;
    }
    return payload;
  } catch (error) {
    const reason = error.name === 'TokenExpiredError'
      ? 'token is expired'
      : error.name === 'JsonWebTokenError'
        ? error.message
        : 'cryptographic verification failed';
    diagnostic(reason);
    return null;
  }
};

export default verifySupabaseToken;
