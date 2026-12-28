// The pairs of a migration between two versions of a BPMN process (STORY-105): the elements of each model, the
// pairs made from the same IDs, and the rules of Camunda 8.10 a pair or an instance has to follow, each with a message
// the plugin translates. The engine checks again when it migrates; these checks let the preview tell why before.
// Rules: https://docs.camunda.io/docs/components/concepts/process-instance-migration (8.10), listed in STORY-105.

import { MigrationMapping } from './engine';

export interface ModelElement {
  id: string;
  name: string | null;
  /** The BPMN element, such as userTask or boundaryEvent; a sub-process started by an event is eventSubProcess. */
  type: string;
  /** The sub-process (embedded, ad-hoc, transaction or event) the element is in; null at the top of the process. */
  parent: string | null;
  /** The activity a boundary event is attached to. */
  attachedTo: string | null;
  /** The kind of a catch or throw event: timer, message, signal, error, escalation, conditional, compensate, link. */
  event: string | null;
  /** The message name of a message event. */
  messageName: string | null;
  /** parallel or sequential for an activity that runs once for each item of a list. */
  multiInstance: 'parallel' | 'sequential' | null;
  /** camunda for a Camunda user task (zeebe:userTask), job for a user task done by a job worker. */
  userTask: 'camunda' | 'job' | null;
  /** The sequence flows that come into it, for the joining gateways. */
  incoming: number;
}

/** A message the plugin translates, with what fills its placeholders. */
export interface Problem {
  message: string;
  values: Record<string, unknown>;
}

const FLOW_NODES = new Set([
  'task',
  'userTask',
  'serviceTask',
  'sendTask',
  'receiveTask',
  'scriptTask',
  'businessRuleTask',
  'manualTask',
  'callActivity',
  'subProcess',
  'adHocSubProcess',
  'transaction',
  'startEvent',
  'endEvent',
  'intermediateCatchEvent',
  'intermediateThrowEvent',
  'boundaryEvent',
  'exclusiveGateway',
  'parallelGateway',
  'inclusiveGateway',
  'eventBasedGateway',
  'complexGateway',
]);
const CONTAINERS = new Set(['subProcess', 'adHocSubProcess', 'transaction', 'eventSubProcess']);
const EVENTS = new Set(['startEvent', 'endEvent', 'intermediateCatchEvent', 'intermediateThrowEvent', 'boundaryEvent']);
// Events an instance waits on; Camunda pairs each of them with one event of the target at most.
const CATCH_EVENTS = new Set(['intermediateCatchEvent', 'boundaryEvent', 'startEvent']);
const DEFINITIONS: Record<string, string> = {
  timerEventDefinition: 'timer',
  messageEventDefinition: 'message',
  signalEventDefinition: 'signal',
  errorEventDefinition: 'error',
  escalationEventDefinition: 'escalation',
  conditionalEventDefinition: 'conditional',
  compensateEventDefinition: 'compensate',
  linkEventDefinition: 'link',
  terminateEventDefinition: 'terminate',
};

const decode = (text: string) =>
  text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&amp;/g, '&');

const attributesOf = (text: string): Record<string, string> =>
  Object.fromEntries(
    Array.from(text.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g), ([, name, a, b]) => [
      name,
      decode(a ?? b ?? ''),
    ]),
  );

/**
 * The elements of one process of a BPMN model, nested sub-processes included. A small reader of the tags is enough:
 * the models are ones the engine took, so they are well formed.
 */
