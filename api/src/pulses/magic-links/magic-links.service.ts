import { Injectable, BadRequestException, GoneException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { KeyValueStore } from '../../common/kv/key-value.store';
import * as crypto from 'crypto';

// The exact token payload — no other fields (see pulses/CLAUDE.md).
export interface MagicLinkPayload {
  userId: string;
  pulseId: string;
  expiresAt: number; // epoch millis
}

// 24 hours in milliseconds — magic links live for one day.
const TOKEN_TTL_MS = 24 * 60 * 60 * 1000;
// KV single-use marker TTL in seconds (matches the token lifetime).
const USED_TTL_SECONDS = 24 * 60 * 60;

// WHY HMAC INSTEAD OF JWT: Magic links are single-use tokens for unauthenticated
// access. HMAC-SHA256 is simpler (no library needed), compact, and the signature
// verification is a direct compute (not a key lookup). JWT would work too but adds
// unnecessary overhead for this use case.
@Injectable()
export class MagicLinksService {
  // `kv` is the single-use token store — in-memory by default (no Redis needed),
  // or Redis when REDIS_URL is set. Use kv.set/has/delete; never import Redis here.
  constructor(
    private readonly config: ConfigService,
    private readonly kv: KeyValueStore,
  ) {}

  // Generate an HMAC-signed token: base64url(payload) + '.' + base64url(HMAC).
  // Payload is EXACTLY { userId, pulseId, expiresAt } — no other fields.
  generateToken(userId: string, pulseId: string): string {
    const payload: MagicLinkPayload = {
      userId,
      pulseId,
      expiresAt: Date.now() + TOKEN_TTL_MS,
    };
    const encodedPayload = this.encodePayload(payload);
    const signature = this.sign(encodedPayload);
    return `${encodedPayload}.${signature}`;
  }

  // Verify signature + expiry. Returns the payload if valid.
  // Throws BadRequestException(MAGIC_LINK_INVALID) on a malformed/tampered token
  // and GoneException(MAGIC_LINK_EXPIRED) once past expiresAt.
  // Single-use enforcement is separate — see isUsed()/markUsed().
  verifyToken(token: string): MagicLinkPayload {
    const parts = token.split('.');
    if (parts.length !== 2 || !parts[0] || !parts[1]) {
      throw this.invalid();
    }
    const [encodedPayload, signature] = parts;

    const expectedSignature = this.sign(encodedPayload);
    if (!this.timingSafeEqual(signature, expectedSignature)) {
      throw this.invalid();
    }

    let payload: MagicLinkPayload;
    try {
      payload = JSON.parse(
        Buffer.from(encodedPayload, 'base64url').toString('utf8'),
      ) as MagicLinkPayload;
    } catch {
      throw this.invalid();
    }

    if (
      typeof payload?.userId !== 'string' ||
      typeof payload?.pulseId !== 'string' ||
      typeof payload?.expiresAt !== 'number'
    ) {
      throw this.invalid();
    }

    if (Date.now() > payload.expiresAt) {
      throw new GoneException({
        message: 'This magic link has expired.',
        errorCode: 'MAGIC_LINK_EXPIRED',
      });
    }

    return payload;
  }

  // Mark a token as spent so it can never be redeemed twice (single-use).
  async markUsed(token: string): Promise<void> {
    await this.kv.set(this.usedKey(token), '1', USED_TTL_SECONDS);
  }

  // True once the token has been redeemed.
  async isUsed(token: string): Promise<boolean> {
    return this.kv.has(this.usedKey(token));
  }

  private usedKey(token: string): string {
    return `magic:${token}`;
  }

  private encodePayload(payload: MagicLinkPayload): string {
    return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  }

  private sign(encodedPayload: string): string {
    const secret = this.config.get<string>('MAGIC_LINK_SECRET') as string;
    return crypto
      .createHmac('sha256', secret)
      .update(encodedPayload)
      .digest('base64url');
  }

  // Constant-time comparison to avoid leaking signature bytes via timing.
  private timingSafeEqual(a: string, b: string): boolean {
    const aBuf = Buffer.from(a);
    const bBuf = Buffer.from(b);
    if (aBuf.length !== bBuf.length) return false;
    return crypto.timingSafeEqual(aBuf, bBuf);
  }

  private invalid(): BadRequestException {
    return new BadRequestException({
      message: 'This magic link is invalid.',
      errorCode: 'MAGIC_LINK_INVALID',
    });
  }
}
