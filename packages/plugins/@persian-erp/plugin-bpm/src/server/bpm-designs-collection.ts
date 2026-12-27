import { defineCollection } from '@nocobase/database';

// The BPMN models of the process designer (STORY-103): one row for each process, with its draft and what was last
// deployed of it. A draft is saved here and never goes to the engine; «Deploy a new version» sends it as
// `<processId>.bpmn`, the same name each time, so the engine makes a new version only when the model changed.
export default defineCollection({
  name: 'bpmDesigns',
  createdBy: true,
  updatedBy: true,
  createdAt: true,
  updatedAt: true,
  fields: [
    // The ID of the process in the model, also the name of its file on the engine. Set by the plugin from the file.
    { type: 'string', name: 'processId', unique: true },
    { type: 'string', name: 'title' },
    // The draft: a BPMN 2.0 file with its diagram (BPMN DI) and the zeebe: extensions of Camunda 8.
    { type: 'text', name: 'xml' },
    // draft: changed since the last deployment, or never deployed; deployed: the same as the last deployment.
    { type: 'string', name: 'status', defaultValue: 'draft' },
    // The engine's version of the process after the last deployment.
    { type: 'integer', name: 'version' },
    { type: 'string', name: 'deploymentId' },
    { type: 'date', name: 'deployedAt' },
    { type: 'belongsTo', name: 'deployedBy', target: 'users', foreignKey: 'deployedById', onDelete: 'SET NULL' },
  ],
});
