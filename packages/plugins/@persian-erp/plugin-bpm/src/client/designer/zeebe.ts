// The properties panel of the process designer (STORY-104), as changes to the BPMN model: what the designer picks from
// NocoBase lists becomes the Camunda 8 extensions of decision 0008, section 5, so the file stays standard BPMN that
// Camunda Modeler opens. These functions work on the business objects of bpmn-moddle with the zeebe-bpmn-moddle
// extension, the same objects bpmn-js has for each shape.
//
// - The assignee: zeebe:assignmentDefinition. A role is candidateGroups (decision 0007: the role's name); a user, the
//   requester or the assignee of an earlier step is assignee, the last two as FEEL that reads the variables of
//   src/common/process-variables.ts.
// - The form: zeebe:formDefinition with externalReference nocobase:<collection>/<form>, which STORY-101 opens.
// - The deadline (working days and hours of STORY-102), what happens after it and the decision buttons: zeebe:property
//   items named persian-erp:..., which Camunda keeps and ignores.
// - A service task: zeebe:taskDefinition with the topic of a workflow «BPMN service task».
// - A gateway's flow: a FEEL condition made from a decision, like =approved = true.

import { assigneeVariable, REQUESTER_VARIABLE } from '../../common/process-variables';

/** The part of a moddle instance (bpmn-moddle, or bpmn-js's `moddle` service) these functions use. */
export interface Moddle {
  create(type: string, attrs?: Record<string, unknown>): any;
}

/** A business object of bpmn-moddle: an element of the model. */
export type ModdleElement = any;

export type AssigneeKind = 'role' | 'user' | 'requester' | 'previous';
/** claim: the task goes to a group and one of them takes it; direct: it goes to one user. */
export type AssignmentMode = 'claim' | 'direct';

export interface Assignment {
  kind: AssigneeKind;
  /** The name of the role, for kind role. */
  role?: string;
  /** The ID of the NocoBase user, for kind user. */
  userId?: string;
  /** The ID of the earlier step in the model, for kind previous. */
  step?: string;
}

/** A decision button of a human task: the variable it sets and its value. */
export interface Decision {
  label: string;
  variable: string;
  value: boolean | string;
}

/** After the deadline: alert sends the overdue alert of STORY-099; none only shows the task as late. */
export type AfterDeadline = 'alert' | 'none';

export interface UserTaskSettings {
  assignment: Assignment | null;
  form: FormReference | null;
  /** An ISO 8601 duration of working days and hours, such as P2D or PT4H. */
  deadline: string | null;
  afterDeadline: AfterDeadline;
  decisions: Decision[];
}

export interface FormReference {
  collection: string;
  form: string;
}

export const PROPERTY_PREFIX = 'persian-erp:';
export const DEADLINE_PROPERTY = `${PROPERTY_PREFIX}deadline`;
export const AFTER_DEADLINE_PROPERTY = `${PROPERTY_PREFIX}afterDeadline`;
export const DECISIONS_PROPERTY = `${PROPERTY_PREFIX}decisions`;
const FORM_PREFIX = 'nocobase:';
const SERVICE_TASK_RETRIES = '3';

/** The decisions of a new human task; the labels are keys of the plugin's translations. */
export const DEFAULT_DECISIONS: Decision[] = [
  { label: 'Approve', variable: 'approved', value: true },
  { label: 'Reject', variable: 'approved', value: false },
];

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const DURATION = /^P(?=\d|T\d)(?:(\d+)D)?(?:T(?=\d)(?:(\d+)H)?(?:(\d+)M)?)?$/;

/** Whether a name can be a process variable in FEEL without quoting. */
export const isVariableName = (name: unknown) => typeof name === 'string' && NAME.test(name);

/** Whether a deadline is a duration of days, hours and minutes that the working calendar counts (STORY-102). */
export const isDeadline = (value: unknown) => typeof value === 'string' && DURATION.test(value);

export const is = (element: ModdleElement, type: string) => !!element?.$instanceOf?.(type);

// --- extension elements ---------------------------------------------------------------------------------------------

