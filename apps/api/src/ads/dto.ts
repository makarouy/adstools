import { Type } from "class-transformer";
import {
  ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsInt, IsNumber, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, ValidateNested,
} from "class-validator";

export class CarouselAdCardDto {
  @IsUUID() mediaAssetId!: string;
  @IsString() @MaxLength(255) headline!: string;
  @IsOptional() @IsString() @MaxLength(255) description?: string;
  @IsString() @MaxLength(2048) link!: string;
  @IsString() @Matches(/^[A-Z_]{2,40}$/) cta!: string;
}

export class CarouselAdSpecDto {
  @IsString() @MaxLength(200) name!: string;
  @IsString() @MaxLength(2000) primaryText!: string;
  @IsString() @MaxLength(2048) link!: string;
  @IsArray() @ArrayMinSize(2) @ArrayMaxSize(10) @ValidateNested({ each: true }) @Type(() => CarouselAdCardDto)
  cards!: CarouselAdCardDto[];
  @IsBoolean() autoOrder!: boolean;
  @IsBoolean() endCard!: boolean;
  @IsNumber({ maxDecimalPlaces: 2 }) @Min(0.01) @Max(1_000_000) dailyBudget!: number;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(25) @IsString({ each: true }) @Matches(/^[A-Z]{2}$/, { each: true })
  countries!: string[];
  @IsInt() @Min(18) @Max(65) ageMin!: number;
  @IsInt() @Min(18) @Max(65) ageMax!: number;
}

export class CreateCarouselAdDto {
  @IsUUID() socialAccountId!: string;
  @IsUUID() pageProfileId!: string;
  @IsString() @Matches(/^act_\d{1,30}$/) adAccountId!: string;
  @ValidateNested() @Type(() => CarouselAdSpecDto) spec!: CarouselAdSpecDto;
}
