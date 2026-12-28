import { BlockModel } from '@nocobase/client-v2';
import React from 'react';
import { MonitorApi, MonitorPage } from '../client/MonitorPage';
import { tExpr } from './locale';
import { ProcessApi, ProcessList } from './ProcessList';

/** The process management table as a block of modern pages, under "Other blocks" (STORY-096). */
export class BpmProcessesBlockModel extends BlockModel {
  renderComponent() {
    return <ProcessList api={this.context.api as ProcessApi} />;
  }
}

BpmProcessesBlockModel.define({
  label: tExpr('Process management'),
});

/** The monitoring and alerts page of the settings (STORY-099) as a block, for the «Processes» menu (STORY-096). */
export class BpmMonitorBlockModel extends BlockModel {
  renderComponent() {
    return <MonitorPage api={this.context.api as MonitorApi} />;
  }
}

BpmMonitorBlockModel.define({
  label: tExpr('Monitoring and alerts'),
});
