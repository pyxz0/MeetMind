import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsInt, IsOptional, Min } from 'class-validator';

export class AsrMeetingDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  meetingId?: number;
}

export class ComposeSourcesDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @ArrayUnique()
  @IsInt({ each: true })
  @Min(1, { each: true })
  jobIds!: number[];
}
