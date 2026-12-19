import { Transform } from 'class-transformer';
import { IsEmail, IsString, MaxLength, MinLength } from 'class-validator';

function normalizeEmail(value: unknown): unknown {
  return typeof value === 'string' ? value.trim().toLowerCase() : value;
}

export class PasswordRecoveryRequestDto {
  @Transform(({ value }) => normalizeEmail(value))
  @IsString({ message: 'Informe seu e-mail.' })
  @MaxLength(254, { message: 'O e-mail deve ter no máximo 254 caracteres.' })
  @IsEmail(
    { require_tld: true, allow_utf8_local_part: true },
    { message: 'Informe um e-mail válido, por exemplo nome@dominio.com.br.' },
  )
  email!: string;
}

export class PasswordResetDto {
  // O formato exato do token e aferido por isPasswordResetTokenFormatValid no
  // servico; aqui so se recusa o que nem chega a ser um token, para nao gastar
  // consulta ao banco com corpo vazio.
  @IsString({ message: 'Link de redefinição inválido.' })
  @MinLength(32, { message: 'Link de redefinição inválido.' })
  @MaxLength(128, { message: 'Link de redefinição inválido.' })
  token!: string;

  @IsString({ message: 'Informe a nova senha.' })
  @MinLength(1, { message: 'Informe a nova senha.' })
  @MaxLength(256, { message: 'A senha deve ter no máximo 256 caracteres.' })
  newPassword!: string;
}
