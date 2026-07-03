import { IsDefined } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

// The response value: a number for scale pulses, a string for emoji/text.
// @IsDefined keeps `value` from being stripped by the global whitelist pipe;
// the type-specific validation (range / allowed emoji / non-empty text) lives in
// PulsesService.recordResponse because it depends on the pulse's responseType.
export class RespondPulseDto {
  @ApiProperty({
    oneOf: [{ type: 'number' }, { type: 'string' }],
    description: 'scale -> number (1-10); emoji -> one of the 5 emoji values; text -> string',
  })
  @IsDefined()
  value: number | string;
}
