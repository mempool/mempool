import { Component, Input, ChangeDetectionStrategy, ChangeDetectorRef } from '@angular/core';
import { copyToClipboard } from '@app/shared/common.utils';

@Component({
  selector: 'app-clipboard',
  templateUrl: './clipboard.component.html',
  styleUrls: ['./clipboard.component.scss'],
  standalone: false,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ClipboardComponent {
  @Input() button = false;
  @Input() class = 'btn btn-secondary ms-1';
  @Input() size: 'small' | 'normal' | 'large' = 'normal';
  @Input() text: string;
  @Input() leftPadding = true;
  copiedMessage: string = $localize`:@@clipboard.copied-message:Copied!`;
  showMessage = false;

  widths = {
    small: '10',
    normal: '13',
    large: '18',
  };

  constructor(
    private cd: ChangeDetectorRef,
  ) { }

  async copyText() {
    if (this.text && !this.showMessage) {
      try {
        await copyToClipboard(this.text);
        this.showMessage = true;
        this.cd.markForCheck();
        setTimeout(() => {
          this.showMessage = false;
          this.cd.markForCheck();
        }, 1000);
      } catch (error) {
        console.error('Clipboard copy failed:', error);
      }
    }
  }

}
