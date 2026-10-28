import { Plugin } from '@nocobase/client';
import React from 'react';
// @ts-ignore
import pkg from '../../package.json';
import { BpmTaskInboxBlockModel } from '../client-v2/TaskInboxBlockModel';
import { BPM_SETTINGS_KEY, BpmSettings } from './BpmSettings';

export class PluginBpmClient extends Plugin {
  async load() {
    this.app.pluginSettingsManager.add(BPM_SETTINGS_KEY, {
      icon: 'ApartmentOutlined',
      title: `{{t("BPMN engine", { ns: "${pkg.name}" })}}`,
      Component: () => <BpmSettings api={this.app.apiClient} />,
      aclSnippet: 'pm.bpm',
    });

    // The workflow pages use the same node in both clients, as the NocoBase workflow plugins do.
    const workflow = (this.app.pm.get('workflow') as unknown) as
      | {
          registerInstruction?: (type: string, instruction: unknown) => void;
          registerTrigger?: (type: string, trigger: unknown) => void;
        }
      | undefined;
    // Imported in load(), not at the top, as in client-v2/plugin.tsx: they extend classes of the workflow plugin's
    // client-v2. The dev plugin server (yarn dev) does not give this client that module, so there the nodes are left
    // out of this client with a warning instead of stopping the whole app with «reading 'Instruction'».
    if (workflow) {
      try {
        const [start, message, trigger] = await Promise.all([
          import('../client-v2/StartProcessInstruction'),
          import('../client-v2/SendMessageInstruction'),
          import('../client-v2/ServiceTaskTrigger'),
        ]);
        workflow.registerInstruction?.(start.START_INSTRUCTION, start.default);
        workflow.registerInstruction?.(message.MESSAGE_INSTRUCTION, message.default);
        workflow.registerTrigger?.(trigger.SERVICE_TASK_TRIGGER, trigger.default);
      } catch (error) {
        console.warn('@persian-erp/plugin-bpm: the BPMN workflow nodes are not available in this client', error);
      }
    }

    // The task inbox block of modern pages (STORY-082).
    this.flowEngine.registerModels({ BpmTaskInboxBlockModel });
  }
}

export default PluginBpmClient;
