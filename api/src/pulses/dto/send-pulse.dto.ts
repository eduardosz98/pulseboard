import { IsArray, IsOptional, IsUUID } from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';

// MVP assignment model (issue #6): the sender may pass explicit assignee userIds.
// If omitted, PulsesService.send falls back to assigning the pulse to its creator
// so a solo tester can always mint a token and exercise the response page.
export class SendPulseDto {
  @ApiPropertyOptional({ type: [String], description: 'User IDs to assign the pulse to' })
  @IsOptional()
  @IsArray()
  @IsUUID('all', { each: true })
  assigneeUserIds?: string[];
}
