import { IsIn, IsInt, IsString, Matches, Max, Min } from "class-validator";

const ALLOWED = [
  "video/mp4",
  "video/quicktime",
  "video/webm",
  "image/jpeg",
  "image/png",
  "image/gif",
] as const;

export class CreateUploadDto {
  @IsString() @Matches(/^[\w.\- ]{1,200}$/)
  fileName!: string;

  @IsIn(ALLOWED)
  mimeType!: string;

  @IsInt() @Min(1) @Max(2_000_000_000)
  sizeBytes!: number;
}

export class FinalizeUploadDto {
  @IsString()
  mediaAssetId!: string;
}

export class ImportUrlDto {
  @IsString()
  url!: string;
}
