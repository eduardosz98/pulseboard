import {
  Injectable,
  BadRequestException,
  NotFoundException,
  ForbiddenException,
  GoneException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ConfigService } from '@nestjs/config';
import { Pulse, ResponseType } from './entities/pulse.entity';
import { PulseAssignment } from './entities/pulse-assignment.entity';
import { MagicLinksService } from './magic-links/magic-links.service';
import { PulseResponseRepository } from './pulse-response.repository';
import { LoggerService } from '../common/logger/logger.service';

// The 5 emoji values the frontend sends for emoji pulses.
const EMOJI_VALUES = ['very_bad', 'bad', 'neutral', 'good', 'very_good'] as const;
// Scale pulses use a 1-10 rating (matches the response form).
const SCALE_MIN = 1;
const SCALE_MAX = 10;
// Text responses are capped to match the frontend textarea limit.
const TEXT_MAX_LENGTH = 500;

export interface ResponseContext {
  question: string;
  responseType: ResponseType;
  pulseTitle?: string;
}

export interface GeneratedMagicLink {
  assignmentId: string;
  userId: string;
  token: string;
  url: string;
}

@Injectable()
export class PulsesService {
  constructor(
    @InjectRepository(Pulse)
    private readonly pulseRepo: Repository<Pulse>,
    @InjectRepository(PulseAssignment)
    private readonly assignmentRepo: Repository<PulseAssignment>,
    private readonly pulseResponseRepo: PulseResponseRepository,
    private readonly magicLinks: MagicLinksService,
    private readonly eventEmitter: EventEmitter2,
    private readonly config: ConfigService,
    private readonly logger: LoggerService,
  ) {}

  // --- Issue #5: create / read -------------------------------------------

  async create(data: {
    title: string;
    question: string;
    responseType: string;
    teamId: string;
    createdById: string;
  }): Promise<Pulse> {
    const pulse = this.pulseRepo.create({
      title: data.title,
      question: data.question,
      responseType: data.responseType as ResponseType,
      teamId: data.teamId,
      createdById: data.createdById,
      status: 'draft',
    });
    return this.pulseRepo.save(pulse);
  }

  async findByCreator(userId: string): Promise<Pulse[]> {
    return this.pulseRepo.find({
      where: { createdById: userId },
      order: { createdAt: 'DESC' },
    });
  }

  // Load a pulse the caller owns, or throw. Used by the GET /pulses/:id route.
  async findOneForCreator(pulseId: string, userId: string): Promise<Pulse> {
    const pulse = await this.pulseRepo.findOne({ where: { id: pulseId } });
    if (!pulse) {
      throw new NotFoundException({
        message: 'Pulse not found.',
        errorCode: 'PULSE_NOT_FOUND',
      });
    }
    if (pulse.createdById !== userId) {
      throw new ForbiddenException({
        message: 'You do not own this pulse.',
        errorCode: 'PULSE_FORBIDDEN',
      });
    }
    return pulse;
  }

  // --- Issue #6: send (transition draft -> active, mint magic links) ------

  // WHY EMIT NOT DIRECT CALL: The notifications module listens to this event.
  // Direct import would create a circular dependency and break module boundaries.
  async send(
    pulseId: string,
    userId: string,
    assigneeUserIds?: string[],
  ): Promise<{ pulseId: string; status: string; magicLinks: GeneratedMagicLink[] }> {
    const pulse = await this.findOneForCreator(pulseId, userId);

    if (pulse.status !== 'draft') {
      throw new BadRequestException({
        message: `Cannot send a pulse in status '${pulse.status}'.`,
        errorCode: 'PULSE_INVALID_STATUS_TRANSITION',
      });
    }

    // MVP: assign to the explicit user list, or fall back to the creator so a
    // solo tester can always mint a token and exercise the response page.
    const assignees =
      assigneeUserIds && assigneeUserIds.length > 0 ? assigneeUserIds : [userId];

    await this.pulseRepo.update(pulseId, { status: 'active' });

    const baseUrl = this.config.get<string>('MAGIC_LINK_BASE_URL') as string;
    const magicLinks: GeneratedMagicLink[] = [];

    for (const assigneeId of assignees) {
      const assignment = await this.assignmentRepo.save(
        this.assignmentRepo.create({ pulseId, userId: assigneeId, responded: false }),
      );
      const token = this.magicLinks.generateToken(assigneeId, pulseId);
      magicLinks.push({
        assignmentId: assignment.id,
        userId: assigneeId,
        token,
        url: `${baseUrl.replace(/\/$/, '')}/respond/${token}`,
      });
      // Logging rule: NEVER log the raw token — only the assignment id.
      this.logger.log(
        `Generated magic link for assignment ${assignment.id} (pulse ${pulseId})`,
        'PulsesService',
      );
    }

    // The notifications module consumes this payload (magicLinks) to send emails.
    this.eventEmitter.emit('pulse.submitted', {
      pulseId,
      teamId: pulse.teamId,
      submittedAt: new Date(),
      magicLinks: magicLinks.map((m) => ({ userId: m.userId, token: m.token })),
    });

    return { pulseId, status: 'active', magicLinks };
  }

