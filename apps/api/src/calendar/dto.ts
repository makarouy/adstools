import { IsInt, IsOptional, Min } from "class-validator";
import { Type } from "class-transformer";

/** Reschedule a not-yet-published post to a new time (unix seconds). */
export class RescheduleDto {
  @Type(() => Number)
  @IsInt()
  @Min(0)
  scheduledAt!: number;
}

/** Calendar window query (unix seconds). Both optional; service applies a
 * sensible default window when omitted. */
export class CalendarQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  from?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  to?: number;
}
