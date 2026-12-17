import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from "class-validator";

export class CreateRuleDto {
  @IsUUID("all")
  socialProfileId!: string;

  @IsString() @MaxLength(8000)
  replyText!: string;

  @IsOptional() @IsArray() @ArrayMaxSize(50) @IsString({ each: true })
  keywords?: string[];

  @IsOptional() @IsBoolean()
  mentionAuthor?: boolean;

  @IsOptional() @IsInt() @Min(0) @Max(3600)
  delaySeconds?: number;
}

export class ReplyDto {
  @IsUUID("all")
  socialProfileId!: string;

  @IsString()
  commentId!: string;

  @IsString() @MaxLength(8000)
  message!: string;
}
