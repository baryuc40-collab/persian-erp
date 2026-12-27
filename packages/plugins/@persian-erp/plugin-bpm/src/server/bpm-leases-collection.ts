import { defineCollection } from '@nocobase/database';

// The leases of the plugin's timed work in a cluster: each row names one job, such as the look for changed instances
// or the monitoring round, and the app instance that runs it until `expiresAt`. Only the plugin writes it.
export default defineCollection({
  name: 'bpmLeases',
  autoGenId: false,
  timestamps: false,
  fields: [
    { type: 'string', name: 'name', primaryKey: true },
    { type: 'string', name: 'holder' },
    { type: 'date', name: 'expiresAt' },
  ],
});
