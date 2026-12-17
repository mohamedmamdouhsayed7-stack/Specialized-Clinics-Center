import { Body, Controller, Get, Post, Query, Request, UseGuards } from '@nestjs/common';
import { ItService } from './it.service';
import { SetInvoiceCounterDto } from './dto/set-invoice-counter.dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { ItAccessGuard } from '../auth/guards/it-access.guard';

@Controller('it')
@UseGuards(JwtAuthGuard, ItAccessGuard)
export class ItController {
  constructor(private readonly itService: ItService) {}

  @Get('invoice-counter')
  getInvoiceCounter() {
    return this.itService.getInvoiceCounterDiagnostics();
  }

  @Get('invoice-counter/preview')
  previewInvoiceCounter(@Query('target') target: string, @Request() req) {
    return this.itService.previewInvoiceCounter(target ?? '', req.user.id);
  }

  @Post('invoice-counter')
  setInvoiceCounter(@Request() req, @Body() dto: SetInvoiceCounterDto) {
    const ipAddress = req.ip || req.connection.remoteAddress;
    const userAgent = req.headers['user-agent'];
    return this.itService.setInvoiceCounter(
      dto.targetNumber,
      dto.previewToken,
      dto.reason,
      dto.confirm,
      req.user.id,
      ipAddress,
      userAgent,
    );
  }

  @Get('operations')
  listOperations() {
    return this.itService.listOperations();
  }
}
