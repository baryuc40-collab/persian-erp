// The checks of «Check the model» (STORY-103), outside src/ so that the plugin's build does not take their packages
// (bpmn-moddle, bpmnlint, zeebe-bpmn-moddle) as server dependencies of its own: build.config.js bundles this file with
// them into dist/lint-bundle.js, and src/server/lint.ts loads that bundle, or this file from the sources.
//
// «Check the model» of the process designer (STORY-103): the rules of bpmnlint that matter for a process the engine
// runs, and the plugin's own rules for Camunda 8 and NocoBase. Each finding names the element and the rule; the
// plugin translates the message of each rule, so the designer reads Persian whatever bpmnlint says. Findings of the
// category error keep a model from being deployed.

import { BpmnModdle } from 'bpmn-moddle';
// @ts-ignore bpmnlint ships no types for its entry
import { Linter } from 'bpmnlint';
// @ts-ignore
import conditionalFlows from 'bpmnlint/rules/conditional-flows';
// @ts-ignore
import endEventRequired from 'bpmnlint/rules/end-event-required';
// @ts-ignore
import fakeJoin from 'bpmnlint/rules/fake-join';
// @ts-ignore
import labelRequired from 'bpmnlint/rules/label-required';
// @ts-ignore
import noBpmndi from 'bpmnlint/rules/no-bpmndi';
// @ts-ignore
import noDisconnected from 'bpmnlint/rules/no-disconnected';
// @ts-ignore
import noDuplicateSequenceFlows from 'bpmnlint/rules/no-duplicate-sequence-flows';
// @ts-ignore
import noImplicitEnd from 'bpmnlint/rules/no-implicit-end';
// @ts-ignore
import noImplicitSplit from 'bpmnlint/rules/no-implicit-split';
// @ts-ignore
import noImplicitStart from 'bpmnlint/rules/no-implicit-start';
// @ts-ignore
import singleBlankStartEvent from 'bpmnlint/rules/single-blank-start-event';
// @ts-ignore
import startEventRequired from 'bpmnlint/rules/start-event-required';
// @ts-ignore
import superfluousGateway from 'bpmnlint/rules/superfluous-gateway';
import zeebe from 'zeebe-bpmn-moddle/resources/zeebe.json';

type Element = {
  $type: string;
  $instanceOf(type: string): boolean;
  id?: string;
  name?: string;
  [key: string]: any;
};
type Reporter = { report(id: string, message: string): void };
type Rule = { check(node: Element, reporter: Reporter): void };

export type FindingCategory = 'error' | 'warn';

export interface Finding {
  /** The element of the model, or null for the file as a whole. */
  id: string | null;
  /** The element's name in the model; its ID when it has none. */
  name: string | null;
  /** The rule, such as bpmnlint/no-disconnected or bpm/user-task-assignee. */
  rule: string;
  category: FindingCategory;
  /** The English message of the rule, the key of its translation in the plugin's locale. */
  message: string;
  values?: Record<string, unknown>;
}

export interface LintOptions {
  /**
   * The types of service tasks that have a workflow «BPMN service task» in NocoBase. Without the list, a service
   * task only needs a type.
   */
  serviceTaskTypes?: string[] | null;
}

// The message of each rule, by the rule; bpmnlint's own text is English and differs by case.
export const RULE_MESSAGES: Record<string, string> = {
  'bpmnlint/conditional-flows': 'A flow out of this step needs a condition or must be the default flow',
  'bpmnlint/end-event-required': 'The process needs an end event',
  'bpmnlint/fake-join': 'Two flows come into this step without a gateway to join them',
  'bpmnlint/label-required': 'This step needs a name',
  'bpmnlint/no-bpmndi': 'This element is not drawn on the diagram',
  'bpmnlint/no-disconnected': 'This step is not connected to the process',
  'bpmnlint/no-duplicate-sequence-flows': 'Two flows join the same two steps',
  'bpmnlint/no-implicit-end': 'This step ends the process without an end event',
  'bpmnlint/no-implicit-split': 'The flow splits here without a gateway',
  'bpmnlint/no-implicit-start': 'This step starts the process without a start event',
  'bpmnlint/single-blank-start-event': 'The process has more than one plain start event',
  'bpmnlint/start-event-required': 'The process needs a start event',
  'bpmnlint/superfluous-gateway': 'This gateway has one flow in and one flow out and can go',
  'bpm/executable': 'The process must be executable',
  'bpm/process-id': 'The process ID may only have English letters, digits, _ and -, and must start with a letter',
  'bpm/single-process': 'A model must have exactly one process',
  'bpm/user-task-zeebe': 'This user task is not a Camunda user task (zeebe:userTask)',
  'bpm/user-task-assignee': 'This user task has no assignee or candidate role',
  'bpm/service-task-type': 'This service task has no type, so no workflow takes it',
  'bpm/service-task-workflow': 'No enabled workflow «BPMN service task» takes the type {{type}}',
  'bpm/gateway-default': 'This gateway has no default flow',
};

