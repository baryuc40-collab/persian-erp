// The NocoBase form of a user task (STORY-101): the model links the task to it by reference, instead of a form of the
// engine, so the user edits the fields of the record in NocoBase and only the decisions go to the engine (decision
// 0007: business data stays in NocoBase, decisions and keys in the engine).
//
//   nocobase:<collection>?fields=<a>,<b>,<c>&required=<b>&readonly=<a>&decisions=<variable>:<type>[!][:<label>];...
//
// - fields: the fields of the record the form shows, in this order;
// - required: the ones of them that must have a value when the task is done;
// - readonly: the ones shown but not edited in this step;
// - decisions: the variables that go to the engine, each with its type (string, long, boolean, date or enum=<a>|<b>),
//   `!` when it must be given, and a label. Labels may be Persian, encoded or not.
//
// Camunda 8 keeps it in zeebe:formDefinition externalReference, Operaton in operaton:formKey. The designer of
// STORY-104 will write it; until then it is written in the model by hand.

import type { FormField } from './engine';

export const NOCOBASE_FORM_PREFIX = 'nocobase:';
const DECISION_TYPES: FormField['type'][] = ['string', 'long', 'boolean', 'date', 'enum'];
const NAME = /^[A-Za-z_][\w-]*$/;

export interface NocoBaseForm {
  collection: string;
  fields: { name: string; required: boolean; readOnly: boolean }[];
  decisions: FormField[];
}

const list = (value: string | null) =>
  (value || '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);

/** The NocoBase form of a reference; null when it is not one, and an Error naming the problem when it is broken. */
export function parseNocoBaseForm(reference: string | null | undefined): NocoBaseForm | null {
  if (!reference || !reference.startsWith(NOCOBASE_FORM_PREFIX)) return null;
  const rest = reference.slice(NOCOBASE_FORM_PREFIX.length);
  const [collection, query = ''] = rest.split(/\?(.*)/s);
  if (!NAME.test(collection)) throw new Error(`The NocoBase form names no collection: ${reference}`);
  const params = new URLSearchParams(query);
  const required = new Set(list(params.get('required')));
  const readOnly = new Set(list(params.get('readonly')));
  const names = list(params.get('fields'));
  for (const name of [...names, ...required, ...readOnly]) {
    if (!NAME.test(name)) throw new Error(`The NocoBase form has a field that is not a name: ${name}`);
  }
  // A required field that the list leaves out is still shown, at the end.
  for (const name of required) if (!names.includes(name)) names.push(name);
  const decisions: FormField[] = [];
  for (const item of (params.get('decisions') || '').split(';').map((text) => text.trim())) {
    if (!item) continue;
    const [id, kind = 'string', ...label] = item.split(':');
    const must = kind.endsWith('!');
    const [type, choices = ''] = kind.replace(/!$/, '').split('=');
    if (!NAME.test(id) || id === 'record')
      throw new Error(`The NocoBase form has a decision that is not a name: ${id}`);
    if (!DECISION_TYPES.includes(type as FormField['type'])) {
      throw new Error(`The type of the decision ${id} is not one of ${DECISION_TYPES.join(', ')}`);
    }
    decisions.push({
      id,
      label: label.join(':') || null,
      type: type as FormField['type'],
      required: must,
      defaultValue: null,
      options:
        type === 'enum'
          ? choices
              .split('|')
              .filter(Boolean)
              .map((choice) => ({ id: choice, name: null }))
          : [],
    });
  }
  return {
    collection,
    fields: names.map((name) => ({ name, required: required.has(name), readOnly: readOnly.has(name) })),
    decisions,
  };
}
