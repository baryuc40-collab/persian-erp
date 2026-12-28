import { defineCollection } from '@nocobase/database';

// The processes of STORY-095: a NocoBase workflow or a BPMN process a designer marked as a process of the organisation,
// with what the process list and reports need. Unmarked workflows stay out of the list and out of bpmInstances.
export default defineCollection({
  name: 'bpmProcesses',
  createdBy: true,
  updatedBy: true,
  createdAt: true,
  updatedAt: true,
  fields: [
    // nocobase: a workflow of NocoBase; camunda: a process of the BPMN engine (Camunda 8 or Operaton).
    { type: 'string', name: 'builder' },
    // The workflow key, the same for all its versions, or the process ID in the BPMN model.
    { type: 'string', name: 'key' },
    { type: 'string', name: 'title' },
    { type: 'string', name: 'category' },
    // The key of the module the process belongs to (plugin-modules).
    { type: 'string', name: 'module' },
    { type: 'text', name: 'description' },
    // The collection of the record a start makes (STORY-100): the form of «Start a process» writes it, and the record
    // is the business key `<collection>:<id>`. For a NocoBase workflow, its own collection when this is empty.
    { type: 'string', name: 'collection' },
    { type: 'belongsTo', name: 'owner', target: 'users', foreignKey: 'ownerId' },
    // The roles that may start it.
    {
      type: 'belongsToMany',
      name: 'startRoles',
      target: 'roles',
      through: 'bpmProcessesStartRoles',
      foreignKey: 'processId',
      otherKey: 'roleName',
      sourceKey: 'id',
      targetKey: 'name',
    },
    { type: 'boolean', name: 'enabled', defaultValue: true },
    // Where the process is in the menu: the schemaUid of its menu item, such as the page its requests are written on.
    // An ERP module carries it with the process (STORY-106).
    { type: 'string', name: 'menuSchemaUid' },
    // The deadline of each step (STORY-102), by its ID in the BPMN model or the key of the workflow's node: a duration
    // of working days and hours such as {"approve": "P2D", "check": "PT4H"}, counted on the process's calendar.
    { type: 'json', name: 'deadlines' },
    // The working calendar of the deadlines; the default calendar when it is empty.
    { type: 'belongsTo', name: 'calendar', target: 'bpmCalendars', foreignKey: 'calendarId', onDelete: 'SET NULL' },
    // The versions of a BPMN process that take no new instance (STORY-105); their open instances run on to the end.
    // Camunda 8 has no such state, so the plugin refuses a start while the version it would make is one of these.
    { type: 'json', name: 'stoppedVersions', defaultValue: [] },
    { type: 'hasMany', name: 'instances', target: 'bpmInstances', foreignKey: 'processId' },
  ],
  indexes: [{ unique: true, fields: ['builder', 'key'] }],
});
