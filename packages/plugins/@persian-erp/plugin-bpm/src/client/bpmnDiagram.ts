// The diagram of a BPMN model for the instance page (STORY-098), read from the model's own layout (BPMN DI): the
// shapes with their bounds and the sequence flows with their waypoints. No editor library is needed to show a path;
// the BPMN editor of STORY-103 brings bpmn-js. The canvas stays left to right, as the model was drawn (EPIC-021).

export type ShapeKind = 'event' | 'gateway' | 'task' | 'other';

export interface DiagramShape {
  id: string;
  /** The element's tag, such as userTask or exclusiveGateway. */
  type: string;
  kind: ShapeKind;
  name: string | null;
  x: number;
  y: number;
  width: number;
  height: number;
  /** An end event, drawn with a thick border. */
  end: boolean;
  /** A boundary event, drawn on its task. */
  boundary: boolean;
}

export interface DiagramEdge {
  id: string;
  name: string | null;
  source: string | null;
  target: string | null;
  points: { x: number; y: number }[];
}

export interface Diagram {
  shapes: DiagramShape[];
  edges: DiagramEdge[];
  box: { x: number; y: number; width: number; height: number };
}

/** Where an instance has been, as the server gives it (bpmInstances:detail). */
export interface PathElement {
  id: string;
  elementId: string;
  name: string | null;
  type: string | null;
  state: 'active' | 'completed' | 'terminated';
  startedAt: string | null;
  endedAt: string | null;
}

export type ShapeState = 'done' | 'current' | 'terminated' | 'none';

const local = (element: Element) => element.localName || element.nodeName.replace(/^.*:/, '');

const kindOf = (type: string): ShapeKind => {
  if (/Event$/.test(type)) return 'event';
  if (/Gateway$/.test(type)) return 'gateway';
  if (/(Task|^task|callActivity|subProcess|transaction)$/i.test(type)) return 'task';
  return 'other';
};

const number = (value: string | null) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
};

/** The shapes and flows of a model's first diagram; null when the model has no layout or is not XML. */
export function parseDiagram(xml: string | null | undefined): Diagram | null {
  if (!xml || typeof DOMParser === 'undefined') return null;
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length) return null;
  const all = Array.from(doc.getElementsByTagName('*'));
  const byId = new Map<string, Element>();
  for (const element of all) {
    const id = element.getAttribute('id');
    if (id && !/^(BPMNShape|BPMNEdge|BPMNPlane|BPMNDiagram)$/.test(local(element))) byId.set(id, element);
  }
  const shapes: DiagramShape[] = [];
  const edges: DiagramEdge[] = [];
  for (const element of all) {
    const tag = local(element);
    const ref = element.getAttribute('bpmnElement');
    if (!ref) continue;
    const model = byId.get(ref);
    if (tag === 'BPMNShape') {
      const bounds = Array.from(element.getElementsByTagName('*')).find((child) => local(child) === 'Bounds');
      if (!bounds || !model) continue;
      const type = local(model);
      // Lanes, pools and the process itself are not drawn.
      if (/^(participant|lane|process)$/.test(type)) continue;
      shapes.push({
        id: ref,
        type,
        kind: kindOf(type),
        name: model.getAttribute('name'),
        x: number(bounds.getAttribute('x')),
        y: number(bounds.getAttribute('y')),
        width: number(bounds.getAttribute('width')),
        height: number(bounds.getAttribute('height')),
        end: type === 'endEvent',
        boundary: type === 'boundaryEvent',
      });
    } else if (tag === 'BPMNEdge') {
      const points = Array.from(element.getElementsByTagName('*'))
        .filter((child) => local(child) === 'waypoint')
        .map((point) => ({ x: number(point.getAttribute('x')), y: number(point.getAttribute('y')) }));
      if (points.length < 2) continue;
      edges.push({
        id: ref,
        name: model?.getAttribute('name') ?? null,
        source: model?.getAttribute('sourceRef') ?? null,
        target: model?.getAttribute('targetRef') ?? null,
        points,
      });
    }
  }
  if (!shapes.length) return null;
  const xs = [...shapes.flatMap((s) => [s.x, s.x + s.width]), ...edges.flatMap((e) => e.points.map((p) => p.x))];
  const ys = [...shapes.flatMap((s) => [s.y, s.y + s.height + 24]), ...edges.flatMap((e) => e.points.map((p) => p.y))];
  const pad = 24;
  const x = Math.min(...xs) - pad;
  const y = Math.min(...ys) - pad;
  return {
    shapes,
    edges,
    box: { x, y, width: Math.max(...xs) + pad - x, height: Math.max(...ys) + pad - y },
  };
}

/**
 * The state of each element on the diagram: current where the instance waits now, done where it has been, terminated
 * where it was stopped (by a move or a cancel); and the flows it took. Camunda 8 gives the flows; for Operaton and
 * NocoBase a flow counts as taken when its source ran to its end and its target ran after it.
 */
export function pathStates(diagram: Diagram | null, elements: PathElement[], flows: string[] | null) {
  const states = new Map<string, ShapeState>();
  for (const element of elements) {
    const before = states.get(element.elementId);
    const now: ShapeState =
      element.state === 'active' ? 'current' : element.state === 'completed' ? 'done' : 'terminated';
    // One run that waits wins over runs that ended; one that completed over one that was stopped.
    if (before === 'current' || (before === 'done' && now === 'terminated')) continue;
    states.set(element.elementId, now);
  }
  let taken: Set<string>;
  if (flows) {
    taken = new Set(flows);
  } else {
    taken = new Set();
    for (const edge of diagram?.edges ?? []) {
      const source = edge.source && states.get(edge.source);
      const target = edge.target && states.get(edge.target);
      if (source === 'done' && target && target !== 'none') taken.add(edge.id);
    }
  }
  return { states, taken };
}

/** A workflow of NocoBase in the order its nodes run: each chain from its first node, branches after their node. */
export function workflowOrder<
  T extends {
    id: number | string;
    upstreamId: number | string | null;
    downstreamId: number | string | null;
    branchIndex: number | null;
  }
>(nodes: T[]): { node: T; depth: number }[] {
  const byId = new Map(nodes.map((node) => [String(node.id), node]));
  const branches = new Map<string, T[]>();
  for (const node of nodes) {
    if (node.branchIndex !== null && node.branchIndex !== undefined && node.upstreamId !== null) {
      const list = branches.get(String(node.upstreamId)) || [];
      list.push(node);
      branches.set(String(node.upstreamId), list);
    }
  }
  const seen = new Set<string>();
  const order: { node: T; depth: number }[] = [];
  const walk = (start: T | undefined, depth: number) => {
    for (let node = start; node && !seen.has(String(node.id)); node = byId.get(String(node.downstreamId))) {
      seen.add(String(node.id));
      order.push({ node, depth });
      for (const branch of (branches.get(String(node.id)) || []).sort(
        (a, b) => (a.branchIndex ?? 0) - (b.branchIndex ?? 0),
      )) {
        walk(branch, depth + 1);
      }
    }
  };
  walk(
    nodes.find((node) => node.upstreamId === null || node.upstreamId === undefined),
    0,
  );
  for (const node of nodes) if (!seen.has(String(node.id))) walk(node, 0);
  return order;
}