  // --- Issue #6: respond (public, magic-link authenticated) --------------

  // Verify the token, ensure the pulse is open, and return the question context.
  async getResponseContext(token: string): Promise<ResponseContext> {
    const { pulse } = await this.resolveActivePulse(token);
    return {
      question: pulse.question,
      responseType: pulse.responseType,
      pulseTitle: pulse.title,
    };
  }

  // Record an anonymized response, then burn the token (single-use) and mark the
  // matching assignment as responded.
  async recordResponse(token: string, value: number | string): Promise<void> {
    const { payload, pulse } = await this.resolveActivePulse(token);

    const mapped = this.mapValueToColumn(pulse.responseType, value);

    // The repository hashes payload.userId — the raw id is never persisted.
    await this.pulseResponseRepo.recordResponse({
      pulseId: pulse.id,
      userId: payload.userId,
      ...mapped,
    });

    await this.magicLinks.markUsed(token);
    await this.assignmentRepo.update(
      { pulseId: pulse.id, userId: payload.userId },
      { responded: true },
    );
  }

  // Shared token -> active pulse resolution used by both respond endpoints.
  private async resolveActivePulse(token: string) {
    // Throws MAGIC_LINK_INVALID / MAGIC_LINK_EXPIRED as appropriate.
    const payload = this.magicLinks.verifyToken(token);

    if (await this.magicLinks.isUsed(token)) {
      throw new GoneException({
        message: 'This magic link has already been used.',
        errorCode: 'MAGIC_LINK_ALREADY_USED',
      });
    }

    const pulse = await this.pulseRepo.findOne({ where: { id: payload.pulseId } });
    // A missing or non-active pulse (draft/closed) makes the link unusable. We
    // surface it as an invalid link so the response page shows the dead-link UI.
    if (!pulse || pulse.status !== 'active') {
      throw new BadRequestException({
        message: 'This pulse is not accepting responses.',
        errorCode: 'MAGIC_LINK_INVALID',
      });
    }

    return { payload, pulse };
  }

  // Validate the value against the pulse's response type and map it to the right
  // column. Rejects a mismatch with a 400 + PULSE_INVALID_RESPONSE_VALUE.
  private mapValueToColumn(
    responseType: ResponseType,
    value: number | string,
  ): { scaleResponse?: number; emojiResponse?: string; textResponse?: string } {
    switch (responseType) {
      case 'scale': {
        const n = typeof value === 'number' ? value : Number(value);
        if (!Number.isInteger(n) || n < SCALE_MIN || n > SCALE_MAX) {
          throw this.invalidValue(`Scale response must be an integer ${SCALE_MIN}-${SCALE_MAX}.`);
        }
        return { scaleResponse: n };
      }
      case 'emoji': {
        if (typeof value !== 'string' || !EMOJI_VALUES.includes(value as (typeof EMOJI_VALUES)[number])) {
          throw this.invalidValue(`Emoji response must be one of: ${EMOJI_VALUES.join(', ')}.`);
        }
        return { emojiResponse: value };
      }
      case 'text': {
        if (typeof value !== 'string' || value.trim() === '') {
          throw this.invalidValue('Text response must be a non-empty string.');
        }
        if (value.length > TEXT_MAX_LENGTH) {
          throw this.invalidValue(`Text response must be at most ${TEXT_MAX_LENGTH} characters.`);
        }
        return { textResponse: value };
      }
      default:
        throw this.invalidValue('Unknown response type.');
    }
  }

  private invalidValue(message: string): BadRequestException {
    return new BadRequestException({ message, errorCode: 'PULSE_INVALID_RESPONSE_VALUE' });
  }
}
