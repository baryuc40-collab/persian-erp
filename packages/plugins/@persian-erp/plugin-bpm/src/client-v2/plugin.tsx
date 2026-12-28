import { Plugin } from '@nocobase/client-v2';
import React from 'react';
import { BPM_SETTINGS_KEY, BpmSettings } from '../client/BpmSettings';
import { ConnectMenuPage } from '../client/ConnectMenuPage';
import { InstancesPage } from '../client/InstancePage';
import { MonitorPage } from '../client/MonitorPage';
import { ProcessDesignerPage } from '../client/ProcessDesignerPage';
import { ProcessPage } from '../client/ProcessPage';
import { VersionsPage } from '../client/VersionsPage';
import { WorkingCalendarPage } from '../client/WorkingCalendarPage';
import { BpmMonitorBlockModel, BpmProcessesBlockModel } from './ProcessesBlockModel';
import { BpmTaskInboxBlockModel } from './TaskInboxBlockModel';
import { BpmMyRequestsBlockModel, BpmProcessStatusBlockModel, BpmStartBlockModel } from './RequestBlockModels';

const START_INSTRUCTION = 'bpm-start';
const MESSAGE_INSTRUCTION = 'bpm-message';
const SERVICE_TASK_TRIGGER = 'bpm-service-task';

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
    // The monitoring and alerts page (STORY-099), as a second tab of the same settings entry.
    this.pluginSettingsManager.addPageTabItem({
      menuKey: BPM_SETTINGS_KEY,
      key: 'monitor',
      title: this.t('Monitoring and alerts'),
      Component: () => <MonitorPage api={this.app.apiClient} />,
    });
    // The diagram of one process with the numbers of each step (STORY-097).
    this.pluginSettingsManager.addPageTabItem({
      menuKey: BPM_SETTINGS_KEY,
      key: 'process',
      title: this.t('Process diagram'),
      Component: () => <ProcessPage api={this.app.apiClient} />,
    });
    // The process instances and the page of one instance (STORY-098), behind the snippet «manage instances».
    this.pluginSettingsManager.addPageTabItem({
      menuKey: BPM_SETTINGS_KEY,
      key: 'instances',
      title: this.t('Process instances'),
      Component: () => <InstancesPage api={this.app.apiClient} />,
      aclSnippet: 'pm.bpm.instances',
    });
    // The working calendar and holidays of task deadlines (STORY-102), as a third tab.
    this.pluginSettingsManager.addPageTabItem({
      menuKey: BPM_SETTINGS_KEY,
      key: 'calendar',
      title: this.t('Working calendar'),
      Component: () => <WorkingCalendarPage api={this.app.apiClient} />,
    });
    // The wizard that puts a process in a menu (STORY-100), as a fourth tab.
    this.pluginSettingsManager.addPageTabItem({
      menuKey: BPM_SETTINGS_KEY,
      key: 'menus',
      title: this.t('Connect to a menu'),
      Component: () => <ConnectMenuPage api={this.app.apiClient} />,
    });

    // The process designer (STORY-103), as a tab of its own.
    this.pluginSettingsManager.addPageTabItem({
      menuKey: BPM_SETTINGS_KEY,
      key: 'designer',
      title: this.t('Process design'),
      Component: () => <ProcessDesignerPage api={this.app.apiClient} />,
    });

    // The versions of a process and the migration of its instances (STORY-105), as a tab of its own.
    this.pluginSettingsManager.addPageTabItem({
      menuKey: BPM_SETTINGS_KEY,
      key: 'versions',
      title: this.t('Versions and migration'),
      Component: () => <VersionsPage api={this.app.apiClient} />,
    });

    const workflow = (this.app.pm.get('workflow') || this.app.pm.get('@nocobase/plugin-workflow')) as
      | {
          registerInstruction?: (type: string, instruction: unknown) => void;
          registerTrigger?: (type: string, trigger: unknown) => void;
        }
      | undefined;
    if (workflow?.registerInstruction || workflow?.registerTrigger) {
      // The node classes extend `Instruction`/`Trigger` from `@nocobase/plugin-workflow/client-v2`,
      // which that package only provides once the app has finished loading its externals; importing
      // them at module scope could run before then (seen in `yarn dev`) and crash the whole app with
      // "Cannot read properties of undefined (reading 'Instruction')". Loading them here, after the
      // app and its externals are up, avoids that race; if they still fail to load, skip them instead
      // of taking the app down.
      try {
        const [
          { default: StartProcessInstruction },
          { default: SendMessageInstruction },
          { default: ServiceTaskTrigger },
        ] = await Promise.all([
          import('./StartProcessInstruction'),
          import('./SendMessageInstruction'),
          import('./ServiceTaskTrigger'),
        ]);
        workflow.registerInstruction?.(START_INSTRUCTION, StartProcessInstruction);
        workflow.registerInstruction?.(MESSAGE_INSTRUCTION, SendMessageInstruction);
        workflow.registerTrigger?.(SERVICE_TASK_TRIGGER, ServiceTaskTrigger);
      } catch (err) {
        console.warn(
          '[plugin-bpm] BPMN workflow nodes were skipped: @nocobase/plugin-workflow/client-v2 failed to load.',
          err,
        );
      }
    }

    // The task inbox block of modern pages (STORY-082), the start, requests and status blocks (STORY-100), and the
    // process management and monitoring blocks of the «Processes» menu (STORY-096).
    this.flowEngine.registerModels({
      BpmTaskInboxBlockModel,
      BpmStartBlockModel,
      BpmMyRequestsBlockModel,
      BpmProcessStatusBlockModel,
      BpmProcessesBlockModel,
      BpmMonitorBlockModel,
    });

    // The engine's tasks in the task center, beside the workflows' own (STORY-101).
    const tasks = workflow as { registerTaskType?: (key: string, options: unknown) => void } | undefined;
    if (tasks?.registerTaskType) {
      try {
        const [{ useWorkflowTaskRecord }, { modernTaskType, TASK_TYPE }] = await Promise.all([
          import('@nocobase/plugin-workflow/client-v2'),
          import('./taskCenter'),
        ]);
        tasks.registerTaskType(
          TASK_TYPE,
          modernTaskType(this.app.apiClient as never, { useWorkflowTaskRecord: useWorkflowTaskRecord as never }),
        );
      } catch (err) {
        console.warn('[plugin-bpm] BPMN tasks were left out of the task center.', err);
      }
    }
  }
}

export default PluginBpmClientV2;