const CATEGORIES: Record<string, FindingCategory> = {
  'bpmnlint/conditional-flows': 'error',
  'bpmnlint/end-event-required': 'error',
  'bpmnlint/fake-join': 'warn',
  'bpmnlint/label-required': 'warn',
  'bpmnlint/no-bpmndi': 'error',
  'bpmnlint/no-disconnected': 'error',
  'bpmnlint/no-duplicate-sequence-flows': 'error',
  'bpmnlint/no-implicit-end': 'error',
  'bpmnlint/no-implicit-split': 'error',
  'bpmnlint/no-implicit-start': 'error',
  'bpmnlint/single-blank-start-event': 'error',
  'bpmnlint/start-event-required': 'error',
  'bpmnlint/superfluous-gateway': 'warn',
  'bpm/executable': 'error',
  'bpm/user-task-zeebe': 'error',
  'bpm/user-task-assignee': 'error',
  'bpm/service-task-type': 'error',
  'bpm/service-task-workflow': 'error',
  'bpm/gateway-default': 'error',
};

/** The process ID is also the file name on the engine, `<processId>.bpmn`, and an XML ID. */
export const PROCESS_ID = /^[A-Za-z][\w-]*$/;

const extensionsOf = (node: Element, type: string): Element[] =>
  (node.extensionElements?.values || []).filter((value: Element) => value.$instanceOf(type));

const filled = (value: unknown) => typeof value === 'string' && value.trim() !== '';

const serviceTaskType = (node: Element) =>
  extensionsOf(node, 'zeebe:TaskDefinition')
    .map((definition) => String(definition.type || '').trim())
    .find(Boolean) || null;

// The plugin's rules; each one checks a node and reports it by its ID. The message comes from RULE_MESSAGES.
const pluginRules: Record<string, (config: LintOptions) => Rule> = {
  executable: () => ({
    check(node, reporter) {
      if (node.$instanceOf('bpmn:Process') && !node.isExecutable) reporter.report(node.id, '');
    },
  }),
  'user-task-zeebe': () => ({
    check(node, reporter) {
      if (node.$instanceOf('bpmn:UserTask') && !extensionsOf(node, 'zeebe:UserTask').length) {
        reporter.report(node.id, '');
      }
    },
  }),
  'user-task-assignee': () => ({
    check(node, reporter) {
      if (!node.$instanceOf('bpmn:UserTask')) return;
      const assigned = extensionsOf(node, 'zeebe:AssignmentDefinition').some(
        (definition) =>
          filled(definition.assignee) || filled(definition.candidateGroups) || filled(definition.candidateUsers),
      );
      if (!assigned) reporter.report(node.id, '');
    },
  }),
  'service-task-type': () => ({
    check(node, reporter) {
      if (node.$instanceOf('bpmn:ServiceTask') && !serviceTaskType(node)) reporter.report(node.id, '');
    },
  }),
  // The message of the report is the type, for the translated message.
  'service-task-workflow': ({ serviceTaskTypes }) => ({
    check(node, reporter) {
      if (!serviceTaskTypes || !node.$instanceOf('bpmn:ServiceTask')) return;
      const type = serviceTaskType(node);
      // An expression such as =topic is only known when the instance runs.
      if (type && !type.startsWith('=') && !serviceTaskTypes.includes(type)) reporter.report(node.id, type);
    },
  }),
  'gateway-default': () => ({
    check(node, reporter) {
      if (!node.$instanceOf('bpmn:ExclusiveGateway') && !node.$instanceOf('bpmn:InclusiveGateway')) return;
      if ((node.outgoing || []).length > 1 && !node.default) reporter.report(node.id, '');
    },
  }),
};

const builtInRules: Record<string, () => Rule> = {
  'conditional-flows': conditionalFlows,
  'end-event-required': endEventRequired,
  'fake-join': fakeJoin,
  'label-required': labelRequired,
  'no-bpmndi': noBpmndi,
  'no-disconnected': noDisconnected,
  'no-duplicate-sequence-flows': noDuplicateSequenceFlows,
  'no-implicit-end': noImplicitEnd,
  'no-implicit-split': noImplicitSplit,
  'no-implicit-start': noImplicitStart,
  'single-blank-start-event': singleBlankStartEvent,
  'start-event-required': startEventRequired,
  'superfluous-gateway': superfluousGateway,
};

const moddle = () => new BpmnModdle({ zeebe });

export interface ParsedModel {
  /** The executable processes of the model; a model of the designer has one. */
  processes: { id: string; name: string | null }[];
  /** Whether the file has a diagram (BPMN DI) with shapes, without which no viewer can show it. */
  hasDiagram: boolean;
  /**
   * The deadlines the properties panel wrote on the steps (STORY-104), the zeebe:property persian-erp:deadline, by
   * step ID, for bpmProcesses.deadlines (STORY-102).
   */
  deadlines: Record<string, string>;
}

