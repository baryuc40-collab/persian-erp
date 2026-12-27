import { defineCollection } from '@nocobase/database';

// The files of the BPMN models and Camunda forms deployed from this install, by file name, as they were last deployed
// (STORY-106). The engine keeps every version; this keeps the last one, so an ERP module can carry the model of its
// process without asking the engine. Written by the plugin on each deployment; read-only through the API.
export default defineCollection({
  name: 'bpmModels',
  createdAt: true,
  updatedAt: true,
  fields: [
    // The file name, the same for all versions of a model: purchase-request.bpmn, purchase-approve.form.
    { type: 'string', name: 'name', unique: true },
    // bpmn or form.
    { type: 'string', name: 'kind' },
    { type: 'text', name: 'content' },
    // The IDs of the processes a model defines, and of the Camunda forms its user tasks link to; the ID of a form.
    { type: 'json', name: 'processKeys', defaultValue: [] },
    { type: 'json', name: 'formIds', defaultValue: [] },
    { type: 'string', name: 'formId' },
    // The version the engine gave each process of the model, such as {"purchase_request": 3}.
    { type: 'json', name: 'versions', defaultValue: {} },
    { type: 'string', name: 'deploymentId' },
    { type: 'date', name: 'deployedAt' },
  ],
});
