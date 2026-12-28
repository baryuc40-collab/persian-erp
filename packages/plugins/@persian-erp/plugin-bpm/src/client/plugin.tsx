import { Plugin } from '@nocobase/client';
import React from 'react';
// @ts-ignore
import pkg from '../../package.json';
import { BpmMonitorBlockModel, BpmProcessesBlockModel } from '../client-v2/ProcessesBlockModel';
import { BpmTaskInboxBlockModel } from '../client-v2/TaskInboxBlockModel';
import {
  BpmMyRequestsBlockModel,
  BpmProcessStatusBlockModel,
  BpmStartBlockModel,
} from '../client-v2/RequestBlockModels';
import { BPM_SETTINGS_KEY, BpmSettings } from './BpmSettings';
import { ConnectMenuPage } from './ConnectMenuPage';
import { InstancesPage } from './InstancePage';
import { MonitorPage } from './MonitorPage';
import { ProcessDesignerPage } from './ProcessDesignerPage';
import { ProcessPage } from './ProcessPage';
import { VersionsPage } from './VersionsPage';
import { WorkingCalendarPage } from './WorkingCalendarPage';

const START_INSTRUCTION = 'bpm-start';
const MESSAGE_INSTRUCTION = 'bpm-message';
const SERVICE_TASK_TRIGGER = 'bpm-service-task';

