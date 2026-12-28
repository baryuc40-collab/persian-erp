// The `translate` module of bpmn-js and its properties panel (STORY-103): their texts in the user's language, from
// locale/<lang>.json next to this file. The Persian words follow glossary/fa-IR.csv and are checked against it by
// `yarn check:i18n` (tools/glossary-check), as every other translation of the plugin. A text with no translation
// stays English. Placeholders are bpmn-js's own, in single braces: {element}.

import fa from './locale/fa-IR.json';

const DICTIONARIES: Record<string, Record<string, string>> = { 'fa-IR': fa };

export type Translate = (template: string, replacements?: Record<string, unknown>) => string;

export const translateFor = (lang: string): Translate => {
  const dictionary = DICTIONARIES[lang] || {};
  return (template, replacements = {}) =>
    (dictionary[template] || template).replace(/{([^}]+)}/g, (whole, key) =>
      replacements[key] === undefined ? whole : String(replacements[key]),
    );
};

/** The bpmn-js module that puts this translation in place of its own. */
export const translateModule = (lang: string) => ({ translate: ['value', translateFor(lang)] });
