import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';

const COMPLETION_STATUS = [
  'NOT_STARTED',
  'IN_PROGRESS',
  'COMPLETED',
  'CANCELLED',
] as const;

export class SaveMeetingContentDto {
  @IsString()
  @MinLength(1)
  @MaxLength(10000)
  content!: string;
}

const TODO_STATUS = [
  'OPEN',
  'IN_PROGRESS',
  'SUBMITTED',
  'COMPLETED',
  'CANCELLED',
] as const;

export class TodoInputDto {
  @IsString()
  @MaxLength(500)
  content!: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  assignee?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  deadline?: string;
}

/** 创建会议（AI 生成结果落库） */
export class CreateMeetingDto {
  @IsOptional()
  @IsString()
  @MaxLength(200)
  title?: string;

  @IsString()
  content!: string;

  @IsOptional()
  @IsString()
  summary?: string;

  /**
   * 保存到哪个空间。
   *
   * 不传 = 当前浏览的空间（active_tenant_id），绝大多数情况都不用传。
   * 传了会被服务端校验是否属于该用户 —— **不能信前端**。
   * 企业会议与个人会议的可邀请范围不同，见文档 §2.6。
   */
  @IsOptional()
  @IsUUID('all', { message: 'tenantId 必须是合法的空间 id' })
  tenantId?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  decisions?: string[];

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => TodoInputDto)
  todos?: TodoInputDto[];
}

/** 创建正式会议（预约） */
export class CreateScheduledMeetingDto {
  @IsOptional()
  @IsString()
  @MaxLength(10000)
  agenda?: string;
  @IsOptional()
  @IsString()
  @MaxLength(200)
  title?: string;

  /** ISO 时间字符串，具体格式由服务层解析并给出中文提示 */
  @IsString()
  scheduledAt!: string;

  /** 保存到哪个空间；不传 = 当前空间（见 CreateMeetingDto 的说明） */
  @IsOptional()
  @IsUUID('all', { message: 'tenantId 必须是合法的空间 id' })
  tenantId?: string;

  @IsOptional()
  @IsArray()
  @IsInt({ each: true })
  leaderIds?: number[];

  @IsOptional()
  @IsArray()
  @IsInt({ each: true })
  memberIds?: number[];

  /**
   * 同步创建到哪个会议平台。
   *
   * 为空表示只在 MeetMind 记一场会（默认行为）；
   * 传 tencent 时会调腾讯会议接口建会并回写入会链接。
   * 同步失败不影响本地建会，返回体会带 platformSyncError。
   */
  @IsOptional()
  @IsIn(['tencent'])
  platform?: 'tencent';

  /**
   * 手动填写的会议号与入会链接。
   *
   * 走 OpenAPI 自动建会需要腾讯会议商业版；没有 API 权限时，
   * 用户在腾讯会议里自己建会，把会议号或链接贴进来即可一键入会。
   * 与 platform 同时传时，以接口返回的为准。
   */
  @IsOptional()
  @IsString()
  @MaxLength(32)
  externalCode?: string;

  /**
   * 会议号 / 入会链接 / 整段邀请文本，三者都能贴。
   *
   * 微信里复制的邀请是一整段（链接 + #腾讯会议：xxx），
   * 让人自己拆成两个输入框填是没必要的负担。传了就整体解析，
   * 与 externalCode / externalJoinUrl 二选一（前者优先）。
   */
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  joinText?: string;

  @IsOptional()
  @IsString()
  @MaxLength(512)
  externalJoinUrl?: string;
}

/** 修改未开始会议的预约信息 */
export class UpdateScheduledMeetingDto {
  @IsOptional()
  @IsString()
  @MaxLength(200)
  title?: string;

  @IsOptional()
  @IsString()
  scheduledAt?: string;

  @IsOptional()
  @IsArray()
  @IsInt({ each: true })
  leaderIds?: number[];

  @IsOptional()
  @IsArray()
  @IsInt({ each: true })
  memberIds?: number[];

  /** 补填或修改会议号 / 入会链接；传空串表示清空 */
  @IsOptional()
  @IsString()
  @MaxLength(32)
  externalCode?: string;

  @IsOptional()
  @IsString()
  @MaxLength(512)
  externalJoinUrl?: string;

  /** 整段邀请文本 / 会议号 / 链接；传了就整体替换上面两项，空串表示清空 */
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  joinText?: string;
}

