import { IsBoolean, IsNotEmpty, IsString, Matches, MaxLength } from 'class-validator';

export class SetInvoiceCounterDto {
  @IsString()
  @Matches(/^\d{7,}$/, { message: 'targetNumber must be a numeric invoice serial of at least 7 digits' })
  targetNumber: string;

  @IsString()
  @IsNotEmpty()
  previewToken: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  reason: string;

  @IsBoolean()
  @IsNotEmpty()
  confirm: boolean;
}
