import { IsEmail, IsIn, IsString, MinLength } from "class-validator";

const ASSIGNABLE = ["ADMIN", "EDITOR", "ANALYST", "VIEWER"] as const;

export class InviteDto {
  @IsEmail()
  email!: string;

  @IsIn(ASSIGNABLE as unknown as string[])
  role!: string;
}

export class ChangeRoleDto {
  @IsIn(ASSIGNABLE as unknown as string[])
  role!: string;
}

export class AcceptInviteDto {
  @IsString() @MinLength(10)
  token!: string;
}