export class UpdateMeetingTitleDto {
  @IsString()
  @MaxLength(200)
  title!: string;
}

export class PinMeetingDto {
  @IsBoolean()
  pinned!: boolean;
}

export class CompletionStatusDto {
  @IsIn(COMPLETION_STATUS)
  completionStatus!: (typeof COMPLETION_STATUS)[number];
}

/** 负责人 / 成员共用：只需一个用户 id */
export class MeetingUserDto {
  @IsInt()
  @Min(1)
  userId!: number;
}

export class AudioOpenDto {
  @IsBoolean()
  audioOpen!: boolean;
}

export class CreateTodoDto {
  @IsString()
  @MaxLength(500)
  content!: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  assignee?: string;

  /** 结构化负责人；与 assignee 同时给出时以本字段为准 */
  @IsOptional()
  @IsInt()
  assigneeUserId?: number | null;

  /** 验收人；不填表示该待办不需要验收 */
  @IsOptional()
  @IsInt()
  reviewerId?: number | null;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  deadline?: string;

  /** ISO 日期或日期时间；解析不了时只保留 deadline 文本 */
  @IsOptional()
  @IsDateString()
  deadlineAt?: string | null;
}

export class UpdateTodoDto {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  content?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  assignee?: string;

  @IsOptional()
  @IsInt()
  assigneeUserId?: number | null;

  @IsOptional()
  @IsInt()
  reviewerId?: number | null;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  deadline?: string;

  @IsOptional()
  @IsDateString()
  deadlineAt?: string | null;
}

export class TodoStatusDto {
  @IsIn(TODO_STATUS)
  status!: (typeof TODO_STATUS)[number];
}

/** 提交交付：说明可选，交付物另行上传 */
export class SubmitTodoDto {
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  note?: string;
}

/**
 * 催办。
 *
 * `to` 决定催谁：催负责人「什么时候交」，或催验收人「什么时候验」。
 * 不给默认值 —— 两种语义差别很大，猜错比报错更麻烦。
 */
export class NudgeTodoDto {
  @IsIn(['assignee', 'reviewer'])
  to!: 'assignee' | 'reviewer';

  /** 附言，可选；会拼接在默认文案后面 */
  @IsOptional()
  @IsString()
  @MaxLength(200)
  message?: string;
}

/** 打回：原因必填，且不能是一两个字 */
export class RejectSubmissionDto {
  @IsString()
  @MinLength(5)
  @MaxLength(500)
  reason!: string;
}

/** 覆盖式设置验收要点：最多 20 条，单条 200 字 */
export class SetChecklistDto {
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(200, { each: true })
  items!: string[];
}

export class ToggleCheckItemDto {
  @IsBoolean()
  done!: boolean;
}

export class CreateDraftDto {
  @IsOptional()
  @IsString()
  @MaxLength(200)
  title?: string;

  @IsString()
  content!: string;

  /** 草稿也要归属到空间；不传 = 当前空间 */
  @IsOptional()
  @IsUUID('all', { message: 'tenantId 必须是合法的空间 id' })
  tenantId?: string;
}
/** 把 "true"/"1" 这类查询串转成布尔值 */
const toBoolean = ({ value }: { value: unknown }) =>
  value === true || value === 'true' || value === '1';

/**
 * 列表查询参数。
 *
 * 分页与服务端筛选都放在这里：
 * pageSize 上限 100，避免一次把整库拉出来。
 */
export class ListMeetingsQueryDto {
  @IsOptional()
  @Transform(toBoolean)
  @IsBoolean()
  needsReview?: boolean;
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize?: number;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  keyword?: string;

  @IsOptional()
  @IsIn(COMPLETION_STATUS)
  status?: (typeof COMPLETION_STATUS)[number];

  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'from 需为 YYYY-MM-DD' })
  from?: string;

  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'to 需为 YYYY-MM-DD' })
  to?: string;

  @IsOptional()
  @Transform(toBoolean)
  @IsBoolean()
  pinned?: boolean;

  @IsOptional()
  @Transform(toBoolean)
  @IsBoolean()
  upcoming?: boolean;

  /** 排序：newest 最新创建在前（默认），oldest 最早创建在前 */
  @IsOptional()
  @IsIn(['newest', 'oldest'])
  sort?: 'newest' | 'oldest';
}
