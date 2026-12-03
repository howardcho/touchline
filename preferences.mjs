import {END_MODES,validEndTime} from './session.mjs';
import {GAME_MS, CHANGE_MS, MAX_DURATION_MS, validColors, TEAM_COUNTS, completeColors} from './engine.mjs';
export const AUDIO_CUES = Object.freeze(['start','minute','thirty','ten','whistle','break-whistle','countdown','lineup']);
export const WARNING_CUES = Object.freeze(['minute','thirty','ten']);
export const LABEL_MODES = Object.freeze(['colors','letters']);
export const WEEKDAYS = Object.freeze([
  {index:0,short:'Sun',long:'Sunday'},
  {index:1,short:'Mon',long:'Monday'},
  {index:2,short:'Tue',long:'Tuesday'},
  {index:3,short:'Wed',long:'Wednesday'},
  {index:4,short:'Thu',long:'Thursday'},
  {index:5,short:'Fri',long:'Friday'},
  {index:6,short:'Sat',long:'Saturday'}
]);
export const labelModeFor = source => LABEL_MODES.includes(source?.labelMode) ? source.labelMode : 'colors';
const DEFAULT_WARNING_CALLOUTS = Object.freeze({minute:false,thirty:false,ten:true});
export const breakWhistleSecondsFor = source => {
  const seconds=source?.breakWhistleSeconds;
  return Number.isInteger(seconds) && seconds>=1 && seconds<=MAX_DURATION_MS/1000 ? seconds : 10;
};
function cueEnabled(source,cue) {
  const enabled=source.audioCues?.[cue];
  if(typeof enabled==='boolean')return enabled;
  return cue!=='break-whistle' || source.audioCues?.whistle!==false;
}
export function soundEnabled(preferences,cue) {
  if(!preferences.sounds)return false;
  if(cue==='crowd')return preferences.crowd===true;
  return AUDIO_CUES.includes(cue) && cueEnabled(preferences,cue);
}
export function audioFor(source={}) {
  return {
    sounds: typeof source.sounds==='boolean'?source.sounds:true,
    crowd: typeof source.crowd==='boolean'?source.crowd:true,
    audioCues:Object.fromEntries(AUDIO_CUES.map(cue=>[cue,cueEnabled(source,cue)])),
    breakWhistleSeconds:breakWhistleSecondsFor(source),
    warningCallouts:Object.fromEntries(WARNING_CUES.map(cue=>[cue,typeof source.warningCallouts?.[cue]==='boolean'?source.warningCallouts[cue]:DEFAULT_WARNING_CALLOUTS[cue]]))
  };
}
export function warningCalloutEnabled(settings,cue) {
  return WARNING_CUES.includes(cue) && soundEnabled(settings,'lineup') && settings.warningCallouts?.[cue]===true;
}
export const PREF_KEY = 'touchline-preferences-v1';
export const durationOK = value => Number.isInteger(value) && value >= 1000 && value <= MAX_DURATION_MS && value % 1000 === 0;
export function endScheduleFor(source={}) {
  const fallbackEnabled=typeof source.endEnabled==='boolean'?source.endEnabled:true;
  const fallbackTime=validEndTime(source.endTime)?source.endTime:'23:59';
  const raw=source.endSchedule;
  return {
    enabled:raw?.enabled===true,
    days:Object.fromEntries(WEEKDAYS.map(({index})=>{
      const day=raw?.days?.[index]??raw?.days?.[String(index)]??{};
      return [index,{
        enabled:typeof day.enabled==='boolean'?day.enabled:fallbackEnabled,
        time:validEndTime(day.time)?day.time:fallbackTime
      }];
    }))
  };
}
export function endSettingsForDate(source={},now=Date.now()) {
  const schedule=endScheduleFor(source);
  if(!schedule.enabled)return {...source,endSchedule:schedule};
  const day=schedule.days[new Date(now).getDay()];
  return {...source,endSchedule:schedule,endEnabled:day.enabled,endTime:day.time};
}
function normalize(raw, legacy) {
  const setupTeams=TEAM_COUNTS.includes(raw.setupTeams) ? raw.setupTeams : 4;
  const older=raw.colorsByTeams?.[setupTeams] || raw.colorsByTeams?.[5] || {};
  const normalized = {
    setupTeams: TEAM_COUNTS.includes(raw.setupTeams) ? raw.setupTeams : 4,
    gameMs: durationOK(raw.gameMs) ? raw.gameMs : durationOK(legacy) ? legacy : GAME_MS,
    changeMs: durationOK(raw.changeMs) ? raw.changeMs : CHANGE_MS,
    sounds: typeof raw.sounds === 'boolean' ? raw.sounds : true,
    crowd: typeof raw.crowd === 'boolean' ? raw.crowd : true,
    startCountdown: typeof raw.startCountdown==='boolean'?raw.startCountdown:true,
    keepAwake: typeof raw.keepAwake==='boolean'?raw.keepAwake:true,
    labelMode: labelModeFor(raw),
    ...audioFor(raw),
    endEnabled: typeof raw.endEnabled==='boolean'?raw.endEnabled:true,
    endTime: validEndTime(raw.endTime)?raw.endTime:'23:59',
    endMode: END_MODES.includes(raw.endMode)?raw.endMode:'hard',
    minGameMs: durationOK(raw.minGameMs)?raw.minGameMs:120000,
    colors: validColors(5,raw.colors) ? {...raw.colors} : completeColors(older)
  };
  normalized.endSchedule=endScheduleFor({...raw,endEnabled:normalized.endEnabled,endTime:normalized.endTime});
  return normalized;
}
export const SESSION_END_KEYS = Object.freeze(['endEnabled','endTime','endSchedule','endMode','minGameMs']);
const PROFILE_KEYS = ['gameMs','changeMs','colors','labelMode','sounds','crowd','audioCues','breakWhistleSeconds','warningCallouts','startCountdown',...SESSION_END_KEYS];
const endDefaultsFrom = source => structuredClone(Object.fromEntries(SESSION_END_KEYS.map(key=>[key,source[key]])));
export function shareEndDefaults(preferences, source=preferences) {
  const shared=endDefaultsFrom(source);
  Object.assign(preferences,structuredClone(shared));
  for(const profile of Object.values(preferences.profiles??{}))Object.assign(profile,structuredClone(shared));
  return preferences;
}
export function profileFor(preferences, teams) {
  const source=preferences.profiles?.[teams] ?? preferences;
  return structuredClone(Object.fromEntries(PROFILE_KEYS.map(key=>[key,source[key]])));
}
export function selectProfile(preferences, teams) {
  if(!TEAM_COUNTS.includes(teams))throw new Error('Choose 2 to 5 teams.');
  Object.assign(preferences,profileFor(preferences,teams),{setupTeams:teams});
  return preferences;
}
export function loadPreferences(storage) {
  let raw={},legacy;
  try {raw=JSON.parse(storage.getItem(PREF_KEY))||{};legacy=Number(storage.getItem('touchline-game-duration'));}catch{}
  const preferences=normalize(raw,legacy);
  // Seed every profile from the existing settings on upgrade; edits are independent.
  preferences.profiles=Object.fromEntries(TEAM_COUNTS.map(teams=>{
    const source=normalize({...preferences,...raw.profiles?.[teams]},legacy);
    return [teams,profileFor(source,teams)];
  }));
  // Session end rules are shared across team counts. When migrating older
  // per-count settings, prefer an enabled weekday schedule, then any enabled
  // end time, so a configured session end is not silently discarded.
  const selected=preferences.profiles[preferences.setupTeams];
  const source=(selected.endSchedule?.enabled||selected.endEnabled)?selected
    : Object.values(preferences.profiles).find(profile=>profile.endSchedule?.enabled)
      ?? Object.values(preferences.profiles).find(profile=>profile.endEnabled)
      ?? selected;
  shareEndDefaults(preferences,source);
  return selectProfile(preferences,preferences.setupTeams);
}
export function savePreferences(storage, preferences) {
  // The flat fields are the selected setup profile, never the active session.
  if(preferences.profiles)preferences.profiles[preferences.setupTeams]=profileFor({...preferences,profiles:undefined},preferences.setupTeams);
  shareEndDefaults(preferences);
  try {storage.setItem(PREF_KEY, JSON.stringify(preferences)); return true;} catch {return false;}
}
