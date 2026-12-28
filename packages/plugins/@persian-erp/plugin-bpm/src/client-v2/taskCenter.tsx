// The tasks of the BPMN engine in the task center of plugin-workflow (STORY-101), beside the tasks of the «Manual»
// node of NocoBase workflows: one task type, `bpm`, listed a page at a time by bpmTasks:listMine and counted in the
// menu by the server (tasks.ts). The two clients render a task type differently, so each gets its own Item, Detail
// and Actions around the same parts of TaskInbox.tsx. The hooks of plugin-workflow come in as arguments, since the
// plugins load them after the app is up (see plugin.tsx).

import React from 'react';
// @ts-ignore
import pkg from '../../package.json';
import { ScopeTabs, TaskApi, TaskCard, TaskDrawer, TaskPanel, TaskRow, TaskScope, TASK_SCOPES } from './TaskInbox';

export const TASK_TYPE = 'bpm';
export const TASKS_COLLECTION = 'bpmTasks';

const TITLE = `{{t("BPMN tasks", { ns: "${pkg.name}" })}}`;
const STORAGE_KEY = 'bpm-task-scope';

// The tab of the inbox the user chose; the task center asks for the list params outside React.
let currentScope: TaskScope = 'all';
try {
  const saved = typeof sessionStorage === 'undefined' ? null : (sessionStorage.getItem(STORAGE_KEY) as TaskScope);
  if (saved && TASK_SCOPES.includes(saved)) currentScope = saved;
} catch {
  // No storage: the tab starts at «All».
}

export function getScope() {
  return currentScope;
}

export function setScope(scope: TaskScope) {
  currentScope = scope;
  try {
    sessionStorage.setItem(STORAGE_KEY, scope);
  } catch {
    // Kept for this page only.
  }
}

/** The params of bpmTasks:listMine for a status tab of the task center. */
export const useActionParams = (status: string) => ({ status, scope: getScope() });

function Scope({ api, onChange }: { api: TaskApi; onChange: () => void }) {
  const [scope, set] = React.useState<TaskScope>(getScope());
  const [version, setVersion] = React.useState(0);
  return (
    <ScopeTabs
      api={api}
      value={scope}
      version={version}
      onChange={(value) => {
        setScope(value);
        set(value);
        setVersion((v) => v + 1);
        onChange();
      }}
    />
  );
}

export interface ModernHooks {
  useWorkflowTaskRecord(): { record: Record<string, unknown>; refresh?: () => Promise<void> };
}

/** The task type of the modern client (client-v2): the task center opens Detail in its own popup. */
export function modernTaskType(api: TaskApi, hooks: ModernHooks) {
  return {
    key: TASK_TYPE,
    title: TITLE,
    collection: TASKS_COLLECTION,
    action: 'listMine',
    useActionParams,
    Actions: ({ reload }: { reload?: () => Promise<void> }) => <Scope api={api} onChange={() => reload?.()} />,
    Item: () => <TaskCard task={(hooks.useWorkflowTaskRecord().record as unknown) as TaskRow} />,
    Detail: () => {
      const { record, refresh } = hooks.useWorkflowTaskRecord();
      return <TaskPanel api={api} taskId={String(record.id)} onChange={() => refresh?.()} />;
    },
  };
}

export interface LegacyHooks {
  useCollectionRecordData(): any;
  useDataBlockRequest(): any;
  useActionContext(): { visible?: boolean; setVisible?: (visible: boolean) => void };
  usePopupRecordContext(): { setRecord?: (record: unknown) => void };
  useNavigate(): (to: string) => void;
}

/**
 * The task type of the legacy client: its task center lists a collection through a list block, so the client knows
 * bpmTasks as a collection (registerCollectionsToDataSource), and Detail opens its own drawer for the popup route.
 */
export function legacyTaskType(api: TaskApi, hooks: LegacyHooks) {
  return {
    key: TASK_TYPE,
    title: TITLE,
    collection: TASKS_COLLECTION,
    action: 'listMine',
    useActionParams,
    Actions: () => {
      const request = hooks.useDataBlockRequest();
      return (
        <Scope
          api={api}
          onChange={() => {
            const params = request?.params?.[0] || {};
            request?.run?.({ ...params, ...useActionParams(params.status), page: 1 });
          }}
        />
      );
    },
    Item: () => {
      const record = hooks.useCollectionRecordData() as TaskRow;
      const { setRecord } = hooks.usePopupRecordContext();
      const navigate = hooks.useNavigate();
      const request = hooks.useDataBlockRequest();
      const status = request?.params?.[0]?.status || 'pending';
      return (
        <div
          role="button"
          tabIndex={0}
          style={{ width: '100%' }}
          onClick={() => {
            setRecord?.(record);
            // The app's own navigate is not under the task center's route, so the popup path is spelled out.
            navigate(`/admin/workflow/tasks/${TASK_TYPE}/${status}/${record.id}`);
          }}
        >
          <TaskCard task={record} />
        </div>
      );
    },
    Detail: () => {
      const record = hooks.useCollectionRecordData() as TaskRow | undefined;
      const { visible, setVisible } = hooks.useActionContext();
      const request = hooks.useDataBlockRequest();
      return (
        <TaskDrawer
          api={api}
          taskId={visible && record ? String(record.id) : null}
          onClose={(done) => {
            setVisible?.(false);
            if (done) request?.refresh?.();
          }}
        />
      );
    },
  };
}

/** bpmTasks as the legacy client's list block sees it. */
export const tasksCollection = {
  name: TASKS_COLLECTION,
  title: TITLE,
  filterTargetKey: 'id',
  fields: [
    {
      type: 'string',
      name: 'id',
      interface: 'input',
      uiSchema: { type: 'string', title: 'ID', 'x-component': 'Input' },
    },
    {
      type: 'string',
      name: 'name',
      interface: 'input',
      uiSchema: { type: 'string', title: TITLE, 'x-component': 'Input' },
    },
    { type: 'string', name: 'processName', interface: 'input' },
    { type: 'date', name: 'createdAt', interface: 'datetime' },
    { type: 'date', name: 'dueAt', interface: 'datetime' },
  ],
};
