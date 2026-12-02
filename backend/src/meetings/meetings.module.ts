
import { Module } from '@nestjs/common'
import { MeetingsController } from './meetings.controller'
import { MeetingsService } from './meetings.service'
import { TodosService } from './todos.service'
import { MinutesReviewService } from './minutes-review.service'
import { MeetingAudioController } from './meeting-audio.controller'
import { MeetingAudioService } from './meeting-audio.service'
import { MeetingShareController } from './meeting-share.controller'
import { MeetingShareService } from './meeting-share.service'
import { TodoAttachmentController } from './todo-attachment.controller'
import { PrismaModule } from '../common/prisma.module'
import { AiModule } from '../ai/ai.module'
import { PlatformCoreModule } from '../platforms/platform-core.module'
import { MeetingPreparationController } from './meeting-preparation.controller'

@Module({
  imports: [PrismaModule, AiModule, PlatformCoreModule],
  controllers: [
    MeetingsController,
    MeetingPreparationController,
    MeetingAudioController,
    MeetingShareController,
    TodoAttachmentController,
  ],
  providers: [MeetingsService, TodosService, MeetingAudioService, MeetingShareService, MinutesReviewService],
  // 平台回调需要复用录音存储（把云录制落到同一套 uploads 里）
  exports: [MeetingAudioService],
})
export class MeetingsModule {}