const DEADLINE_PROPERTY = 'persian-erp:deadline';

function deadlinesOf(container: Element, deadlines: Record<string, string> = {}) {
  for (const element of container.flowElements || []) {
    if (element.flowElements) deadlinesOf(element, deadlines);
    const properties = (element.extensionElements?.values || []).find((value: Element) =>
      value.$instanceOf('zeebe:Properties'),
    );
    const deadline = (properties?.properties || []).find((item: Element) => item.name === DEADLINE_PROPERTY)?.value;
    if (typeof deadline === 'string' && deadline) deadlines[element.id] = deadline;
  }
  return deadlines;
}

/**
 * Reads a BPMN file; throws when it is not one. A file written by hand may leave out the incoming and outgoing flows
 * of its elements, which only repeat the flows' source and target, and bpmnlint reads them; so they are filled in.
 */
async function read(xml: string) {
  const { rootElement, elementsById } = await moddle().fromXML(xml, 'bpmn:Definitions');
  for (const element of Object.values(elementsById as Record<string, Element>)) {
    if (!element.$instanceOf('bpmn:SequenceFlow')) continue;
    for (const [end, list] of [
      [element.sourceRef, 'outgoing'],
      [element.targetRef, 'incoming'],
    ] as [Element | undefined, string][]) {
      if (!end) continue;
      const flows: Element[] = end[list] || (end[list] = []);
      if (!flows.includes(element)) flows.push(element);
    }
  }
  return { root: rootElement as Element, elementsById: elementsById as Record<string, Element> };
}

/** The processes and the diagram of a BPMN file; null when it is not a BPMN file. */
export async function parseModel(xml: string): Promise<ParsedModel | null> {
  let root: Element;
  try {
    ({ root } = await read(xml));
  } catch {
    return null;
  }
  const processes = (root.rootElements || [])
    .filter((element: Element) => element.$instanceOf('bpmn:Process'))
    .map((element: Element) => ({ id: element.id as string, name: element.name || null }));
  const hasDiagram = (root.diagrams || []).some((diagram: Element) => (diagram.plane?.planeElement || []).length > 0);
  const deadlines: Record<string, string> = {};
  for (const process of root.rootElements || []) {
    if (process.$instanceOf('bpmn:Process')) deadlinesOf(process, deadlines);
  }
  return { processes, hasDiagram, deadlines };
}

/**
 * The findings of a model: those of bpmnlint and the plugin's rules, then those of the model as a whole. An error in
 * the file itself is one finding with no element.
 */
export async function lintModel(xml: string, options: LintOptions = {}): Promise<Finding[]> {
  let root: Element;
  let elementsById: Record<string, Element>;
  try {
    ({ root, elementsById } = await read(xml));
  } catch (error) {
    return [
      {
        id: null,
        name: null,
        rule: 'bpm/xml',
        category: 'error',
        message: 'This is not a BPMN file: {{error}}',
        values: { error: (error as Error).message },
      },
    ];
  }
  const linter = new Linter({
    config: { rules: CATEGORIES },
    resolver: {
      resolveRule: (pkg: string, name: string) =>
        pkg === 'bpmnlint'
          ? builtInRules[name]
          : pkg === 'bpmnlint-plugin-bpm'
          ? () => pluginRules[name](options)
          : null,
      resolveConfig: () => null,
    },
  });
  const reports: Record<string, { id?: string; message: string }[]> = await linter.lint(root);
  const findings: Finding[] = [];
  const processes = (root.rootElements || []).filter((element: Element) => element.$instanceOf('bpmn:Process'));
  if (processes.length !== 1) {
    findings.push({ id: null, name: null, rule: 'bpm/single-process', category: 'error', message: '' });
  } else if (!PROCESS_ID.test(processes[0].id || '')) {
    findings.push({ id: processes[0].id, name: null, rule: 'bpm/process-id', category: 'error', message: '' });
  }
  for (const [name, items] of Object.entries(reports)) {
    // bpmnlint names its own rules without the prefix.
    const rule = name.includes('/') ? name : `bpmnlint/${name}`;
    for (const item of items) {
      findings.push({
        id: item.id || null,
        name: null,
        rule,
        category: CATEGORIES[rule] || 'error',
        message: '',
        ...(rule === 'bpm/service-task-workflow' ? { values: { type: item.message } } : {}),
      });
    }
  }
  for (const finding of findings) {
    finding.message = RULE_MESSAGES[finding.rule];
    const element = finding.id ? elementsById[finding.id] : null;
    finding.name = (element?.name && String(element.name).trim()) || finding.id;
  }
  // Errors first, then in the order of the model.
  return findings.sort((a, b) => (a.category === b.category ? 0 : a.category === 'error' ? -1 : 1));
}
