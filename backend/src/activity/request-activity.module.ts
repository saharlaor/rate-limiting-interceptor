import { Module } from '@nestjs/common';
import { RequestActivityRecorder } from './request-activity-recorder.js';
import { RequestActivityStore } from './request-activity.store.js';

@Module({
  providers: [RequestActivityStore, RequestActivityRecorder],
  exports: [RequestActivityStore, RequestActivityRecorder],
})
export class RequestActivityModule {}