function extensions(element: ModdleElement): ModdleElement[] {
  return element.extensionElements?.values || [];
}

function extension(element: ModdleElement, type: string): ModdleElement | undefined {
  return extensions(element).find((value) => is(value, type));
}

function ensureExtensions(moddle: Moddle, element: ModdleElement) {
  if (!element.extensionElements) {
    element.extensionElements = moddle.create('bpmn:ExtensionElements', { values: [] });
    element.extensionElements.$parent = element;
  }
  if (!element.extensionElements.values) element.extensionElements.values = [];
  return element.extensionElements;
}

function removeExtension(element: ModdleElement, type: string) {
  const holder = element.extensionElements;
  if (!holder?.values) return;
  holder.values = holder.values.filter((value: ModdleElement) => !is(value, type));
  if (!holder.values.length) element.extensionElements = undefined;
}

function setExtension(moddle: Moddle, element: ModdleElement, type: string, attrs: Record<string, unknown>) {
  const holder = ensureExtensions(moddle, element);
  let value = extension(element, type);
  if (!value) {
    value = moddle.create(type);
    value.$parent = holder;
    holder.values.push(value);
  }
  for (const [key, attr] of Object.entries(attrs)) {
    if (attr === undefined || attr === null || attr === '') delete value[key];
    else value[key] = attr;
  }
  return value;
}

/** The persian-erp:... properties of an element. */
export function getProperty(element: ModdleElement, name: string): string | null {
  const property = extension(element, 'zeebe:Properties')?.properties?.find((item: ModdleElement) => item.name === name);
  return property?.value ?? null;
}

/** Sets or, with null, removes a zeebe:property; other properties of the element stay as they are. */
export function setProperty(moddle: Moddle, element: ModdleElement, name: string, value: string | null) {
  const current = extension(element, 'zeebe:Properties');
  const others = (current?.properties || []).filter((item: ModdleElement) => item.name !== name);
  if (value === null || value === undefined || value === '') {
    if (!current) return;
    if (others.length) current.properties = others;
    else removeExtension(element, 'zeebe:Properties');
    return;
  }
  const holder = setExtension(moddle, element, 'zeebe:Properties', {});
  const property = moddle.create('zeebe:Property', { name, value });
  property.$parent = holder;
  holder.properties = [...others, property];
}

export const COLLECTION_PROPERTY = `${PROPERTY_PREFIX}collection`;

/** The process of a model: its first bpmn:Process (a collaboration's participants are not used here). */
export function processOf(definitions: ModdleElement): ModdleElement | null {
  return (definitions?.rootElements || []).find((root: ModdleElement) => is(root, 'bpmn:Process')) || null;
}

/** The collection of the process's records, whose forms its human tasks open (the business key «collection:id»). */
export function getProcessCollection(definitions: ModdleElement): string | null {
  const process = processOf(definitions);
  return process ? getProperty(process, COLLECTION_PROPERTY) : null;
}

export function setProcessCollection(moddle: Moddle, definitions: ModdleElement, collection: string | null) {
  const process = processOf(definitions);
  if (process) setProperty(moddle, process, COLLECTION_PROPERTY, collection || null);
}

// --- FEEL -----------------------------------------------------------------------------------------------------------

