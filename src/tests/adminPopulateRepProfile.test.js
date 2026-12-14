import test from 'node:test';
import assert from 'node:assert/strict';
import { populateAgentReferences } from '../services/adminPopulateUtils.js';

const LANG_FR = '64a000000000000000000001';
const LANG_EN = '64a000000000000000000002';
const COUNTRY = '64a000000000000000000009';
const maps = {
  skill: new Map(),
  industry: new Map([['64a0000000000000000000a1', 'Télécommunications']]),
  activity: new Map(),
  language: new Map([[LANG_FR, 'Français'], [LANG_EN, 'Anglais']]),
  country: new Map([[COUNTRY, 'Maroc']]),
};

test('langues parlées : identifiants traduits en noms, niveau conservé', () => {
  const out = populateAgentReferences({ personalInfo: { languages: [{ language: LANG_FR, proficiency: 'C2' }, { language: LANG_EN, proficiency: 'B2' }] } }, maps);
  assert.deepEqual(out.personalInfo.languages.map((l) => [l.language, l.proficiency, l.languageId]), [['Français', 'C2', LANG_FR], ['Anglais', 'B2', LANG_EN]]);
});

test('pays : ancien format ObjectId traduit, code ISO conservé', () => {
  assert.equal(populateAgentReferences({ personalInfo: { country: COUNTRY } }, maps).personalInfo.country, 'Maroc');
  assert.equal(populateAgentReferences({ personalInfo: { country: 'MA' } }, maps).personalInfo.country, 'MA');
});

test('profil sans personalInfo : inchangé', () => {
  const out = populateAgentReferences({ professionalSummary: { industries: ['64a0000000000000000000a1'] } }, maps);
  assert.equal(out.personalInfo, undefined);
  assert.deepEqual(out.professionalSummary.industries, ['Télécommunications']);
});