export class PluginBpmClient extends Plugin {
  async load() {
    // The settings entry only holds its tabs: with no Component of its own it renders the Outlet that shows the
    // current tab, as plugin-ai does. A Component here would have no Outlet, so the tabs would never be shown.
    this.app.pluginSettingsManager.add(BPM_SETTINGS_KEY, {
      icon: 'ApartmentOutlined',
      title: `{{t("BPMN engine", { ns: "${pkg.name}" })}}`,
      aclSnippet: 'pm.bpm',
    });
    this.app.pluginSettingsManager.add(`${BPM_SETTINGS_KEY}.index`, {
      title: `{{t("BPMN engine", { ns: "${pkg.name}" })}}`,
      Component: () => <BpmSettings api={this.app.apiClient} />,
      aclSnippet: 'pm.bpm',
    });
    // The monitoring and alerts page (STORY-099), the second tab of the same settings entry.
    this.app.pluginSettingsManager.add(`${BPM_SETTINGS_KEY}.monitor`, {
      title: `{{t("Monitoring and alerts", { ns: "${pkg.name}" })}}`,
      Component: () => <MonitorPage api={this.app.apiClient} />,
      aclSnippet: 'pm.bpm',
    });
    // The diagram of one process with the numbers of each step (STORY-097).
    this.app.pluginSettingsManager.add(`${BPM_SETTINGS_KEY}.process`, {
      title: `{{t("Process diagram", { ns: "${pkg.name}" })}}`,
      Component: () => <ProcessPage api={this.app.apiClient} />,
      aclSnippet: 'pm.bpm',
    });
    // The process instances and the page of one instance (STORY-098), behind the snippet «manage instances».
    this.app.pluginSettingsManager.add(`${BPM_SETTINGS_KEY}.instances`, {
      title: `{{t("Process instances", { ns: "${pkg.name}" })}}`,
      Component: () => <InstancesPage api={this.app.apiClient} />,
      aclSnippet: 'pm.bpm.instances',
    });
    // The working calendar and holidays of task deadlines (STORY-102), the third tab.
    this.app.pluginSettingsManager.add(`${BPM_SETTINGS_KEY}.calendar`, {
      title: `{{t("Working calendar", { ns: "${pkg.name}" })}}`,
      Component: () => <WorkingCalendarPage api={this.app.apiClient} />,
      aclSnippet: 'pm.bpm',
    });
    // The wizard that puts a process in a menu (STORY-100), the fourth tab.
    this.app.pluginSettingsManager.add(`${BPM_SETTINGS_KEY}.menus`, {
      title: `{{t("Connect to a menu", { ns: "${pkg.name}" })}}`,
      Component: () => <ConnectMenuPage api={this.app.apiClient} />,
      aclSnippet: 'pm.bpm',
    });

    // The process designer (STORY-103), a tab of its own; deploying needs the snippet pm.bpm.deploy as well.
    this.app.pluginSettingsManager.add(`${BPM_SETTINGS_KEY}.designer`, {
      title: `{{t("Process design", { ns: "${pkg.name}" })}}`,
      Component: () => <ProcessDesignerPage api={this.app.apiClient} />,
      aclSnippet: 'pm.bpm',
    });

    // The versions of a process and the migration of its instances (STORY-105), a tab of its own.
    this.app.pluginSettingsManager.add(`${BPM_SETTINGS_KEY}.versions`, {
      title: `{{t("Versions and migration", { ns: "${pkg.name}" })}}`,
      Component: () => <VersionsPage api={this.app.apiClient} />,
      aclSnippet: 'pm.bpm',
    });

    // The workflow pages use the same node in both clients, as the NocoBase workflow plugins do.
    const workflow = (this.app.pm.get('workflow') as unknown) as
      | {
          registerInstruction?: (type: string, instruction: unknown) => void;
          registerTrigger?: (type: string, trigger: unknown) => void;
        }
      | undefined;
    if (workflow?.registerInstruction || workflow?.registerTrigger) {
      // These node classes extend `Instruction`/`Trigger` from `@nocobase/plugin-workflow/client-v2`,
      // which this legacy client does not always provide; importing them at module scope could run
      // before that package's externals are ready (seen in `yarn dev`) and crash the whole app with
      // "Cannot read properties of undefined (reading 'Instruction')". Loading them here, after the
      // app is up, avoids that race; if `client-v2` genuinely is not available, skip them with a
      // warning instead of taking the app down.
      try {
        const [
          { default: StartProcessInstruction },
          { default: SendMessageInstruction },
          { default: ServiceTaskTrigger },
        ] = await Promise.all([
          import('../client-v2/StartProcessInstruction'),
          import('../client-v2/SendMessageInstruction'),
          import('../client-v2/ServiceTaskTrigger'),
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
    const tasks = workflow as
      | {
          registerTaskType?: (key: string, options: unknown) => void;
          registerCollectionsToDataSource?: (collections: unknown[]) => void;
        }
      | undefined;
    if (tasks?.registerTaskType) {
      try {
        const [client, workflowClient, { legacyTaskType, tasksCollection, TASK_TYPE }] = await Promise.all([
          import('@nocobase/client'),
          import('@nocobase/plugin-workflow/client'),
          import('../client-v2/taskCenter'),
        ]);
        tasks.registerCollectionsToDataSource?.([tasksCollection]);
        // That call only reaches the flow engine's data source, but the legacy task center lists through
        // `List.Decorator`, which looks the collection up in this client's own data source. bpmTasks is not a
        // database table, so the server never sends it: add it here, and again after each reload, which
        // replaces the collections with the server's.
        const main = this.app.dataSourceManager?.getDataSource?.('main');
        if (main) {
          const addTasks = () => main.collectionManager.addCollections([{ ...tasksCollection, hidden: true } as never]);
          addTasks();
          main.addReloadCallback(addTasks);
        }
        tasks.registerTaskType(
          TASK_TYPE,
          legacyTaskType(this.app.apiClient as never, {
            useCollectionRecordData: client.useCollectionRecordData,
            useDataBlockRequest: client.useDataBlockRequest,
            useActionContext: client.useActionContext as never,
            usePopupRecordContext: workflowClient.usePopupRecordContext as never,
            // The app's router: a react-router-dom bundled into this plugin would have no router around it.
            useNavigate: client.useNavigateNoUpdate as never,
          }),
        );
      } catch (err) {
        console.warn('[plugin-bpm] BPMN tasks were left out of the task center.', err);
      }
    }
  }
}

export default PluginBpmClient;
