import { inject } from '@angular/core';
import { ActivatedRouteSnapshot, Router, Routes, UrlTree } from '@angular/router';
import { MasterPageComponent } from '@components/master-page/master-page.component';
import { StartComponent } from '@components/start/start.component';
import { KeyExposureComponent } from './key-exposure.component';
import { EXPOSURE_GRAPHS, EXPOSURE_WINDOWS } from './key-exposure-data';

export const KEY_EXPOSURE_ROUTES: Routes = [{
  path: '',
  component: MasterPageComponent,
  children: [{
    path: '',
    component: StartComponent,
    children: [{ path: '', pathMatch: 'full', component: KeyExposureComponent }],
    canActivate: [(route: ActivatedRouteSnapshot): true | UrlTree => {
      const graph = EXPOSURE_WINDOWS.some(window => window.span === route.fragment) ? 'history' : null;
      return graph ? inject(Router).createUrlTree(['/graphs/public-key-visibility', graph], {
        queryParams: route.queryParams, fragment: route.fragment,
      }) : true;
    }],
  }],
}];

export const KEY_EXPOSURE_GRAPH_ROUTES: Routes = [{
  path: '',
  component: MasterPageComponent,
  children: EXPOSURE_GRAPHS.map(graph => ({ path: graph.path, component: KeyExposureComponent, data: { graph } })),
}];
