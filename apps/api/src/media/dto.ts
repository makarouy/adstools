import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsIn, IsInt, IsObject, IsOptional, IsString, Matches, Max, MaxLength, Min } from "class-validator";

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
  @IsString() @MaxLength(2048)
  url!: string;

  /** A format id from the preview (X/Reddit formats, or an extractor preset); omitted → default. */
  @IsOptional() @IsString() @Matches(/^[\w.-]{1,64}$/)
  formatId?: string;

  /** The user confirms they own the video or may reuse it (required for YouTube/Facebook links). */
  @IsOptional() @IsBoolean()
  rightsConfirmed?: boolean;
}

/** Several links in one request (preview or import). */
export class ImportUrlsDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(20)
  @IsString({ each: true }) @MaxLength(2048, { each: true })
  urls!: string[];

  /** Chosen format per link: { "<url>": "<formatId>" }. */
  @IsOptional() @IsObject()
  formats?: Record<string, string>;

  /** The user confirms they own these videos or may reuse them (required for YouTube/Facebook links). */
  @IsOptional() @IsBoolean()
  rightsConfirmed?: boolean;
}
