import { BlockModel } from '@nocobase/client-v2';
import React from 'react';
import { tExpr } from './locale';
import { MyRequests, ProcessStatus, StartCatalog } from './Requests';
import { TaskApi } from './TaskInbox';

// The blocks of STORY-100 on modern pages, under "Other blocks". The wizard «Connect to a menu» puts them on its pages
// with `processId` in their props, so a page shows only that process; added by hand they show every process.

/** «Start a process»: the cards of the processes the user may start. */
export class BpmStartBlockModel extends BlockModel<{ props: { processId?: number } }> {
  renderComponent() {
    return <StartCatalog api={this.context.api as TaskApi} processId={this.props.processId} />;
  }
}

BpmStartBlockModel.define({ label: tExpr('Start a process') });

/** «My requests»: the requests the user started, with their steps. */
export class BpmMyRequestsBlockModel extends BlockModel<{ props: { processId?: number } }> {
  renderComponent() {
    return <MyRequests api={this.context.api as TaskApi} processId={this.props.processId} />;
  }
}

BpmMyRequestsBlockModel.define({ label: tExpr('My requests') });

/** «Process status» on the details page of a record: the record's process instances, their steps and diagram. */
export class BpmProcessStatusBlockModel extends BlockModel {
  renderComponent() {
    const context = this.context as any;
    const args = context.view?.inputArgs || {};
    const collection = args.collectionName || context.collection?.name || null;
    const record = context.record;
    const recordId =
      args.filterByTk ??
      (record && context.collection?.getFilterByTK ? context.collection.getFilterByTK(record) : null);
    return (
      <ProcessStatus
        api={context.api as TaskApi}
        collection={collection}
        recordId={typeof recordId === 'object' ? null : recordId}
      />
    );
  }
}

BpmProcessStatusBlockModel.define({ label: tExpr('Process status') });
