import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ConfigService } from '@nestjs/config';
import { BadRequestException, GoneException } from '@nestjs/common';
import * as crypto from 'crypto';
import { PulsesService } from './pulses.service';
import { Pulse } from './entities/pulse.entity';
import { PulseAssignment } from './entities/pulse-assignment.entity';
import { PulseResponseRepository } from './pulse-response.repository';
import { MagicLinksService } from './magic-links/magic-links.service';
import { LoggerService } from '../common/logger/logger.service';

describe('PulsesService', () => {
  let service: PulsesService;

  const mockPulseRepo = {
    create: jest.fn((x) => x),
    save: jest.fn((x) => Promise.resolve({ id: 'pulse-1', ...x })),
    find: jest.fn(),
    findOne: jest.fn(),
    update: jest.fn(),
  };
  const mockAssignmentRepo = {
    create: jest.fn((x) => x),
    save: jest.fn((x) => Promise.resolve({ id: 'assignment-1', ...x })),
    update: jest.fn(),
  };
  const mockPulseResponseRepo = { recordResponse: jest.fn() };
  const mockMagicLinks = {
    generateToken: jest.fn(() => 'tok'),
    verifyToken: jest.fn(),
    markUsed: jest.fn(),
    isUsed: jest.fn(),
  };
  const mockEventEmitter = { emit: jest.fn() };
  const mockConfig = { get: jest.fn(() => 'https://app.example.com') };
  const mockLogger = { log: jest.fn(), error: jest.fn(), warn: jest.fn(), debug: jest.fn() };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PulsesService,
        { provide: getRepositoryToken(Pulse), useValue: mockPulseRepo },
        { provide: getRepositoryToken(PulseAssignment), useValue: mockAssignmentRepo },
        { provide: PulseResponseRepository, useValue: mockPulseResponseRepo },
        { provide: MagicLinksService, useValue: mockMagicLinks },
        { provide: EventEmitter2, useValue: mockEventEmitter },
        { provide: ConfigService, useValue: mockConfig },
        { provide: LoggerService, useValue: mockLogger },
      ],
    }).compile();

    service = module.get<PulsesService>(PulsesService);
    jest.clearAllMocks();
    // Default happy-path token verification.
    mockMagicLinks.verifyToken.mockReturnValue({
      userId: 'user-1',
      pulseId: 'pulse-1',
      expiresAt: Date.now() + 1000,
    });
    mockMagicLinks.isUsed.mockResolvedValue(false);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  // --- send -------------------------------------------------------------
  describe('send', () => {
    it('transitions draft -> active and emits pulse.submitted', async () => {
      mockPulseRepo.findOne.mockResolvedValue({
        id: 'pulse-1',
        status: 'draft',
        createdById: 'user-1',
        teamId: 'team-1',
      });

      const result = await service.send('pulse-1', 'user-1', ['assignee-1']);

      expect(mockPulseRepo.update).toHaveBeenCalledWith('pulse-1', { status: 'active' });
      expect(mockEventEmitter.emit).toHaveBeenCalledWith(
        'pulse.submitted',
        expect.objectContaining({ pulseId: 'pulse-1', teamId: 'team-1' }),
      );
      expect(result.magicLinks).toHaveLength(1);
      expect(result.magicLinks[0].url).toContain('/respond/');
    });

    it('defaults the assignee to the creator when none provided', async () => {
      mockPulseRepo.findOne.mockResolvedValue({
        id: 'pulse-1',
        status: 'draft',
        createdById: 'user-1',
        teamId: 'team-1',
      });
      const result = await service.send('pulse-1', 'user-1');
      expect(result.magicLinks[0].userId).toBe('user-1');
    });

    it('throws PULSE_INVALID_STATUS_TRANSITION when not in draft', async () => {
      mockPulseRepo.findOne.mockResolvedValue({
        id: 'pulse-1',
        status: 'active',
        createdById: 'user-1',
      });
      await expect(service.send('pulse-1', 'user-1')).rejects.toMatchObject({
        response: { errorCode: 'PULSE_INVALID_STATUS_TRANSITION' },
      });
    });

    it('never logs the raw token', async () => {
      mockPulseRepo.findOne.mockResolvedValue({
        id: 'pulse-1',
        status: 'draft',
        createdById: 'user-1',
        teamId: 'team-1',
      });
      await service.send('pulse-1', 'user-1', ['assignee-1']);
      const loggedText = mockLogger.log.mock.calls.map((c) => c.join(' ')).join('\n');
      expect(loggedText).not.toContain('tok');
      expect(loggedText).toContain('assignment-1');
    });
  });

  // --- getResponseContext ----------------------------------------------
  describe('getResponseContext', () => {
    it('returns question context for an active pulse', async () => {
      mockPulseRepo.findOne.mockResolvedValue({
        id: 'pulse-1',
        status: 'active',
        question: 'How are you?',
        responseType: 'emoji',
        title: 'Weekly check-in',
      });
      const ctx = await service.getResponseContext('tok');
      expect(ctx).toEqual({
        question: 'How are you?',
        responseType: 'emoji',
        pulseTitle: 'Weekly check-in',
      });
    });

    it('rejects an already-used token with MAGIC_LINK_ALREADY_USED', async () => {
      mockMagicLinks.isUsed.mockResolvedValue(true);
      await expect(service.getResponseContext('tok')).rejects.toBeInstanceOf(GoneException);
      await expect(service.getResponseContext('tok')).rejects.toMatchObject({
        response: { errorCode: 'MAGIC_LINK_ALREADY_USED' },
      });
    });

    it('propagates MAGIC_LINK_EXPIRED from verifyToken', async () => {
      mockMagicLinks.verifyToken.mockImplementation(() => {
        throw new GoneException({ message: 'expired', errorCode: 'MAGIC_LINK_EXPIRED' });
      });
      await expect(service.getResponseContext('tok')).rejects.toMatchObject({
        response: { errorCode: 'MAGIC_LINK_EXPIRED' },
      });
    });

    it('treats a non-active pulse as an invalid link', async () => {
      mockPulseRepo.findOne.mockResolvedValue({ id: 'pulse-1', status: 'closed' });
      await expect(service.getResponseContext('tok')).rejects.toMatchObject({
        response: { errorCode: 'MAGIC_LINK_INVALID' },
      });
    });
  });

  // --- recordResponse ---------------------------------------------------
  describe('recordResponse', () => {
    function activePulse(responseType: string) {
      mockPulseRepo.findOne.mockResolvedValue({
        id: 'pulse-1',
        status: 'active',
        question: 'q',
        responseType,
        title: 't',
      });
    }

    it('records a scale response, burns the token, marks assignment responded', async () => {
      activePulse('scale');
      await service.recordResponse('tok', 7);
      expect(mockPulseResponseRepo.recordResponse).toHaveBeenCalledWith(
        expect.objectContaining({ pulseId: 'pulse-1', userId: 'user-1', scaleResponse: 7 }),
      );
      expect(mockMagicLinks.markUsed).toHaveBeenCalledWith('tok');
      expect(mockAssignmentRepo.update).toHaveBeenCalledWith(
        { pulseId: 'pulse-1', userId: 'user-1' },
        { responded: true },
      );
    });

    it('records an emoji response mapped to emojiResponse', async () => {
      activePulse('emoji');
      await service.recordResponse('tok', 'very_good');
      expect(mockPulseResponseRepo.recordResponse).toHaveBeenCalledWith(
        expect.objectContaining({ emojiResponse: 'very_good' }),
      );
    });

    it('records a text response mapped to textResponse', async () => {
      activePulse('text');
      await service.recordResponse('tok', 'feeling good');
      expect(mockPulseResponseRepo.recordResponse).toHaveBeenCalledWith(
        expect.objectContaining({ textResponse: 'feeling good' }),
      );
    });

    it('rejects a scale value out of range with PULSE_INVALID_RESPONSE_VALUE', async () => {
      activePulse('scale');
      await expect(service.recordResponse('tok', 99)).rejects.toMatchObject({
        response: { errorCode: 'PULSE_INVALID_RESPONSE_VALUE' },
      });
      expect(mockPulseResponseRepo.recordResponse).not.toHaveBeenCalled();
    });

    it('rejects a string value for a scale pulse (type mismatch)', async () => {
      activePulse('scale');
      await expect(service.recordResponse('tok', 'good')).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });

    it('rejects an unknown emoji value', async () => {
      activePulse('emoji');
      await expect(service.recordResponse('tok', 'ecstatic')).rejects.toMatchObject({
        response: { errorCode: 'PULSE_INVALID_RESPONSE_VALUE' },
      });
    });

    it('rejects an already-used token before writing anything', async () => {
      activePulse('scale');
      mockMagicLinks.isUsed.mockResolvedValue(true);
      await expect(service.recordResponse('tok', 5)).rejects.toMatchObject({
        response: { errorCode: 'MAGIC_LINK_ALREADY_USED' },
      });
      expect(mockPulseResponseRepo.recordResponse).not.toHaveBeenCalled();
    });
  });
});

// The Anonymization Contract lives in PulseResponseRepository — verify the raw
// userId is never persisted (only a one-way hash is written).
describe('PulseResponseRepository anonymization', () => {
  it('persists a userIdHash and never the raw userId', async () => {
    const saved: any[] = [];
    const innerRepo: any = {
      create: (x: any) => x,
      save: (x: any) => {
        saved.push(x);
        return Promise.resolve(x);
      },
    };
    const { PulseResponseRepository: Repo } = await import('./pulse-response.repository');
    const repo = new Repo(innerRepo);

    await repo.recordResponse({ pulseId: 'pulse-1', userId: 'user-1', scaleResponse: 5 });

    const row = saved[0];
    expect(row.userIdHash).toBe(crypto.createHash('sha256').update('user-1').digest('hex'));
    expect(row.userIdHash).not.toBe('user-1');
    // Raw userId must never appear anywhere on the persisted row.
    expect(JSON.stringify(row)).not.toContain('user-1');
    expect(row).not.toHaveProperty('userId');
  });
});
