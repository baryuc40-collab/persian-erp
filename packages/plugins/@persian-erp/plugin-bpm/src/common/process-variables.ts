// The process variables that the plugin sets itself, so a step of a BPMN model can be given to the requester or to
// whoever did an earlier step (STORY-104). The properties panel writes FEEL expressions that read them; the server
// sets them when it starts a process and when a user completes a task in the inbox. Values are NocoBase user IDs as
// strings, the same as the assignee of a task in the engine.

/** The NocoBase user who started the process; set at the start when the workflow has a user. */
export const REQUESTER_VARIABLE = 'requesterId';

/** The variable with the user who completed a step: assignee_<step ID>, with what FEEL does not allow as _. */
export function assigneeVariable(stepId: string) {
  return `assignee_${String(stepId).replace(/[^A-Za-z0-9_]/g, '_')}`;
}
