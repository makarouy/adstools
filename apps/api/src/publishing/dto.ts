import {
  ArrayMaxSize,
  IsBoolean,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsObject,
  IsString,
  IsUrl,
  IsUUID,
  MaxLength,
  Max,
  Min,
  ValidateNested,
} from "class-validator";
import { Type } from "class-transformer";
import { CTA_TYPES } from "@socialflow/shared";

export const POST_KINDS = [
  "text",
  "photos",
  "video",
  "reel",
  "story",
  "carousel",
] as const;
export type PostKind = (typeof POST_KINDS)[number];

export class CarouselCardDto {
  @IsUrl() link!: string;
  @IsUrl() picture!: string;
  @IsOptional() @IsString() @MaxLength(200) title?: string;
  @IsOptional() @IsString() @MaxLength(200) description?: string;
}

export class CreatePostDto {
  @IsIn(POST_KINDS)
  kind!: PostKind;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @IsUUID("all", { each: true })
  socialProfileIds!: string[];

  @IsOptional() @IsString() @MaxLength(60_000)
  caption?: string;

  @IsOptional() @IsString() @MaxLength(250)
  title?: string;

  @IsOptional() @IsUrl() @MaxLength(2000)
  link?: string;

  @IsOptional() @IsIn(CTA_TYPES)
  cta?: (typeof CTA_TYPES)[number];

  @IsOptional() @IsArray() @ArrayMaxSize(10) @IsUUID("all", { each: true })
  mediaAssetIds?: string[];

  @IsOptional() @IsArray() @ArrayMinSize(2) @ArrayMaxSize(5)
  @ValidateNested({ each: true })
  @Type(() => CarouselCardDto)
  cards?: CarouselCardDto[];

  /** First comment added automatically after a successful immediate publish. */
  @IsOptional() @IsString() @MaxLength(8000)
  firstComment?: string;

  /** Unix seconds. Omit to publish immediately. */
  @IsOptional() @IsInt() @Min(0)
  scheduledAt?: number;

  /** Save as a draft instead of publishing/scheduling. */
  @IsOptional() @IsIn(["public", "unlisted", "private"])
  youtubePrivacy?: "public" | "unlisted" | "private";

  @IsOptional() @IsObject()
  targetKinds?: Record<string, PostKind>;

  @IsOptional() @IsBoolean()
  draft?: boolean;

  /** Publish-now posts only: wait this many seconds before sending (spaces out a batch). Server-side delay. */
  @IsOptional() @IsInt() @Min(0) @Max(3600)
  startDelaySeconds?: number;
}

/** Fields that can change on a draft or a not-yet-sent scheduled post. */
export class UpdatePostDto {
  @IsOptional() @IsString() @MaxLength(63206) caption?: string;
  /** null clears it. */
  @IsOptional() @IsUrl() @MaxLength(2000) link?: string | null;
  @IsOptional() @IsString() @MaxLength(255) title?: string | null;
  @IsOptional() @IsString() @MaxLength(8000) firstComment?: string | null;
}

export class PublishDraftDto {
  /** Unix seconds; omit to publish now. */
  @IsOptional() @IsInt() scheduledAt?: number;
}
