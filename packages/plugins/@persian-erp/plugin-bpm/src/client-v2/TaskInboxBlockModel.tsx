import { BlockModel } from '@nocobase/client-v2';
import React from 'react';
import { tExpr } from './locale';
import { TaskApi, TaskInbox } from './TaskInbox';

/**
 * The task inbox as a block of modern pages, under "Other blocks" (STORY-082). The wizard «Connect to a menu» gives it
 * `processKey`, so its page shows the tasks of one process (STORY-100).
 */
export class BpmTaskInboxBlockModel extends BlockModel<{ props: { processKey?: string } }> {
  renderComponent() {
    return <TaskInbox api={this.context.api as TaskApi} processKey={this.props.processKey} />;
  }
}

BpmTaskInboxBlockModel.define({
  label: tExpr('Task inbox'),
});

export default BpmTaskInboxBlockModel;
