import { Component, ChangeDetectionStrategy, Input, OnChanges } from '@angular/core';
import { Vin, Vout } from '@interfaces/electrs.interface';
import { StateService } from '@app/services/state.service';
import { AddressType, AddressTypeInfo } from '@app/shared/address-utils';

@Component({
  selector: 'app-address-labels',
  templateUrl: './address-labels.component.html',
  styleUrls: ['./address-labels.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: false,
})
export class AddressLabelsComponent implements OnChanges {
  network = '';

  @Input() address: AddressTypeInfo;
  @Input() vin: Vin;
  @Input() vout: Vout;
  @Input() channel: any;
  @Input() class: string = '';

  label?: string;
  tooltip?: string;
  faq?: string;

  constructor(
    stateService: StateService,
  ) {
    this.network = stateService.network;
  }

  ngOnChanges() {
    this.label = undefined;
    this.tooltip = undefined;
    this.faq = undefined;
    if (this.channel) {
      this.handleChannel();
    } else if (this.address) {
      this.handleAddress();
    } else if (this.vin) {
      this.handleVin();
    } else if (this.vout) {
      this.handleVout();
    }
  }

  handleChannel() {
    const type = this.vout ? 'open' : 'close';
    const leftNodeName = this.channel.node_left.alias || this.channel.node_left.public_key.substring(0, 10);
    const rightNodeName = this.channel.node_right.alias || this.channel.node_right.public_key.substring(0, 10);
    this.label = `Channel ${type}: ${leftNodeName} <> ${rightNodeName}`;
  }

  private isLiquidNetwork(): boolean {
    return this.network === 'liquid' || this.network === 'liquidtestnet';
  }

  handleAddress() {
    if (this.address.type === 'witness_unknown') {
      this.label = $localize`:@@address-label.anyone-can-spend:Anyone-can-spend`;
      this.tooltip = $localize`:@@address-label.anyone-can-spend-tooltip:Undefined SegWit witness version — anyone can spend this output`;
      return;
    }
    if (this.address?.scripts.size) {
      const script = this.address?.scripts.values().next().value;
      if (script.template?.label) {
        this.label = script.template.label;
        this.tooltip = script.template.tooltip;
        this.faq = this.isLiquidNetwork() ? undefined : script.template.faq;
      }
    }
  }

  handleVin() {
    const address = new AddressTypeInfo(this.network || 'mainnet', this.vin.prevout?.scriptpubkey_address, this.vin.prevout?.scriptpubkey_type as AddressType, [this.vin]);
    if (address.type === 'witness_unknown') {
      this.label = $localize`:@@address-label.anyone-can-spend:Anyone-can-spend`;
      this.tooltip = $localize`:@@address-label.anyone-can-spend-tooltip:Undefined SegWit witness version — anyone can spend this output`;
      return;
    }
    if (address?.scripts.size) {
      const script = address?.scripts.values().next().value;
      if (script.template?.label) {
        this.label = script.template.label;
        this.tooltip = script.template.tooltip;
        this.faq = this.isLiquidNetwork() ? undefined : script.template.faq;
      }
    }
  }

  handleVout() {
    const address = new AddressTypeInfo(this.network || 'mainnet', this.vout.scriptpubkey_address, this.vout.scriptpubkey_type as AddressType, undefined, this.vout);
    if (address.type === 'witness_unknown') {
      this.label = $localize`:@@address-label.anyone-can-spend:Anyone-can-spend`;
      this.tooltip = $localize`:@@address-label.anyone-can-spend-tooltip:Undefined SegWit witness version — anyone can spend this output`;
      return;
    }
    if (address?.scripts.size) {
      const script = address?.scripts.values().next().value;
      if (script.template?.label) {
        this.label = script.template.label;
        this.tooltip = script.template.tooltip;
        this.faq = this.isLiquidNetwork() ? undefined : script.template.faq;
      }
    }
  }
}
