import 'reflect-metadata';
import { BadRequestException, Body, Controller, INestApplication, Post } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ValidationPipe } from '@nestjs/common';
import request from 'supertest';
import { CreateTelephoneConsultationDto } from '../../invoices/dto/create-telephone-consultation.dto';
import { HttpExceptionFilter } from '../filters/http-exception.filter';

@Controller('validation-test')
class ValidationTestController {
  @Post()
  validate(@Body() body: CreateTelephoneConsultationDto) {
    return { phone: body.patientPhone ?? null };
  }

  @Post('service-error')
  serviceError() {
    throw new BadRequestException('validation.phone.invalid');
  }
}

describe('phone validation API pipeline', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [ValidationTestController],
    }).compile();

    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: true }));
    app.useGlobalFilters(new HttpExceptionFilter());
    await app.init();
  });

  afterAll(async () => app.close());

  it.each(['+201012345678', '+965 69094016', '+1 202 555 0123'])('accepts valid international phone %s', async (patientPhone) => {
    await request(app.getHttpServer())
      .post('/validation-test')
      .send({ patientPhone, items: [{}] })
      .expect(201)
      .expect(({ body }) => expect(body.phone).toBe(patientPhone));
  });

  it('rejects national-format input because no default country is assumed', async () => {
    await request(app.getHttpServer())
      .post('/validation-test')
      .set('Accept-Language', 'en-US')
      .send({ patientPhone: '01012345678', items: [{}] })
      .expect(400)
      .expect(({ body }) => expect(body.message).toBe('Invalid phone number format'));
  });

  it('returns an English validation message', async () => {
    await request(app.getHttpServer())
      .post('/validation-test')
      .set('Accept-Language', 'en')
      .send({ patientPhone: '+999 12345678', items: [{}] })
      .expect(400)
      .expect(({ body }) => expect(body.message).toBe('Invalid phone number format'));
  });

  it('returns an Arabic validation message', async () => {
    await request(app.getHttpServer())
      .post('/validation-test')
      .set('Accept-Language', 'ar-KW')
      .send({ patientPhone: '+999 12345678', items: [{}] })
      .expect(400)
      .expect(({ body }) => expect(body.message).toBe('تنسيق رقم الهاتف غير صالح'));
  });

  it.each([
    ['en-US', 'Invalid phone number format'],
    ['ar-EG', 'تنسيق رقم الهاتف غير صالح'],
    ['fr-FR', 'Invalid phone number format'],
    ['', 'Invalid phone number format'],
  ])('localizes service errors for %s', async (language, message) => {
    await request(app.getHttpServer())
      .post('/validation-test/service-error')
      .set('Accept-Language', language)
      .expect(400)
      .expect(({ body }) => expect(body.message).toBe(message));
  });

  it('handles duplicate language header values safely', async () => {
    await request(app.getHttpServer())
      .post('/validation-test/service-error')
      .set({ 'Accept-Language': ['ar-EG', 'en-US'] })
      .expect(400)
      .expect(({ body }) => expect(body.message).toBe('تنسيق رقم الهاتف غير صالح'));
  });
});