export function parseModel(xml: string, processId?: string | null): ModelElement[] {
  const text = xml.replace(/<!--[\s\S]*?-->/g, '').replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, '');
  const messages = new Map<string, string>();
  const elements = new Map<string, ModelElement>();
  const incoming = new Map<string, number>();
  // The open tags inside the process, with the element each one is, when it is one.
  const stack: { tag: string; element: ModelElement | null }[] = [];
  let inside = false;
  let done = false;
  for (const [, closing, tag, rawAttributes, selfClosing] of text.matchAll(
    /<(\/?)(?:[\w-]+:)?([\w-]+)((?:\s+[^>]*?)?)\s*(\/?)>/g,
  )) {
    if (tag === 'xml') continue;
    const attrs = closing ? {} : attributesOf(rawAttributes);
    // The messages are children of the definitions, before or after the process: bpmn-js writes them after it.
    if (!closing && tag === 'message' && !inside && attrs.id) {
      messages.set(attrs.id, attrs.name || attrs.id);
      continue;
    }
    if (done) continue;
    if (tag === 'process' && !closing) {
      if (!inside && (!processId || attrs.id === processId) && !elements.size) inside = !selfClosing;
      continue;
    }
    if (tag === 'process' && closing) {
      if (inside) done = true;
      inside = false;
      continue;
    }
    if (!inside) continue;
    if (closing) {
      const at = stack.map((entry) => entry.tag).lastIndexOf(tag);
      if (at >= 0) stack.length = at;
      continue;
    }
    const nearest = (test: (element: ModelElement) => boolean) =>
      [...stack].reverse().find((entry) => entry.element && test(entry.element))?.element ?? null;
    let element: ModelElement | null = null;
    if (FLOW_NODES.has(tag) && attrs.id) {
      const type = tag === 'subProcess' && attrs.triggeredByEvent === 'true' ? 'eventSubProcess' : tag;
      element = {
        id: attrs.id,
        name: attrs.name || null,
        type,
        parent: nearest((e) => CONTAINERS.has(e.type))?.id ?? null,
        attachedTo: attrs.attachedToRef || null,
        event: null,
        messageName: null,
        multiInstance: null,
        userTask: tag === 'userTask' ? 'job' : null,
        incoming: 0,
      };
      elements.set(element.id, element);
    } else if (tag === 'sequenceFlow' && attrs.targetRef) {
      incoming.set(attrs.targetRef, (incoming.get(attrs.targetRef) || 0) + 1);
    } else if (DEFINITIONS[tag]) {
      const event = nearest((e) => EVENTS.has(e.type));
      if (event) {
        event.event = DEFINITIONS[tag];
        if (tag === 'messageEventDefinition' && attrs.messageRef) event.messageName = attrs.messageRef;
      }
    } else if (tag === 'multiInstanceLoopCharacteristics') {
      const activity = stack[stack.length - 1]?.element;
      if (activity) activity.multiInstance = attrs.isSequential === 'true' ? 'sequential' : 'parallel';
    } else if (tag === 'userTask' && rawAttributes !== undefined) {
      // zeebe:userTask inside a bpmn:userTask: its local name is the same, but it has no ID.
      const task = nearest((e) => e.type === 'userTask');
      if (task) task.userTask = 'camunda';
    }
    if (!selfClosing) stack.push({ tag, element });
  }
  for (const element of elements.values()) {
    element.incoming = incoming.get(element.id) || 0;
    if (element.messageName) element.messageName = messages.get(element.messageName) ?? element.messageName;
  }
  return [...elements.values()];
}

/** Pairs each element of the source with the element of the target that has its ID and its kind. */
export function autoMapping(source: ModelElement[], target: ModelElement[]): MigrationMapping[] {
  const targets = new Map(target.map((element) => [element.id, element]));
  return source
    .filter((element) => {
      const twin = targets.get(element.id);
      return twin && twin.type === element.type && !pairProblems(element, twin).length;
    })
    .map((element) => ({ source: element.id, target: element.id }));
}

const label = (element: ModelElement | undefined, id: string) => element?.name || id;

/** What keeps one element from becoming another, by itself. */
function pairProblems(source: ModelElement, target: ModelElement): Problem[] {
  const values = { source: label(source, source.id), target: label(target, target.id) };
  const problems: Problem[] = [];
  if (source.type !== target.type) {
    problems.push({ message: '«{{source}}» and «{{target}}» are not the same kind of step', values });
    return problems;
  }
  if (source.userTask === 'camunda' && target.userTask === 'job') {
    problems.push({ message: 'A Camunda user task cannot become a job worker user task: «{{target}}»', values });
  }
  if ((source.multiInstance || null) !== (target.multiInstance || null)) {
    problems.push({
      message: '«{{source}}» and «{{target}}» do not run for a list the same way (parallel or one after another)',
      values,
    });
  }
  if (source.event !== target.event) {
    problems.push({ message: 'The events «{{source}}» and «{{target}}» are not of the same kind', values });
  }
  return problems;
}

/**
 * The problems of a set of pairs, by the source element they belong to; a pair with none can be used. Pairs whose
 * element is not in the source are left out.
 */
