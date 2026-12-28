import { defineCollection } from '@nocobase/database';

// The migrations of STORY-105: one row each time a process manager moves the open instances of one version of a BPMN
// process to another, with the pairs used and what became of each instance. Each instance's result is also in
// bpmEvents (instance.migrate); failed ones show on the monitoring page. Read-only through the API.
export default defineCollection({
  name: 'bpmMigrations',
  createdBy: true,
  createdAt: true,
  updatedAt: true,
  fields: [
    { type: 'belongsTo', name: 'process', target: 'bpmProcesses', foreignKey: 'processId', onDelete: 'SET NULL' },
    { type: 'string', name: 'processKey', index: true },
    // The process definitions of the engine and their version numbers.
    { type: 'string', name: 'sourceDefinitionId' },
    { type: 'integer', name: 'sourceVersion' },
    { type: 'string', name: 'targetDefinitionId' },
    { type: 'integer', name: 'targetVersion' },
    // The pairs of elements: [{source, target}].
    { type: 'json', name: 'mappings' },
    // The batch operation of Camunda 8 that moves them; empty when the engine answers for each instance.
    { type: 'string', name: 'batchId' },
    // running, completed (all moved), partial (some failed or were left) or failed (none moved).
    { type: 'string', name: 'status', index: true },
    { type: 'integer', name: 'total' },
    { type: 'integer', name: 'migrated' },
    { type: 'integer', name: 'failed' },
    // Left on their version by the preview, with the reasons.
    { type: 'integer', name: 'skipped' },
    // Each instance: [{instanceId, businessKey, status (pending, migrated, failed or skipped), error}].
    { type: 'json', name: 'results' },
    { type: 'text', name: 'error' },
    // When the plugin last looked at the instances' versions, for a move the engine gave no clear answer on.
    { type: 'date', name: 'checkedAt' },
    { type: 'date', name: 'finishedAt' },
  ],
});
