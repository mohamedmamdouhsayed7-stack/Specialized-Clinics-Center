import { Injectable, CanActivate, ExecutionContext } from '@nestjs/common';

/**
 * Grants access only to accounts flagged with itAccess on the User row.
 * The flag is loaded from the database on every request by JwtStrategy's
 * validateUser(), so revoking IT access takes effect without waiting for
 * token expiry. This is intentionally independent of UserRole: ADMIN does
 * not imply IT access.
 */
@Injectable()
export class ItAccessGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest();
    return request.user?.itAccess === true;
  }
}
