// The NocoBase lists of the properties panel (STORY-104), read through the app's API client so they follow the user's
// permissions: roles, users, the forms of the process's collection and the workflows «BPMN service task».

/** The part of NocoBase's APIClient these lists use. */
export interface PanelApi {
  request(options: { url: string; method?: string; params?: Record<string, unknown> }): Promise<{ data?: any }>;
}

export interface Option {
  value: string;
  label: string;
}

/** The form blocks of a collection that can be saved as a template and opened for a task (plugin-ui-templates). */
export const FORM_MODELS = ['EditFormModel', 'CreateFormModel'];
/** The workflow event «BPMN service task» (src/server/service-task-trigger.ts). */
export const SERVICE_TASK_TRIGGER = 'bpm-service-task';

const rows = (response: { data?: any }) => {
  const data = response?.data?.data;
  return Array.isArray(data) ? data : [];
};

const label = (title: unknown, fallback: string) => (typeof title === 'string' && title.trim() ? title : fallback);

/**
 * A title saved as {{t("...")}}, as NocoBase keeps the titles of its built-in roles, put through the app's
 * translation; any other title as it is.
 */
export function compileTitle(title: string, t: (key: string) => string = (key) => key) {
  const match = /^\{\{\s*t\(\s*["'](.+?)["'](?:\s*,[^)]*)?\)\s*\}\}$/.exec(title);
  return match ? t(match[1]) : title;
}

/** The roles, by their name (decision 0007: the name is the candidate group); root is never a step's role. */
export async function listRoles(api: PanelApi, t?: (key: string) => string): Promise<Option[]> {
  const response = await api.request({ url: 'roles:list', params: { paginate: false, fields: ['name', 'title'] } });
  return rows(response)
    .filter((role) => role?.name && role.name !== 'root')
    .map((role) => ({ value: String(role.name), label: compileTitle(label(role.title, role.name), t) }));
}

/** The users who match a search, by their ID; at most 50, as the select asks again when the search changes. */
export async function listUsers(api: PanelApi, search = ''): Promise<Option[]> {
  const text = search.trim();
  const filter = text
    ? { $or: [{ nickname: { $includes: text } }, { username: { $includes: text } }, { email: { $includes: text } }] }
    : undefined;
  const response = await api.request({
    url: 'users:list',
    params: { pageSize: 50, fields: ['id', 'nickname', 'username'], ...(filter ? { filter } : {}) },
  });
  return rows(response)
    .filter((user) => user?.id !== undefined && user?.id !== null)
    .map((user) => ({ value: String(user.id), label: label(user.nickname, label(user.username, String(user.id))) }));
}

/**
 * The forms of a collection: the edit and create forms saved as templates (flowModelTemplates). None when the
 * templates plugin is off.
 */
export async function listForms(api: PanelApi, collection: string): Promise<Option[]> {
  if (!collection) return [];
  try {
    const response = await api.request({
      url: 'flowModelTemplates:list',
      params: {
        paginate: false,
        filter: { collectionName: collection, useModel: { $in: FORM_MODELS } },
        fields: ['uid', 'name'],
      },
    });
    return rows(response)
      .filter((template) => template?.uid)
      .map((template) => ({ value: String(template.uid), label: label(template.name, template.uid) }));
  } catch {
    return [];
  }
}

/** The workflows «BPMN service task», by their topic: the current version of each, enabled or not. */
export async function listServiceWorkflows(api: PanelApi): Promise<(Option & { enabled: boolean })[]> {
  const response = await api.request({
    url: 'workflows:list',
    params: {
      paginate: false,
      filter: { type: SERVICE_TASK_TRIGGER, current: true },
      fields: ['id', 'title', 'config', 'enabled'],
    },
  });
  const seen = new Set<string>();
  const options: (Option & { enabled: boolean })[] = [];
  for (const workflow of rows(response)) {
    const topic = typeof workflow?.config?.topic === 'string' ? workflow.config.topic.trim() : '';
    if (!topic || seen.has(topic)) continue;
    seen.add(topic);
    options.push({ value: topic, label: label(workflow.title, topic), enabled: !!workflow.enabled });
  }
  return options;
}

/** The collections of the main data source, by their name, without NocoBase's hidden ones. */
export async function listCollections(api: PanelApi, t?: (key: string) => string): Promise<Option[]> {
  const response = await api.request({
    url: 'collections:list',
    params: { paginate: false, fields: ['name', 'title', 'hidden'] },
  });
  return rows(response)
    .filter((collection) => collection?.name && !collection.hidden)
    .map((collection) => ({
      value: String(collection.name),
      label: compileTitle(label(collection.title, collection.name), t),
    }));
}
