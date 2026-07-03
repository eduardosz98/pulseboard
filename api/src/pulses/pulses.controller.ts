import { Controller, Get, Post, Param, Body, HttpCode, HttpStatus, UseGuards } from '@nestjs/common';
import { ApiTags, ApiBearerAuth } from '@nestjs/swagger';
import { JwtAuthGuard } from '../users-auth/auth/guards/jwt-auth.guard';
import { Public } from '../common/decorators/public.decorator';
import { CurrentUser, CurrentUserPayload } from '../common/decorators/current-user.decorator';
import { PulsesService } from './pulses.service';
import { CreatePulseDto } from './dto/create-pulse.dto';
import { SendPulseDto } from './dto/send-pulse.dto';
import { RespondPulseDto } from './dto/respond-pulse.dto';

@ApiTags('pulses')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('pulses')
export class PulsesController {
  constructor(private readonly pulsesService: PulsesService) {}

  // POST /api/v1/pulses — create a draft pulse (Issue #5)
  @Post()
  async create(@Body() dto: CreatePulseDto, @CurrentUser() user: CurrentUserPayload) {
    return this.pulsesService.create({ ...dto, createdById: user.id });
  }

  // GET /api/v1/pulses — list the caller's pulses (Issue #5)
  @Get()
  async findMyPulses(@CurrentUser() user: CurrentUserPayload) {
    return this.pulsesService.findByCreator(user.id);
  }

  // GET /api/v1/pulses/:id — fetch one owned pulse (Issue #5)
  @Get(':id')
  async findOne(@Param('id') id: string, @CurrentUser() user: CurrentUserPayload) {
    return this.pulsesService.findOneForCreator(id, user.id);
  }

  // POST /api/v1/pulses/:id/send — transition draft -> active, mint magic links (Issue #6)
  @Post(':id/send')
  async send(
    @Param('id') id: string,
    @Body() dto: SendPulseDto,
    @CurrentUser() user: CurrentUserPayload,
  ) {
    return this.pulsesService.send(id, user.id, dto.assigneeUserIds);
  }

  // --- Public magic-link response routes (Issue #6) ----------------------
  // These are @Public() — no JWT. Auth is the signed, single-use magic-link
  // token itself. The class-level guard still protects every other route above.

  // GET /api/v1/pulses/respond/:token — validate token, return question context
  @Public()
  @Get('respond/:token')
  async getResponseContext(@Param('token') token: string) {
    return this.pulsesService.getResponseContext(token);
  }

  // POST /api/v1/pulses/respond/:token — record an anonymized response
  @Public()
  @Post('respond/:token')
  @HttpCode(HttpStatus.NO_CONTENT)
  async respond(@Param('token') token: string, @Body() dto: RespondPulseDto) {
    await this.pulsesService.recordResponse(token, dto.value);
  }
}
