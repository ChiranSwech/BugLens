import { createHash, randomBytes } from 'crypto';
import { query, withTransaction } from '../db/pool.js';

const REFRESH_TOKEN_BYTES = 48; // 384-bit token
const REFRESH_TOKEN_TTL_DAYS = 30;

/** Generate a cryptographically secure refresh token and store its hash. */
export async function issueRefreshToken(userId: string): Promise<string> {
  const token = randomBytes(REFRESH_TOKEN_BYTES).toString('base64url');
  const hash = hashToken(token);
  const expiresAt = new Date(Date.now() + REFRESH_TOKEN_TTL_DAYS * 86_400_000);

  await query(
    'INSERT INTO refresh_tokens (user_id, token_hash, expires_at) VALUES ($1, $2, $3)',
    [userId, hash, expiresAt]
  );

  return token;
}

/**
 * Atomically validate and rotate a refresh token.
 * Single-use: a revoked token cannot be replayed, and reuse revokes the user's active tokens.
 */
export async function rotateRefreshToken(
  incomingToken: string
): Promise<{ userId: string; newToken: string } | null> {
  if (!incomingToken) return null;
  const hash = hashToken(incomingToken);

  return withTransaction(async (client) => {
    const revoked = await client.query<{ user_id: string }>(
      `UPDATE refresh_tokens
       SET revoked_at = now()
       WHERE token_hash = $1
         AND revoked_at IS NULL
         AND expires_at > now()
       RETURNING user_id`,
      [hash]
    );

    if (!revoked.rowCount) {
      // Detect reuse of an already-revoked token and revoke the entire session family.
      const reused = await client.query<{ user_id: string; revoked_at: string | null }>(
        `SELECT user_id, revoked_at FROM refresh_tokens WHERE token_hash = $1`,
        [hash]
      );
      if (reused.rowCount && reused.rows[0]?.revoked_at) {
        await client.query(
          'UPDATE refresh_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL',
          [reused.rows[0].user_id]
        );
      }
      return null;
    }

    const userId = revoked.rows[0]!.user_id;
    const newToken = randomBytes(REFRESH_TOKEN_BYTES).toString('base64url');
    const newHash = hashToken(newToken);
    const expiresAt = new Date(Date.now() + REFRESH_TOKEN_TTL_DAYS * 86_400_000);

    await client.query(
      'INSERT INTO refresh_tokens (user_id, token_hash, expires_at) VALUES ($1, $2, $3)',
      [userId, newHash, expiresAt]
    );

    return { userId, newToken };
  });
}

/** Revoke all refresh tokens associated with the given raw token without issuing a new one. */
export async function revokeTokenSession(incomingToken: string): Promise<boolean> {
  if (!incomingToken) return false;
  const hash = hashToken(incomingToken);
  const found = await query<{ user_id: string }>(
    'SELECT user_id FROM refresh_tokens WHERE token_hash = $1',
    [hash]
  );
  if (!found.rowCount) return false;
  await revokeAllTokens(found.rows[0]!.user_id);
  return true;
}

/** Revoke all refresh tokens for a user (logout everywhere). */
export async function revokeAllTokens(userId: string): Promise<void> {
  await query(
    'UPDATE refresh_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL',
    [userId]
  );
}

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}
