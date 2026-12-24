import { ChangeDetectionStrategy, Component, DestroyRef, OnInit } from '@angular/core';
import { WebsocketService } from '@app/services/websocket.service';
import { ActivatedRoute } from '@angular/router';
import { handleDemoRedirect } from '../../shared/common.utils';

@Component({
  selector: 'app-lightning-wrapper',
  templateUrl: './lightning-wrapper.component.html',
  styleUrls: ['./lightning-wrapper.component.scss'],
  standalone: false,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class LightningWrapperComponent implements OnInit {

  constructor(
    private websocketService: WebsocketService,
    private destroyRef: DestroyRef,
    private route: ActivatedRoute
  ) { }

  ngOnInit() {
    this.websocketService.want(['blocks']);

    handleDemoRedirect(this.route, this.destroyRef);
  }

}
