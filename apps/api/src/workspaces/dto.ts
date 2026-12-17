import { IsString, MinLength, MaxLength } from "class-validator";

export class CreateWorkspaceDto {
  @IsString() @MinLength(2) @MaxLength(80)
  name!: string;
}
