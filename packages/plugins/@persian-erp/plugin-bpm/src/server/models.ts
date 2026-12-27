import type { Transaction } from 'sequelize';
import type { ProcessDefinition } from './engine';
import type { PluginBpmServer } from './plugin';

export const MODELS_COLLECTION = 'bpmModels';
export const MAX_MODEL_BYTES = 2 * 1024 * 1024;

export interface ModelFile {
  name: string;
  content: string;
}

type Row = { get(name: string): any };

export const isModelName = (name: string) => /\.bpmn$/i.test(name);
export const isFormName = (name: string) => /\.form$/i.test(name);

/** The IDs of the processes a BPMN model defines. */
export function processIdsOf(xml: string) {
  const ids: string[] = [];
  for (const [, attrs] of xml.matchAll(/<(?:[\w-]+:)?process\b([^>]*)>/g)) {
    const id = /\bid="([^"]*)"/.exec(attrs)?.[1];
    if (id && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

/** The IDs of the Camunda forms the user tasks of a model link to (zeebe:formDefinition formId). */
export function formIdsOf(xml: string) {
  const ids: string[] = [];
  for (const [, id] of xml.matchAll(/<(?:[\w-]+:)?formDefinition\b[^>]*\bformId="([^"]*)"/g)) {
    if (id && !ids.includes(id)) ids.push(id);
  }
  return ids.sort();
}

/** The ID of a Camunda form (form-js schema): a JSON object with a list of components; null when it is not one. */
export function formIdOf(text: string): string | null {
  try {
    const schema = JSON.parse(text);
    if (!schema || typeof schema !== 'object' || !Array.isArray(schema.components)) return null;
    return typeof schema.id === 'string' && schema.id ? schema.id : '';
  } catch {
    return null;
  }
}

/** A .bpmn file with a model, or a .form file with a Camunda form. */
export const isDeployable = (file: ModelFile) =>
  (isModelName(file.name) && file.content.includes('definitions')) ||
  (isFormName(file.name) && formIdOf(file.content) !== null);

/**
 * The files deployed from this install, bpmModels (STORY-106): each deployment writes its files, so the model of a
 * process, with the forms it links to, can go into an ERP module and be deployed on another install.
 */
export class BpmModels {
  constructor(private bpm: PluginBpmServer) {}

  private get repository() {
    return this.bpm.db.getRepository(MODELS_COLLECTION);
  }

  /** Writes the files of a deployment, each over the row of the same name. */
  async record(
    files: ModelFile[],
    deployment: { id: string; processes: ProcessDefinition[] },
    options: { transaction?: Transaction } = {},
  ) {
    const { transaction } = options;
    const versions = new Map(deployment.processes.map((process) => [process.key, process.version]));
    for (const file of files) {
      const model = isModelName(file.name);
      const processKeys = model ? processIdsOf(file.content) : [];
      const values = {
        name: file.name,
        kind: model ? 'bpmn' : 'form',
        content: file.content,
        processKeys,
        formIds: model ? formIdsOf(file.content) : [],
        formId: model ? null : formIdOf(file.content) || null,
        versions: Object.fromEntries(
          processKeys.filter((key) => versions.has(key)).map((key) => [key, versions.get(key)]),
        ),
        deploymentId: deployment.id,
        deployedAt: new Date(),
      };
      const row = await this.repository.findOne({ filter: { name: file.name }, transaction });
      if (row) await this.repository.update({ filterByTk: row.get('id'), values, transaction });
      else await this.repository.create({ values, transaction });
    }
  }

  /**
   * The files of a process as last deployed from here: its model, then the forms the model links to, by name; null
   * when no model of the process was deployed from this install. A form deployed alone after the model is the one
   * that counts, as the engine links a task to the latest version of a form.
   */
  async filesOf(processKey: string, options: { transaction?: Transaction } = {}) {
    const { transaction } = options;
    const models = (await this.repository.find({ filter: { kind: 'bpmn' }, sort: ['-deployedAt', '-id'], transaction }))
      .filter((row: Row) => ((row.get('processKeys') as string[]) || []).includes(processKey));
    const [model] = models;
    if (!model) return null;
    const formIds = (model.get('formIds') as string[]) || [];
    const forms = formIds.length
      ? await this.repository.find({
          filter: { kind: 'form', formId: { $in: formIds } },
          sort: ['-deployedAt', '-id'],
          transaction,
        })
      : [];
    const latest = new Map<string, Row>();
    for (const form of forms) if (!latest.has(form.get('formId'))) latest.set(form.get('formId'), form);
    const file = (row: Row): ModelFile => ({ name: row.get('name'), content: row.get('content') });
    return {
      files: [file(model), ...[...latest.values()].map(file).sort((a, b) => (a.name < b.name ? -1 : 1))],
      version: ((model.get('versions') || {}) as Record<string, number>)[processKey] ?? null,
      /** Forms the model links to that were never deployed from here. */
      missingForms: formIds.filter((id) => !latest.has(id)),
    };
  }
}
