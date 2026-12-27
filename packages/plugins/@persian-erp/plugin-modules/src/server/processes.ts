import type { Transaction } from '@nocobase/database';
import type Application from '@nocobase/server';
import type { ModuleFile, ModuleProcess, ModuleRoute } from '../shared/format';
import type { FileProblem } from '../shared/validate';

type Row = Record<string, any>;

/** A process as plugin-bpm reads and writes it: the menu item by its schemaUid, not by a ref of the module. */
export type ProviderProcess = Omit<ModuleProcess, 'menu'> & { menuSchemaUid: string | null };

/**
 * The processes of modules as plugin-bpm keeps them (STORY-106), reached without a dependency on that plugin: it
 * offers this as `moduleProcesses` when it is enabled. See src/server/module-processes.ts of plugin-bpm.
 */
export interface ProcessProvider {
  read(moduleKey: string, workflowKeys: string[]): Promise<{ processes: ProviderProcess[]; problems: FileProblem[] }>;
  check(
    processes: ProviderProcess[],
    options: { workflowKeys: string[]; owned?: Set<string>; deploy?: Set<string> },
  ): Promise<{ problems: FileProblem[]; conflicts: string[] }>;
  write(moduleKey: string, processes: ProviderProcess[], transaction: Transaction): Promise<void>;
  deploy(
    processes: ProviderProcess[],
    options: { transaction?: Transaction; userId?: unknown },
  ): Promise<{ key: string; version: number | null }[]>;
  disable(processes: { builder: string; key: string }[], transaction: Transaction): Promise<void>;
  openInstances(
    moduleKey: string,
    workflowKeys: string[],
  ): Promise<{
    processes: { builder: string; key: string; title: string; open: number }[];
    engineError: string | null;
  }>;
  cancelOpen(moduleKey: string, workflowKeys: string[], options: { userId?: unknown }): Promise<{ canceled: number }>;
  remove(moduleKey: string, workflowKeys: string[], transaction: Transaction): Promise<void>;
}

/** The process provider of plugin-bpm when that plugin is enabled; null otherwise. */
export function processesOf(app: Application): ProcessProvider | null {
  for (const plugin of app.pm.getPlugins().values()) {
    const provider = (plugin as Row).enabled !== false ? (plugin as Row).moduleProcesses : null;
    if (provider && typeof provider.read === 'function') return provider as ProcessProvider;
  }
  return null;
}

/** The problems of an error plugin-bpm throws to stop an import, upgrade or removal; null for any other error. */
export const problemsOf = (error: unknown): FileProblem[] | null =>
  Array.isArray((error as Row)?.problems) ? ((error as Row).problems as FileProblem[]) : null;

/** The builder and key that name a process on an install. */
export const processId = (process: { builder: string; key: string }) => `${process.builder}:${process.key}`;

const routesOf = (route: ModuleRoute): ModuleRoute[] => [route, ...(route.children || []).flatMap(routesOf)];

/** The processes of a file for plugin-bpm: the ref of each menu item becomes the schemaUid of its route. */
export function providerProcesses(file: Pick<ModuleFile, 'bpmProcesses' | 'routes'>): ProviderProcess[] {
  const uidByRef = new Map(routesOf(file.routes).map((route) => [route.ref, (route.schemaUid as string) || null]));
  return (file.bpmProcesses || []).map(({ menu, ...process }) => ({
    ...process,
    startRoles: Array.isArray(process.startRoles) ? process.startRoles : [],
    menuSchemaUid: (menu && uidByRef.get(menu)) || null,
  }));
}
