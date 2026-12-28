import { defineCollection } from '@nocobase/database';

// The history of STORY-098: one row for each step a person took on an instance through NocoBase, a user task done
// with its decision and comment, or a process manager's work (assign, suspend, resume, cancel, move) with its reason.
// The decision and comment are business data and stay in NocoBase (decision 0007); the connection log bpmEvents keeps
// field names only. The engine's own history names only its service user, so the person is known only here.
// Read-only through the API.
export default defineCollection({
  name: 'bpmHistory',
  createdAt: true,
  updatedAt: false,
  fields: [
    // nocobase or camunda, as in bpmInstances.
    { type: 'string', name: 'builder' },
    { type: 'string', name: 'instanceId', index: true },
    // task (a user task done), assign, suspend, resume, cancel or move.
    { type: 'string', name: 'kind' },
    // The step of the model, by its ID and name; the step it went to for a move.
    { type: 'string', name: 'stepId' },
    { type: 'string', name: 'stepName' },
    // The user task of the engine.
    { type: 'string', name: 'taskId' },
    { type: 'belongsTo', name: 'user', target: 'users', foreignKey: 'userId', onDelete: 'SET NULL' },
    // The yes-or-no and choice fields of the task's form: [{field, label, type, value}], value the choice's name.
    { type: 'json', name: 'decision' },
    // The text fields of the task's form.
    { type: 'text', name: 'comment' },
    // Why a process manager did it.
    { type: 'text', name: 'reason' },
    // The rest, such as the user a task went to or the steps a move ended.
    { type: 'json', name: 'detail' },
  ],
});
