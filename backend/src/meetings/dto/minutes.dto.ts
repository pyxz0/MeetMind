import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsInt,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';

class DecisionRevisionDto {
  @IsString()
  @MinLength(1)
  @MaxLength(4000)
  content!: string;

  @IsOptional()
  @IsString()
  @MaxLength(3000)
  quote?: string;
}

class TodoEvidenceDto {
  @IsInt()
  @Min(1)
  id!: number;

  @IsOptional()
  @IsString()
  @MaxLength(3000)
  quote?: string;
}

export class SaveMinutesDto {
  @IsInt()
  @Min(0)
  version!: number;

  @IsString()
  @MinLength(1)
  @MaxLength(20000)
  summary!: string;

  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => DecisionRevisionDto)
  decisions!: DecisionRevisionDto[];

  @IsArray()
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => TodoEvidenceDto)
  todos!: TodoEvidenceDto[];
}

export class ConfirmMinutesDto {
  @IsInt()
  @Min(0)
  version!: number;

  @IsOptional()
  @IsBoolean()
  acknowledgeUnresolved?: boolean;
}
