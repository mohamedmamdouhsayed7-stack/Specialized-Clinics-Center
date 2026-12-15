import {
  ExceptionFilter,
  Catch,
  ArgumentsHost,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';

@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(HttpExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse();
    const request = ctx.getRequest();

    const status =
      exception instanceof HttpException
        ? exception.getStatus()
        : HttpStatus.INTERNAL_SERVER_ERROR;

    let message = 'Something went wrong';
    let error = 'INTERNAL_SERVER_ERROR';

    if (exception instanceof HttpException) {
      error = exception.name;
      const res = exception.getResponse();
      if (typeof res === 'string') {
        message = this.localizeValidationMessage(res, request.headers['accept-language']);
      } else if (res && typeof res === 'object') {
        const resObj = res as Record<string, unknown>;
        if (Array.isArray(resObj.message)) {
          message = resObj.message
            .map((item) => this.localizeValidationMessage(String(item), request.headers['accept-language']))
            .join(', ');
        } else if (typeof resObj.message === 'string') {
          message = this.localizeValidationMessage(resObj.message, request.headers['accept-language']);
        } else {
          message = exception.message;
        }
      } else {
        message = exception.message;
      }
    }

    this.logger.error(
      `${request.method} ${request.url} - Status: ${status} - Error: ${message}`,
      exception instanceof Error ? exception.stack : undefined,
    );

    response.status(status).json({
      success: false,
      message,
      error,
      timestamp: new Date().toISOString(),
      path: request.url,
    });
  }

  private localizeValidationMessage(message: string, acceptLanguage?: string | string[]): string {
    if (message !== 'validation.phone.invalid') return message;
    const languageValues = Array.isArray(acceptLanguage) ? acceptLanguage : [acceptLanguage || ''];
    const language = languageValues
      .flatMap((value) => value.split(','))
      .map((value) => value.trim().toLowerCase())
      .find(Boolean);
    return language?.startsWith('ar')
      ? 'تنسيق رقم الهاتف غير صالح'
      : 'Invalid phone number format';
  }
}
