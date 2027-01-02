import { Component, EventEmitter, Input, OnChanges, Output, SimpleChanges } from '@angular/core';
import { StateService } from '@app/services/state.service';

function shortenMatch(address: string, letters: string, length: number): string {
  if (address.length <= length) {
    return address;
  }
  const match = address.toLowerCase().indexOf(letters.toLowerCase());
  const width = Math.max(length, letters.length);
  const start = Math.max(0, Math.min(match - Math.floor((width - letters.length) / 2), address.length - width));
  return (start ? '…' : '') + address.slice(start, start + width) + (start + width < address.length ? '…' : '');
}

@Component({
  selector: 'app-search-results',
  templateUrl: './search-results.component.html',
  styleUrls: ['./search-results.component.scss'],
  standalone: false,
})
export class SearchResultsComponent implements OnChanges {
  @Input() results: any = {};
  @Output() selectedResult = new EventEmitter();

  isMobile = (window.innerWidth <= 1150);
  resultsFlattened = [];
  containsStart = 0;
  containsRows: string[] = [];
  activeIdx = 0;
  focusFirst = true;
  networkName = '';

  constructor(
    public stateService: StateService,
    ) { }

  ngOnInit() {
    this.networkName = this.stateService.network.charAt(0).toUpperCase() + this.stateService.network.slice(1);
  }

  ngOnChanges(changes: SimpleChanges) {
    const previous = changes.results.previousValue;
    const selected = this.resultsFlattened[this.activeIdx];
    this.activeIdx = 0;
    if (this.results) {
      this.resultsFlattened = [...(this.results.hashQuickMatch ? [this.results.searchText] : []), ...this.results.addresses, ...this.results.pools, ...this.results.nodes, ...this.results.channels, ...this.results.otherNetworks, ...this.results.liquidAssets];
      // If searchText is a public key corresponding to a node, select it by default
      if (this.results.publicKey && this.results.nodes.length > 0) {
        this.activeIdx = 1;
      }
      this.containsStart = this.resultsFlattened.length;
      const contains = this.results.contains;
      const addresses = contains?.addresses.filter(address => !this.results.addresses.includes(address)) || [];
      this.containsRows = addresses.map(address => shortenMatch(address, contains.letters, this.isMobile ? 25 : 36));
      this.resultsFlattened.push(...addresses);
      if (this.results.invalidAddress || (!this.containsStart && addresses.length)) {
        this.activeIdx = -1;
      }
      // A late reply for the same search should keep the user's keyboard selection.
      if ((contains || previous?.contains) && previous?.searchText === this.results.searchText) {
        const index = this.resultsFlattened.indexOf(selected);
        if (index !== -1) {
          this.activeIdx = index;
        }
      }
    }
  }

  searchButtonClick() {
    if (this.resultsFlattened[this.activeIdx]) {
      this.selectedResult.emit(this.resultsFlattened[this.activeIdx]);
      this.results = null;
    }
  }

  handleKeyDown(event: KeyboardEvent) {
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        this.next();
        break;
      case 'ArrowUp':
        event.preventDefault();
        this.prev();
        break;
      case 'Enter':
        if (event.target instanceof HTMLAnchorElement) {
          return;
        }
        event.preventDefault();
        if (this.activeIdx === -1 && !this.containsStart && this.containsRows.length) {
          return;
        }
        if (this.resultsFlattened[this.activeIdx]?.isNetworkAvailable === false) {
          return;
        }
        if (this.resultsFlattened[this.activeIdx]) {
          this.selectedResult.emit(this.resultsFlattened[this.activeIdx]);
        } else {
          this.selectedResult.emit(this.results.searchText);
        }
        this.results = null;
        break;
    }
  }

  clickItem(id: number) {
    this.selectedResult.emit(this.resultsFlattened[id]);
    this.results = null;
  }

  next() {
    if (this.activeIdx === this.resultsFlattened.length - 1) {
      this.activeIdx = this.focusFirst ? (this.activeIdx + 1) % this.resultsFlattened.length : -1;
    } else {
      this.activeIdx++;
    }
  }

  prev() {
    if (this.activeIdx < 0) {
      this.activeIdx = this.resultsFlattened.length - 1;
    } else if (this.activeIdx === 0) {
      this.activeIdx = this.focusFirst ? this.resultsFlattened.length - 1 : -1;
    } else {
      this.activeIdx--;
    }
  }

}
