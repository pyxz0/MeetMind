import { Controller, Get, Header, Module, Param, ParseIntPipe, ParseUUIDPipe, Post } from '@nestjs/common';
import { CurrentUser, type AuthenticatedUser } from '../auth/auth.decorators';
import { PrismaModule } from '../common/prisma.module';
import { TrtcProvider } from './trtc-provider';
import { VideoService } from './video.service';

@Controller('meetings/:meetingId/video')
class VideoController {
  constructor(private readonly video: VideoService) {}
  @Get('status') @Header('Cache-Control', 'no-store')
  status(@Param('meetingId', ParseIntPipe) id: number, @CurrentUser() user: AuthenticatedUser) { return this.video.status(id, user); }
  @Post('join') @Header('Cache-Control', 'no-store')
  join(@Param('meetingId', ParseIntPipe) id: number, @CurrentUser() user: AuthenticatedUser) { return this.video.join(id, user); }
  @Post('sessions/:sessionId/heartbeat') @Header('Cache-Control', 'no-store')
  heartbeat(@Param('meetingId', ParseIntPipe) id: number, @Param('sessionId', ParseUUIDPipe) session: string, @CurrentUser() user: AuthenticatedUser) { return this.video.heartbeat(id, session, user); }
  @Post('sessions/:sessionId/leave')
  leave(@Param('meetingId', ParseIntPipe) id: number, @Param('sessionId', ParseUUIDPipe) session: string, @CurrentUser() user: AuthenticatedUser) { return this.video.leave(id, session, user); }
}
@Module({ imports: [PrismaModule], controllers: [VideoController], providers: [VideoService, TrtcProvider] })
export class VideoModule {}