export function mappingProblems(
  source: ModelElement[],
  target: ModelElement[],
  mappings: MigrationMapping[],
  targetVersion: number | string,
): Map<string, Problem[]> {
  const sources = new Map(source.map((element) => [element.id, element]));
  const targets = new Map(target.map((element) => [element.id, element]));
  const pairs = new Map(mappings.map((pair) => [pair.source, pair.target]));
  const problems = new Map<string, Problem[]>();
  const add = (id: string, problem: Problem) => problems.set(id, [...(problems.get(id) || []), problem]);
  // How many events of the source go to each event of the target.
  const eventTargets = new Map<string, string[]>();
  for (const [sourceId, targetId] of pairs) {
    const from = sources.get(sourceId);
    if (!from) continue;
    const to = targets.get(targetId);
    const values = { source: label(from, sourceId), target: label(to, targetId), version: targetVersion };
    if (!to) {
      add(sourceId, { message: 'The step {{target}} is not in version {{version}}', values });
      continue;
    }
    for (const problem of pairProblems(from, to)) add(sourceId, problem);
    // The sub-process around it has to be the pair of the one around the target: nothing moves in or out of one.
    const parentPair = from.parent ? pairs.get(from.parent) ?? null : null;
    if ((parentPair ?? null) !== (to.parent ?? null) || (from.parent && !parentPair)) {
      add(sourceId, { message: '«{{source}}» cannot move into or out of a sub-process', values });
    }
    if (from.type === 'boundaryEvent' && from.attachedTo && pairs.get(from.attachedTo) !== to.attachedTo) {
      add(sourceId, {
        message: 'The boundary event «{{source}}» has to stay on the pair of the step it is attached to',
        values,
      });
    }
    if (['parallelGateway', 'inclusiveGateway'].includes(from.type) && to.incoming < from.incoming) {
      add(sourceId, { message: 'The gateway «{{target}}» needs as many incoming flows as «{{source}}»', values });
    }
    if (CATCH_EVENTS.has(from.type)) eventTargets.set(targetId, [...(eventTargets.get(targetId) || []), sourceId]);
  }
  for (const [targetId, sourceIds] of eventTargets) {
    if (sourceIds.length < 2) continue;
    for (const sourceId of sourceIds) {
      add(sourceId, {
        message: 'Two events cannot go to the same event «{{target}}»',
        values: { target: label(targets.get(targetId), targetId) },
      });
    }
  }
  return problems;
}

/**
 * The pairs the engine gets: those without a problem, and whose sub-process, or the step a boundary event is on, is
 * among them too. A pair left out counts as no pair: an instance waiting at its step cannot move, and Operaton, which
 * checks the whole plan for each instance, does not refuse the others for it. A multi-instance pair says so, for
 * Operaton's multi-instance body.
 */
export function enginePairs(
  source: ModelElement[],
  mappings: MigrationMapping[],
  problems: Map<string, Problem[]>,
): MigrationMapping[] {
  const sources = new Map(source.map((element) => [element.id, element]));
  const kept = new Map(
    mappings
      .filter((pair) => sources.has(pair.source) && !problems.get(pair.source)?.length)
      .map((pair) => [pair.source, pair]),
  );
  // Leaving one pair out can leave out those inside it, and those inside them.
  for (let changed = true; changed; ) {
    changed = false;
    for (const id of [...kept.keys()]) {
      const element = sources.get(id);
      const needs = [element.parent, element.type === 'boundaryEvent' ? element.attachedTo : null];
      if (needs.some((other) => other && !kept.has(other))) {
        kept.delete(id);
        changed = true;
      }
    }
  }
  return [...kept.values()].map((pair) =>
    sources.get(pair.source).multiInstance ? { ...pair, multiInstance: true } : pair,
  );
}

/**
 * Why an instance waiting at these elements cannot move with these pairs; empty when it can. Each element where it
 * waits needs a pair without problems, and an event waiting for a message keeps its name only through a pair.
 */
export function instanceProblems(
  active: string[],
  source: ModelElement[],
  target: ModelElement[],
  mappings: MigrationMapping[],
  problems: Map<string, Problem[]>,
  targetVersion: number | string,
): Problem[] {
  const sources = new Map(source.map((element) => [element.id, element]));
  const pairs = new Map(mappings.map((pair) => [pair.source, pair.target]));
  const result: Problem[] = [];
  for (const id of active) {
    const element = sources.get(id);
    // The process itself, or an element the engine names that the model does not: nothing to pair.
    if (!element) continue;
    if (!pairs.has(id)) {
      result.push({
        message: 'The step «{{step}}» has no pair in version {{version}}',
        values: { step: label(element, id), version: targetVersion },
      });
      continue;
    }
    result.push(...(problems.get(id) || []));
    if (element.event === 'message' && element.messageName) {
      const paired = pairs.get(id);
      const twin = target.find(
        (other) => other.messageName === element.messageName && other.id !== paired && CATCH_EVENTS.has(other.type),
      );
      if (twin) {
        result.push({
          message: 'The event «{{step}}» waits for the message {{message}}, which «{{target}}» also waits for',
          values: { step: label(element, id), message: element.messageName, target: label(twin, twin.id) },
        });
      }
    }
  }
  // The same problem once, even when two elements share it.
  const seen = new Set<string>();
  return result.filter((problem) => {
    const key = JSON.stringify(problem);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
