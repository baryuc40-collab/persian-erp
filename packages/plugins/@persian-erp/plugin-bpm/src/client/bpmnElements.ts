// What the process page reads from a BPMN model (STORY-097): the step an element of bpmn-js stands for, and the
// names of the model's elements.

export interface DiagramElement {
  id: string;
  type: string;
  /** The element a label belongs to, on a label of bpmn-js. */
  labelTarget?: DiagramElement;
}

/** The elements an instance waits at: activities, events and gateways; not a pool, a lane, a flow or an annotation. */
const STEP_TYPES = /^bpmn:(\w*Task|\w*Event|\w*Gateway|SubProcess|AdHocSubProcess|Transaction|CallActivity)$/;

/** The step that was clicked, or that owns the label that was clicked; null for anything else. */
export const stepOf = (element: DiagramElement | null | undefined) => {
  const target = element?.labelTarget ?? element;
  return target && STEP_TYPES.test(target.type) ? target.id : null;
};

/** The names of the elements of a BPMN model, by their IDs; none for a model that does not parse. */
export function namesOf(xml: string | null | undefined) {
  const names = new Map<string, string>();
  if (!xml) return names;
  const model = new DOMParser().parseFromString(xml, 'application/xml');
  if (model.getElementsByTagName('parsererror').length) return names;
  for (const element of Array.from(model.getElementsByTagName('*'))) {
    const id = element.getAttribute('id');
    const name = element.getAttribute('name');
    if (id && name && !names.has(id)) names.set(id, name);
  }
  return names;
}
