import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { GoneException, BadRequestException } from '@nestjs/common';
import { MagicLinksService } from './magic-links.service';
import { KeyValueStore } from '../../common/kv/key-value.store';

const SECRET = 'test-magic-link-secret-at-least-32-chars-long';

describe('MagicLinksService', () => {
  let service: MagicLinksService;
  let store: Map<string, string>;

  const mockConfig = {
    get: jest.fn((key: string) => (key === 'MAGIC_LINK_SECRET' ? SECRET : undefined)),
  };

  // A tiny in-memory KeyValueStore stand-in.
  const mockKv: KeyValueStore = {
    set: jest.fn(async (key: string, value: string) => {
      store.set(key, value);
    }),
    get: jest.fn(async (key: string) => store.get(key) ?? null),
    delete: jest.fn(async (key: string) => {
      store.delete(key);
    }),
    has: jest.fn(async (key: string) => store.has(key)),
  };

  beforeEach(async () => {
    store = new Map();
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        MagicLinksService,
        { provide: ConfigService, useValue: mockConfig },
        { provide: KeyValueStore, useValue: mockKv },
      ],
    }).compile();
    service = module.get<MagicLinksService>(MagicLinksService);
  });

  afterEach(() => jest.clearAllMocks());

  describe('generateToken / verifyToken', () => {
    it('round-trips the exact payload { userId, pulseId, expiresAt } and nothing else', () => {
      const token = service.generateToken('user-1', 'pulse-1');
      const payload = service.verifyToken(token);

      expect(payload.userId).toBe('user-1');
      expect(payload.pulseId).toBe('pulse-1');
      expect(typeof payload.expiresAt).toBe('number');
      expect(Object.keys(payload).sort()).toEqual(['expiresAt', 'pulseId', 'userId']);
    });

    it('sets expiry ~24h in the future', () => {
      const before = Date.now();
      const token = service.generateToken('user-1', 'pulse-1');
      const { expiresAt } = service.verifyToken(token);
      const day = 24 * 60 * 60 * 1000;
      expect(expiresAt).toBeGreaterThanOrEqual(before + day - 1000);
      expect(expiresAt).toBeLessThanOrEqual(Date.now() + day + 1000);
    });

    it('throws MAGIC_LINK_INVALID on a tampered signature', () => {
      const token = service.generateToken('user-1', 'pulse-1');
      const [payload] = token.split('.');
      const tampered = `${payload}.deadbeef`;
      try {
        service.verifyToken(tampered);
        fail('expected throw');
      } catch (err) {
        expect(err).toBeInstanceOf(BadRequestException);
        expect((err as BadRequestException).getResponse()).toMatchObject({
          errorCode: 'MAGIC_LINK_INVALID',
        });
      }
    });

    it('throws MAGIC_LINK_INVALID on a tampered payload (signature no longer matches)', () => {
      const token = service.generateToken('user-1', 'pulse-1');
      const [, sig] = token.split('.');
      const forged = Buffer.from(
        JSON.stringify({ userId: 'attacker', pulseId: 'pulse-1', expiresAt: Date.now() + 1000 }),
      ).toString('base64url');
      expect(() => service.verifyToken(`${forged}.${sig}`)).toThrow(BadRequestException);
    });

    it('throws MAGIC_LINK_INVALID on a malformed token', () => {
      expect(() => service.verifyToken('not-a-token')).toThrow(BadRequestException);
    });

    it('throws MAGIC_LINK_EXPIRED once past expiresAt', () => {
      const realNow = Date.now();
      const token = service.generateToken('user-1', 'pulse-1');
      // Jump 25h into the future.
      jest.spyOn(Date, 'now').mockReturnValue(realNow + 25 * 60 * 60 * 1000);
      try {
        service.verifyToken(token);
        fail('expected throw');
      } catch (err) {
        expect(err).toBeInstanceOf(GoneException);
        expect((err as GoneException).getResponse()).toMatchObject({
          errorCode: 'MAGIC_LINK_EXPIRED',
        });
      }
    });
  });

  describe('single-use enforcement', () => {
    it('isUsed is false before markUsed and true after', async () => {
      const token = service.generateToken('user-1', 'pulse-1');
      expect(await service.isUsed(token)).toBe(false);
      await service.markUsed(token);
      expect(await service.isUsed(token)).toBe(true);
    });

    it('marks the token under the magic: KV key with a 24h ttl', async () => {
      const token = service.generateToken('user-1', 'pulse-1');
      await service.markUsed(token);
      expect(mockKv.set).toHaveBeenCalledWith(`magic:${token}`, '1', 24 * 60 * 60);
    });
  });
});
