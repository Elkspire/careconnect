import {
  Controller,
  Get,
  Header,
  NotFoundException,
  Param,
  ParseUUIDPipe,
} from '@nestjs/common';
import { Public } from '../../common/decorators/public.decorator';
import { type WaitingRoom, WaitingRoomService } from './waiting-room.service';

/**
 * No sign-in: the key in the TV's link is the permission. See
 * WaitingRoomService for what it does (and doesn't) give out.
 */
@Controller('waiting-room')
@Public()
export class WaitingRoomController {
  constructor(private readonly waitingRoom: WaitingRoomService) {}

  @Get(':key')
  @Header('Cache-Control', 'no-store')
  show(
    @Param(
      'key',
      // A mistyped link is the same "doesn't work" as a replaced one.
      new ParseUUIDPipe({
        exceptionFactory: () =>
          new NotFoundException('This TV link no longer works'),
      }),
    )
    key: string,
  ): Promise<WaitingRoom> {
    return this.waitingRoom.show(key);
  }
}
