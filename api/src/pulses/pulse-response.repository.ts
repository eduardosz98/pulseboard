import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import * as crypto from 'crypto';
import { PulseResponse } from './entities/pulse-response.entity';

// Fields a caller supplies for a response. Note it carries the RAW userId —
// this repository is the single place allowed to see it, and it hashes it before
// any write. Callers never build a PulseResponse with a raw userId themselves.
export interface RecordResponseInput {
  pulseId: string;
  userId: string;
  scaleResponse?: number | null;
  emojiResponse?: string | null;
  textResponse?: string | null;
}

// WHY THIS REPOSITORY EXISTS (Anonymization Contract — see pulses/CLAUDE.md):
// User IDs must NEVER be stored in pulse_responses. Hashing lives here so the
// contract is enforced in one place and cannot be bypassed: the only write path
// takes a raw userId and persists a one-way SHA-256 hash into `user_id_hash`.
@Injectable()
export class PulseResponseRepository {
  constructor(
    @InjectRepository(PulseResponse)
    private readonly repo: Repository<PulseResponse>,
  ) {}

  // One-way hash. UUID userIds are high-entropy, so a plain SHA-256 is a safe,
  // deterministic (same user -> same hash within a pulse) one-way anonymizer.
  private hashUserId(userId: string): string {
    return crypto.createHash('sha256').update(userId).digest('hex');
  }

  // The single sanctioned write path. Hashes the userId — never persists it raw.
  async recordResponse(input: RecordResponseInput): Promise<PulseResponse> {
    const entity = new PulseResponse();
    entity.pulseId = input.pulseId;
    entity.userIdHash = this.hashUserId(input.userId);
    if (input.scaleResponse != null) entity.scaleResponse = input.scaleResponse;
    if (input.emojiResponse != null) entity.emojiResponse = input.emojiResponse;
    if (input.textResponse != null) entity.textResponse = input.textResponse;
    return this.repo.save(entity);
  }
}
