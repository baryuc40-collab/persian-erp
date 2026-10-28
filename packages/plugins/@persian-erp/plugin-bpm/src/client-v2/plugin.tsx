import { Plugin } from '@nocobase/client-v2';
import React from 'react';
import { BPM_SETTINGS_KEY, BpmSettings } from '../client/BpmSettings';
import { BpmTaskInboxBlockModel } from './TaskInboxBlockModel';

export class PluginBpmClientV2 extends Plugin {
  async load() {
    const title = this.t('BPMN engine');
    this.pluginSettingsManager.addMenuItem({
      key: BPM_SETTINGS_KEY,
      title,
      icon: 'ApartmentOutlined',
      aclSnippet: 'pm.bpm',
    });
    this.pluginSettingsManager.addPageTabItem({
      menuKey: BPM_SETTINGS_KEY,
      key: 'index',
      title,
      Component: () => <BpmSettings api={this.app.apiClient} />,
    });

    const workflow = (this.app.pm.get('workflow') || this.app.pm.get('@nocobase/plugin-workflow')) as
      | {
          registerInstruction?: (type: string, instruction: unknown) => void;
          registerTrigger?: (type: string, trigger: unknown) => void;
        }
      | undefined;
    // Imported here, not at the top: these classes extend the workflow plugin's Instruction and Trigger, which the dev
    // plugin server (yarn dev) only provides once the workflow plugin has loaded. A top-level import evaluated them
    // too early there and the whole app stopped with «Cannot read properties of undefined (reading 'Instruction')».
    if (workflow) {
      const [start, message, trigger] = await Promise.all([
        import('./StartProcessInstruction'),
        import('./SendMessageInstruction'),
        import('./ServiceTaskTrigger'),
      ]);
      workflow.registerInstruction?.(start.START_INSTRUCTION, start.default);
      workflow.registerInstruction?.(message.MESSAGE_INSTRUCTION, message.default);
      workflow.registerTrigger?.(trigger.SERVICE_TASK_TRIGGER, trigger.default);
    }

    // The task inbox block of modern pages (STORY-082).
    this.flowEngine.registerModels({ BpmTaskInboxBlockModel });
  }
}

export default PluginBpmClientV2;
