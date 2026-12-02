import { BadRequestException, Body, Controller, Delete, Get, NotFoundException, Param, ParseIntPipe, Patch, Post } from '@nestjs/common';
import { ArrayMaxSize, ArrayUnique, IsArray, IsInt, IsOptional, IsString, MaxLength, Min, MinLength } from 'class-validator';
import { PrismaService } from '../common/prisma.service';
import { CurrentUser, RequirePermissions, RequireTenantContext, type AuthenticatedUser } from '../auth/auth.decorators';
import { PERMISSIONS } from '../auth/permissions';
import { assertCanRead, assertCanWrite } from './meetings.access';

class AgendaDto {
  @IsString() @MaxLength(10000) agenda!: string;
}
class TemplateDto extends AgendaDto {
  @IsString() @MinLength(1) @MaxLength(80) name!: string;
  @IsString() @MaxLength(200) title!: string;
  @IsOptional() @IsArray() @ArrayMaxSize(100) @ArrayUnique() @IsInt({ each: true }) @Min(1, { each: true }) leaderIds?: number[];
  @IsOptional() @IsArray() @ArrayMaxSize(100) @ArrayUnique() @IsInt({ each: true }) @Min(1, { each: true }) memberIds?: number[];
}

@Controller()
export class MeetingPreparationController {
  constructor(private readonly db: PrismaService) {}

  @Patch('meetings/:id/agenda')
  async agenda(@Param('id', ParseIntPipe) id: number, @Body() dto: AgendaDto, @CurrentUser() user: AuthenticatedUser) {
    await assertCanWrite(this.db, user, id);
    return this.db.meeting.update({ where: { id }, data: { agenda: dto.agenda.trim() }, select: { id: true, agenda: true } });
  }

  @Get('meetings/:id/preparation')
  @RequireTenantContext()
  async preparation(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: AuthenticatedUser) {
    const access = await assertCanRead(this.db, user, id);
    if (access.tenantId !== user.activeTenantId) throw new BadRequestException('请切换到原会议所属空间后复制');
    const meeting = await this.db.meeting.findUniqueOrThrow({ where: { id }, include: { leaders: true, members: true, todos: { where: { status: { not: 'COMPLETED' } }, orderBy: { id: 'asc' } } } });
    const followup = meeting.todos.map(todo => `- ${todo.content}${todo.assignee ? `（${todo.assignee}）` : ''}`).join('\n');
    const agenda = [meeting.agenda, followup ? `上次未完成行动项（供本次讨论）：\n${followup}` : ''].filter(Boolean).join('\n\n');
    return { title: meeting.title, agenda, requiresEditing: agenda.length > 10000,
      leaderIds: meeting.leaders.map(item => item.userId), memberIds: meeting.members.map(item => item.userId) };
  }

  @Get('meeting-templates')
  @RequireTenantContext()
  list(@CurrentUser() user: AuthenticatedUser) {
    return this.db.meetingTemplate.findMany({ where: { tenantId: user.activeTenantId, userId: user.id }, orderBy: { createdAt: 'desc' }, take: 50 });
  }

  @Post('meeting-templates')
  @RequireTenantContext()
  @RequirePermissions(PERMISSIONS.MEETING_CREATE)
  async create(@Body() dto: TemplateDto, @CurrentUser() user: AuthenticatedUser) {
    if (!dto.name.trim()) throw new BadRequestException('请填写模板名称');
    return this.db.$transaction(async tx => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${user.id}::bigint)`;
      if (await tx.meetingTemplate.count({ where: { tenantId: user.activeTenantId, userId: user.id } }) >= 50) throw new BadRequestException('当前空间最多保存 50 个个人模板');
      return tx.meetingTemplate.create({ data: { tenantId: user.activeTenantId, userId: user.id, name: dto.name.trim(), title: dto.title.trim(), agenda: dto.agenda, leaderIds: dto.leaderIds ?? [], memberIds: dto.memberIds ?? [] } });
    });
  }

  @Delete('meeting-templates/:id')
  @RequireTenantContext()
  async remove(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) throw new NotFoundException('模板不存在');
    const result = await this.db.meetingTemplate.deleteMany({ where: { id, tenantId: user.activeTenantId, userId: user.id } });
    if (!result.count) throw new NotFoundException('模板不存在');
    return { deleted: true };
  }
}