/** A value as a FEEL literal: true, false, or a string in double quotes. */
export function feelLiteral(value: boolean | string) {
  if (typeof value === 'boolean') return String(value);
  return `"${String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

/** The condition of a flow for a decision, like =approved = true. */
export function decisionCondition(decision: Pick<Decision, 'variable' | 'value'>) {
  if (!isVariableName(decision.variable)) throw new Error(`Not a variable name: ${decision.variable}`);
  return `=${decision.variable} = ${feelLiteral(decision.value)}`;
}

const CONDITION = /^=\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(true|false|"((?:[^"\\]|\\.)*)")\s*$/;

/** The decision of a condition this panel wrote; null for any other expression. */
export function parseDecisionCondition(body: unknown): Pick<Decision, 'variable' | 'value'> | null {
  const match = typeof body === 'string' ? CONDITION.exec(body) : null;
  if (!match) return null;
  const value = match[3] !== undefined ? match[3].replace(/\\(.)/g, '$1') : match[2] === 'true';
  return { variable: match[1], value };
}

// --- human tasks ----------------------------------------------------------------------------------------------------

const PREVIOUS = /^=\s*assignee_([A-Za-z0-9_]+)\s*$/;
const REQUESTER = new RegExp(`^=\\s*${REQUESTER_VARIABLE}\\s*$`);

/** The assignee of a human task as the panel shows it; null when it has none or one the panel did not write. */
export function getAssignment(element: ModdleElement, steps: ModdleElement[] = []): Assignment | null {
  const definition = extension(element, 'zeebe:AssignmentDefinition');
  if (!definition) return null;
  const groups = definition.candidateGroups as string | undefined;
  if (groups && !groups.startsWith('=')) return { kind: 'role', role: groups.split(',')[0].trim() };
  const assignee = definition.assignee as string | undefined;
  if (!assignee) return null;
  if (REQUESTER.test(assignee)) return { kind: 'requester' };
  const previous = PREVIOUS.exec(assignee);
  if (previous) {
    const step = steps.find((item) => assigneeVariable(item.id) === `assignee_${previous[1]}`);
    return { kind: 'previous', step: step?.id ?? previous[1] };
  }
  if (assignee.startsWith('=')) return null;
  return { kind: 'user', userId: assignee };
}

/** How the task is given: a role goes to the group to claim; the rest go straight to one user. */
export const assignmentMode = (assignment: Assignment | null): AssignmentMode | null =>
  !assignment ? null : assignment.kind === 'role' ? 'claim' : 'direct';

/** Writes the assignee of a human task; null removes it. */
export function setAssignment(moddle: Moddle, element: ModdleElement, assignment: Assignment | null) {
  if (!assignment) {
    removeExtension(element, 'zeebe:AssignmentDefinition');
    return;
  }
  let attrs: Record<string, string | undefined>;
  switch (assignment.kind) {
    case 'role':
      if (!assignment.role) throw new Error('A role assignment needs the role');
      attrs = { candidateGroups: assignment.role, assignee: undefined, candidateUsers: undefined };
      break;
    case 'user':
      if (!assignment.userId) throw new Error('A user assignment needs the user');
      attrs = { assignee: String(assignment.userId), candidateGroups: undefined, candidateUsers: undefined };
      break;
    case 'requester':
      attrs = { assignee: `=${REQUESTER_VARIABLE}`, candidateGroups: undefined, candidateUsers: undefined };
      break;
    case 'previous':
      if (!assignment.step) throw new Error('A previous-step assignment needs the step');
      attrs = { assignee: `=${assigneeVariable(assignment.step)}`, candidateGroups: undefined, candidateUsers: undefined };
      break;
    default:
      throw new Error(`Unknown assignee kind: ${(assignment as Assignment).kind}`);
  }
  setExtension(moddle, element, 'zeebe:AssignmentDefinition', attrs);
}

export function getForm(element: ModdleElement): FormReference | null {
  const reference = extension(element, 'zeebe:FormDefinition')?.externalReference as string | undefined;
  if (!reference?.startsWith(FORM_PREFIX)) return null;
  const [collection, ...rest] = reference.slice(FORM_PREFIX.length).split('/');
  return collection && rest.length ? { collection, form: rest.join('/') } : null;
}

/** Links a human task to a form of NocoBase; null removes the link. */
export function setForm(moddle: Moddle, element: ModdleElement, form: FormReference | null) {
  if (!form) {
    removeExtension(element, 'zeebe:FormDefinition');
    return;
  }
  setExtension(moddle, element, 'zeebe:FormDefinition', {
    externalReference: `${FORM_PREFIX}${form.collection}/${form.form}`,
    formId: undefined,
    formKey: undefined,
  });
}

export function getDecisions(element: ModdleElement): Decision[] {
  const raw = getProperty(element, DECISIONS_PROPERTY);
  if (!raw) return [];
  try {
    const list = JSON.parse(raw);
    return Array.isArray(list)
      ? list.filter((item) => item && typeof item.label === 'string' && isVariableName(item.variable))
      : [];
  } catch {
    return [];
  }
}

export function getUserTask(element: ModdleElement, steps: ModdleElement[] = []): UserTaskSettings {
  const after = getProperty(element, AFTER_DEADLINE_PROPERTY);
  return {
    assignment: getAssignment(element, steps),
    form: getForm(element),
    deadline: getProperty(element, DEADLINE_PROPERTY),
    afterDeadline: after === 'none' ? 'none' : 'alert',
    decisions: getDecisions(element),
  };
}

/**
 * Writes what the panel shows for a human task. The task is always a Camunda user task (zeebe:userTask), which Camunda
 * 8 needs for the user task API the inbox uses.
 */
export function setUserTask(moddle: Moddle, element: ModdleElement, settings: Partial<UserTaskSettings>) {
  if (!is(element, 'bpmn:UserTask')) throw new Error(`Not a user task: ${element?.id}`);
  if (!extension(element, 'zeebe:UserTask')) setExtension(moddle, element, 'zeebe:UserTask', {});
  if ('assignment' in settings) setAssignment(moddle, element, settings.assignment ?? null);
  if ('form' in settings) setForm(moddle, element, settings.form ?? null);
  if ('deadline' in settings) {
    if (settings.deadline && !isDeadline(settings.deadline)) throw new Error(`Not a deadline: ${settings.deadline}`);
    setProperty(moddle, element, DEADLINE_PROPERTY, settings.deadline || null);
  }
  if ('afterDeadline' in settings) {
    setProperty(moddle, element, AFTER_DEADLINE_PROPERTY, settings.afterDeadline === 'none' ? 'none' : null);
  }
  if ('decisions' in settings) {
    const decisions = (settings.decisions || []).filter((item) => item.label && isVariableName(item.variable));
    setProperty(
      moddle,
      element,
      DECISIONS_PROPERTY,
      decisions.length
        ? JSON.stringify(decisions.map(({ label, variable, value }) => ({ label, variable, value })))
        : null,
    );
  }
}

// --- service tasks --------------------------------------------------------------------------------------------------

export function getServiceTaskTopic(element: ModdleElement): string | null {
  return extension(element, 'zeebe:TaskDefinition')?.type ?? null;
}

/** Runs a workflow «BPMN service task» at this service task: its topic is the type of the task definition. */
export function setServiceTaskTopic(moddle: Moddle, element: ModdleElement, topic: string | null) {
  if (!topic) {
    removeExtension(element, 'zeebe:TaskDefinition');
    return;
  }
  const current = extension(element, 'zeebe:TaskDefinition');
  setExtension(moddle, element, 'zeebe:TaskDefinition', {
    type: topic,
    retries: current?.retries || SERVICE_TASK_RETRIES,
  });
}

// --- gateways -------------------------------------------------------------------------------------------------------

function flowElements(definitions: ModdleElement): ModdleElement[] {
  const all: ModdleElement[] = [];
  const walk = (container: ModdleElement) => {
    for (const element of container?.flowElements || []) {
      all.push(element);
      if (element.flowElements) walk(element);
    }
  };
  for (const root of definitions?.rootElements || []) walk(root);
  return all;
}

/** The steps of a model: its human and service tasks, in the order of the file. */
export function stepsOf(definitions: ModdleElement) {
  return flowElements(definitions).filter((element) => is(element, 'bpmn:Task'));
}

/** The flows into an element, from the process itself: a file may leave out bpmn:incoming. */
function incoming(element: ModdleElement): ModdleElement[] {
  const siblings: ModdleElement[] = element?.$parent?.flowElements || [];
  const flows = siblings.filter((item) => is(item, 'bpmn:SequenceFlow') && item.targetRef === element);
  for (const flow of element?.incoming || []) if (!flows.includes(flow)) flows.push(flow);
  return flows;
}

/**
 * The decisions a gateway can branch on: those of the human tasks that come before it, found by walking back through
 * the flows and other gateways (not through other tasks, whose decisions an earlier gateway used). The same decision
 * of two tasks is listed once.
 */
export function decisionsBefore(gateway: ModdleElement) {
  const seen = new Set<ModdleElement>();
  const found: { task: ModdleElement; decision: Decision }[] = [];
  const keys = new Set<string>();
  const walk = (element: ModdleElement) => {
    for (const flow of incoming(element)) {
      const source = flow.sourceRef;
      if (!source || seen.has(source)) continue;
      seen.add(source);
      if (is(source, 'bpmn:UserTask')) {
        for (const decision of getDecisions(source)) {
          const key = `${decision.variable}=${feelLiteral(decision.value)}`;
          if (keys.has(key)) continue;
          keys.add(key);
          found.push({ task: source, decision });
        }
      } else if (is(source, 'bpmn:Gateway')) {
        walk(source);
      }
    }
  };
  walk(gateway);
  return found;
}

export function getFlowDecision(flow: ModdleElement) {
  return parseDecisionCondition(flow.conditionExpression?.body);
}

/** Writes the condition of a gateway's outgoing flow from a decision; null removes it. */
export function setFlowDecision(moddle: Moddle, flow: ModdleElement, decision: Pick<Decision, 'variable' | 'value'> | null) {
  if (!decision) {
    flow.conditionExpression = undefined;
    return;
  }
  const expression = moddle.create('bpmn:FormalExpression', { body: decisionCondition(decision) });
  expression.$parent = flow;
  flow.conditionExpression = expression;
}

// --- the model as a whole -------------------------------------------------------------------------------------------

/** The deadlines of the steps for bpmProcesses.deadlines (STORY-102), by step ID. */
export function deadlinesOf(definitions: ModdleElement) {
  const deadlines: Record<string, string> = {};
  for (const step of stepsOf(definitions)) {
    const deadline = getProperty(step, DEADLINE_PROPERTY);
    if (deadline && isDeadline(deadline)) deadlines[step.id] = deadline;
  }
  return deadlines;
}

export interface ModelIssue {
  elementId: string;
  name: string | null;
  /** A key of the plugin's translations. */
  message: string;
  params?: Record<string, string>;
}

/**
 * The checks of the panel for «Check model» (STORY-103): what it points at in NocoBase is still there. roles are the
 * names of the roles; topics, those of the enabled workflows «BPMN service task». A list left out is not checked.
 */
export function checkReferences(definitions: ModdleElement, lists: { roles?: string[]; topics?: string[] }) {
  const issues: ModelIssue[] = [];
  const roles = lists.roles && new Set(lists.roles);
  const topics = lists.topics && new Set(lists.topics);
  const steps = stepsOf(definitions);
  const ids = new Set(steps.map((step) => step.id));
  for (const step of steps) {
    const base = { elementId: step.id, name: step.name || null };
    if (is(step, 'bpmn:UserTask')) {
      const groups = extension(step, 'zeebe:AssignmentDefinition')?.candidateGroups as string | undefined;
      if (roles && groups && !groups.startsWith('=')) {
        for (const role of groups.split(',').map((item) => item.trim()).filter(Boolean)) {
          if (!roles.has(role)) issues.push({ ...base, message: 'The role of this step no longer exists', params: { role } });
        }
      }
      const assignment = getAssignment(step, steps);
      if (assignment?.kind === 'previous' && !ids.has(assignment.step)) {
        issues.push({ ...base, message: 'The earlier step of this assignee no longer exists' });
      }
      const deadline = getProperty(step, DEADLINE_PROPERTY);
      if (deadline && !isDeadline(deadline)) issues.push({ ...base, message: 'The deadline of this step is not valid' });
    }
    if (topics && is(step, 'bpmn:ServiceTask')) {
      const topic = getServiceTaskTopic(step);
      if (topic && !topics.has(topic)) {
        issues.push({ ...base, message: 'The workflow of this step no longer exists', params: { topic } });
      }
    }
  }
  return issues;
}
