import { defineCollection } from '@nocobase/database';

// The holidays of STORY-102, which an administrator enters for each year: a date of the Gregorian calendar, as the
// database keeps dates (the page shows and takes it on the Jalali calendar), and its name. A holiday without a
// calendar is a holiday of every calendar.
export default defineCollection({
  name: 'bpmHolidays',
  createdBy: true,
  updatedBy: true,
  createdAt: true,
  updatedAt: true,
  fields: [
    { type: 'dateOnly', name: 'date', index: true },
    { type: 'string', name: 'title' },
    { type: 'belongsTo', name: 'calendar', target: 'bpmCalendars', foreignKey: 'calendarId', onDelete: 'CASCADE' },
  ],
});
