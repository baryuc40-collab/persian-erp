import { defineCollection } from '@nocobase/database';

// The working calendars of STORY-102, on which the deadlines of tasks are counted: the working days of the week and
// the working hours of a day, in local time of a time zone. The plugin makes the default one; a process may name
// another one.
export default defineCollection({
  name: 'bpmCalendars',
  createdBy: true,
  updatedBy: true,
  createdAt: true,
  updatedAt: true,
  fields: [
    { type: 'string', name: 'title' },
    // The calendar of the processes that name none; saving another one as the default takes the mark from this one.
    { type: 'boolean', name: 'isDefault', defaultValue: false },
    // An IANA time zone, such as Asia/Tehran.
    { type: 'string', name: 'timeZone', defaultValue: 'Asia/Tehran' },
    // The working days, 0 for Sunday to 6 for Saturday: Saturday to Wednesday by default.
    { type: 'json', name: 'workingDays', defaultValue: [6, 0, 1, 2, 3] },
    // The start and the end of a working day, HH:mm.
    { type: 'string', name: 'workStart', defaultValue: '08:00' },
    { type: 'string', name: 'workEnd', defaultValue: '16:00' },
  ],
});
