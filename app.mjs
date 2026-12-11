import {resolveSessionEnd,updateSessionEnd,END_MODES,validEndTime,prepareSessionGame,sessionBoundary,canStartGame} from './session.mjs';
import {loadPreferences, savePreferences, durationOK, profileFor, selectProfile, shareEndDefaults, AUDIO_CUES, WARNING_CUES, LABEL_MODES, WEEKDAYS, labelModeFor, endScheduleFor, endSettingsForDate, audioFor, breakWhistleSecondsFor, soundEnabled, warningCalloutEnabled} from './preferences.mjs';
import {createMatchSounds} from './native-audio.mjs';
import {createSubstitutionApp} from './substitutions-ui.mjs';
import {backgroundAudioEvents} from './background-audio.mjs';
import {timerCue, timerLeadCue, changeoverCount, lineupFor, breakWhistleAt, BREAK_WHISTLE_COUNT_DELAY} from './sounds.mjs';
import {summarizeSession} from './stats.mjs';
import {SCHEDULES, TEAM_COUNTS, PALETTE, validColors, applySettings, colorsForTeams, completeColors, GAME_MS, CHANGE_MS, MAX_DURATION_MS, matchup, audit, fresh, settle, toggle, move, restartGame, adjustTime, updateSessionTiming, jumpToBoardGame, jumpToUpcomingGame, upcomingGames, changeTeamRoster, changeTeamColor, upcomingGame, boardGames, sessionGameEstimate, consecutiveColors, rosterColorChoices, endSession} from './engine.mjs';
const $ = id => document.getElementById(id);
let state = null, wakeLock = null, wantWake = false, preparingStart = false;
const KEY = 'touchline-session-v1';
const sounds = createMatchSounds();
const nativeHost=globalThis.touchlineNative ?? globalThis.webkit?.messageHandlers?.touchlineHost;
let preferences;
try { preferences=loadPreferences(localStorage); } catch { preferences=loadPreferences({getItem:()=>null}); }
wantWake=preferences.keepAwake;
const activeAudio=()=>state?.audio??preferences;
document.addEventListener('focusout',event=>{
  const field=event.target;
  if(!field.matches?.('[data-duration-minutes], [data-duration-seconds]'))return;
  const row=field.closest('.duration-fields');
  const minutes=row.querySelector('[data-duration-minutes]'),seconds=row.querySelector('[data-duration-seconds]');
  if(field.value==='' && !field.validity.badInput)field.value='0';
  if(minutes.validity.badInput || seconds.validity.badInput)return;
  const m=Number(minutes.value),s=Number(seconds.value);
  if(Number.isSafeInteger(m) && m>=0 && Number.isSafeInteger(s) && s>=60){
    minutes.value=String(m+Math.floor(s/60));seconds.value=String(s%60);
  }
});
function storageWarning() { $('save-note').textContent='Browser storage is unavailable. Settings will last only while this page stays open.'; }
function persist() {
  try {
    if(state) localStorage.setItem(KEY,JSON.stringify(state)); else localStorage.removeItem(KEY);
    if(!savePreferences(localStorage,preferences)) storageWarning();
  } catch {storageWarning();}
}
const TEAM_LETTERS='ABCDE'.split('');
function labelsForColors(colors,existing={}) {
  const result={},used=new Set();
  for(const color of Object.values(colors||{})){
    const label=existing[color];
    if(TEAM_LETTERS.includes(label)&&!used.has(label)){result[color]=label;used.add(label);}
  }
  for(const color of Object.values(colors||{}))if(!result[color]){
    const label=TEAM_LETTERS.find(candidate=>!used.has(candidate));
    if(label){result[color]=label;used.add(label);}
  }
  return result;
}
function ensureTeamLabels(colors=state?.pendingTeams?.colors??state?.colors) {
  if(!state||!colors)return;
  state.teamLabels={...state.teamLabels,...labelsForColors(colors,state.teamLabels)};
}
function identityName(color,fallback='') {
  return state?.labelMode==='letters'?`Team ${state.teamLabels?.[color]??fallback}`:color;
}
function matchupName(team,colors=state.colors) {return identityName(colors[team],team);}
function restore() {
  try { const s = JSON.parse(localStorage.getItem(KEY));
    if(s) s.changeMs = durationOK(s.changeMs) ? s.changeMs : CHANGE_MS;
    if(s) s.gameMs = durationOK(s.gameMs) ? s.gameMs : GAME_MS;
    if(s && TEAM_COUNTS.includes(s.teams) && Number.isSafeInteger(s.game) && s.game>0 && ['game','changeover','countdown'].includes(s.phase) && typeof s.running==='boolean' && Number.isFinite(s.remaining) && (s.remaining>0 || (s.finished===true && s.remaining===0)) && s.remaining<=MAX_DURATION_MS && (!s.running || Number.isFinite(s.deadline))) { s.colors = validColors(s.teams, s.colors) ? s.colors : colorsForTeams(s.teams,preferences.colors); s.phaseMs=Math.max(s.remaining,(Number.isFinite(s.phaseMs)&&s.phaseMs>0&&s.phaseMs<=MAX_DURATION_MS)?s.phaseMs:(s.phase==='game'?s.gameMs:s.changeMs)); s.phaseStarted=typeof s.phaseStarted==='boolean'?s.phaseStarted:(s.running||s.remaining<s.gameMs); if(s.pendingTeams && (!TEAM_COUNTS.includes(s.pendingTeams.teams) || !validColors(s.pendingTeams.teams,s.pendingTeams.colors))) delete s.pendingTeams;
      s.teamHistory=Array.isArray(s.teamHistory)?s.teamHistory.filter(h=>TEAM_COUNTS.includes(h.teams)&&Number.isSafeInteger(h.lastGame)&&h.lastGame>0&&validColors(h.teams,h.colors)):[];
      s.segment=Number.isSafeInteger(s.segment)&&s.segment>0?s.segment:1;
      if(!Number.isFinite(s.endAt) || !END_MODES.includes(s.endMode)){delete s.endAt;delete s.endMode;}
      s.startCountdown=typeof s.startCountdown==='boolean'?s.startCountdown:preferences.startCountdown;
      s.openingGameMs=Number.isFinite(s.openingGameMs)&&s.openingGameMs>0&&s.openingGameMs<=MAX_DURATION_MS?s.openingGameMs:s.gameMs;
      s.countdownDone=typeof s.countdownDone==='boolean'?s.countdownDone:s.phase!=='countdown'&&s.phaseStarted;
      s.minGameMs=durationOK(s.minGameMs)?s.minGameMs:Math.min(120000,s.gameMs);
      s.audio=audioFor(s.audio??profileFor(preferences,s.teams));
      s.labelMode=labelModeFor(s);
      s.teamLabels=labelsForColors({...s.colors,...(s.pendingTeams?.colors??{})},s.teamLabels);
      s.clockView=true;s.keepAwake=typeof s.keepAwake==='boolean'?s.keepAwake:preferences.keepAwake;wantWake=s.keepAwake;state=s; }
  } catch {}
}
function colorName(t) { return matchupName(t); }
function teamHTML(team,colors=state.colors) {
  const color=colors[team];
  if(state.labelMode==='letters'){
    const letter=state.teamLabels?.[color]??team;
    return `<span class="team-letter letter-name" data-label-mode="letters" data-team="${team}" data-team-color="${color}" title="Change Team ${letter} color"><span class="letter-marker" aria-hidden="true">${letter}</span>Team ${letter}</span>`;
  }
  return `<span class="team-letter" data-color="${color}" data-team="${team}" data-team-color="${color}" title="Change ${color} team color"><svg class="team-flag" viewBox="0 0 80 64" aria-hidden="true" focusable="false"><path class="flag-pole" d="M12 7v51"/><path class="flag-cloth" d="M13 10C32 0 48 20 69 9v33C48 53 32 33 13 43Z"/><path class="flag-fold" d="M41 11c9 3 18 4 28-2v33c-10 6-19 5-28 2Z"/></svg>${color}</span>`;
}
function iconButtonLabel(id,label,mode='',visibleLabel=label) {
  const button=$(id);button.setAttribute('aria-label',label);button.title=label;
  const text=button.querySelector?.('.sr-only, .button-label');if(text)text.textContent=visibleLabel;
  if(mode)button.setAttribute('data-mode',mode);else button.removeAttribute?.('data-mode');
}
function renderStartButton(label,running=false) {
  iconButtonLabel('start',label);
  $('start').setAttribute('aria-busy',String(preparingStart));
  $('start').innerHTML=running
    ? '<svg class="control-icon icon-pause" aria-hidden="true" viewBox="0 0 24 24"><path d="M7 5h4v14H7zM13 5h4v14h-4z"/></svg>'
    : '<svg class="control-icon icon-play" aria-hidden="true" viewBox="0 0 24 24"><path d="m8 5 11 7-11 7V5z"/></svg>';
}
function matchHTML(m, colors=state.colors) { return `${teamHTML(m[0],colors)}<span class="versus">vs</span>${teamHTML(m[1],colors)}`; }
function render() {
  const clockView=!!state;
  nativeHost?.setClockView?.(clockView);
  $('board').className=clockView?'clock-view':'';
  $('defaults-count').textContent=`${preferences.setupTeams}-team defaults`;
  $('setup-time').textContent = formatTime(preferences.gameMs);
  $('setup-changeover').textContent = formatTime(preferences.changeMs);
  $('setup').hidden = !!state; $('board').hidden = !state;
  for(const button of document.querySelectorAll('[data-teams]')) {
    const count=Number(button.dataset.teams), profile=profileFor(preferences,count), colors=colorsForTeams(count,profile.colors);
    button.querySelector('small').textContent=profile.labelMode==='letters'?TEAM_LETTERS.slice(0,count).map(letter=>`Team ${letter}`).join(' · '):(colors ? Object.values(colors).join(' · ') : ['Red','Blue','Green','Black','Yellow'].slice(0,count).join(' · '));
    button.querySelector('.option-timing').textContent=`${formatTime(profile.gameMs)} game · ${formatTime(profile.changeMs)} changeover`;
    button.querySelector('.arrow').textContent='↗';
  }
  const todayDefaults=endSettingsForDate(preferences),todayName=WEEKDAYS[new Date().getDay()].long;
  $('setup-end-note').textContent=todayDefaults.endEnabled?`${todayDefaults.endSchedule.enabled?todayName+' session end':'Session end'}: ${todayDefaults.endTime} · ${{hard:'Hard stop',soft:'Finish last game',full:'Full games only'}[todayDefaults.endMode]}`:todayDefaults.endSchedule.enabled?`${todayName}: Continuous rotation`:'';
  if(!state) return;
  if(state.running&&!state.finished)sounds.armBackground?.();
  ensureTeamLabels();
  const {teams,game,phase,running,remaining,gameMs,changeMs} = state, changing=phase==='changeover',opening=phase==='countdown';
  const displayed=boardGames(state),main=displayed[0];
  const estimate=sessionGameEstimate(state,Date.now());
  $('team-summary').textContent = `${SCHEDULES[teams].length}-GAME ROTATION`;
  $('game-number').textContent = `GAME ${main.game}`;
  for(const [i,id] of ['now','next'].entries()) {
    const upcoming=displayed[i],m=upcoming.match;
    $(id+'-title').textContent=i===0&&estimate?`GAME ${estimate.game} OF ${estimate.total} BEFORE ${new Date(estimate.endAt).toLocaleTimeString([], {hour:'numeric',minute:'2-digit'}).toUpperCase()}`:upcoming.title;
    $(id+'-match').innerHTML=matchHTML(m,upcoming.colors);
    $(id+'-match').setAttribute('aria-label',`${matchupName(m[0],upcoming.colors)} versus ${matchupName(m[1],upcoming.colors)}`);
    if(i>0) {
      $(id+'-card').disabled=!!state.finished;
      $(id+'-card').setAttribute('aria-label',`Jump to game ${upcoming.game}: ${matchupName(m[0],upcoming.colors)} versus ${matchupName(m[1],upcoming.colors)}. Timer resets and pauses.`);
    }
    if(i>0) $(id+'-number').textContent=`${state.pendingTeams?'NEW CYCLE · ':''}GAME ${upcoming.game}`;
  }
  $('session-timing').disabled=!!state.finished;
  const planned=state.pendingTeams?.teams ?? teams;
  $('add-team').disabled=planned===5;$('remove-team').disabled=planned===2;
  $('roster-count').textContent=state.pendingTeams?(teams===planned?`${teams} queued`:`${teams} → ${planned}`):String(teams);
  const roster=state.pendingTeams?.colors || state.colors;
  const rosterNames=Object.entries(roster).map(([team,color])=>identityName(color,team));
  $('roster-help').textContent=`${state.pendingTeams?'Next roster':'Playing'}: ${rosterNames.join(', ')}. Added teams are for this session only.`;
  $('team-change-status').textContent=state.pendingTeams?`${planned} teams queued: ${rosterNames.join(', ')}. Current game and changeover finish first, then a fresh cycle. No catch-up games.`:'';
  $('cancel-team-change').hidden=!state.pendingTeams;
  const secs=Math.max(0,Math.ceil(remaining/1000)); $('timer').textContent=`${Math.floor(secs/60).toString().padStart(2,'0')}:${(secs%60).toString().padStart(2,'0')}`;
  $('timer').setAttribute('aria-label',`${opening?'Session start':changing?'Changeover':'Game'} countdown`);
  $('phase-label').textContent=opening?'SESSION STARTS IN':changing?'CHANGEOVER TIMER':'GAME TIMER';
  $('timer-status').textContent=running?(changing?'SWITCH TEAMS':'IN PLAY'):(remaining===(changing?changeMs:gameMs)?'READY WHEN YOU ARE':'PAUSED');
  if(opening)$('timer-status').textContent=running?`STARTING IN ${Math.ceil(remaining/1000)}`:'COUNTDOWN PAUSED';
  if(changing && running && remaining<=5000) $('timer-status').textContent=`NEXT GAME IN ${Math.ceil(remaining/1000)}`;
  let startLabel=running?'Pause':(changing?remaining===changeMs:!state.phaseStarted)?(changing?'Start changeover':'Start game'):'Resume';
  if(!running && phase==='game' && game===1 && !state.phaseStarted && state.startCountdown && !state.countdownDone)startLabel='Start session';
  renderStartButton(preparingStart?'Preparing audio':startLabel,running);
  $('timer-help').textContent=opening?'Get ready · First game starts after the countdown':changing?`Game ${game} finished · Game ${main.game} starts after the changeover`:'Timer optional · Or just tap Next game';
  $('progress-fill').style.width=`${Math.max(0,Math.min(100,remaining/(state.phaseMs ?? (changing?changeMs:gameMs))*100))}%`;
  $('previous').disabled=game===1;
  $('subtract-time').disabled=opening||remaining<=1000;
  $('add-time').disabled=opening||remaining>=MAX_DURATION_MS;
  $('loop-note').textContent=`Loop ${Math.floor((main.game-1)/SCHEDULES[main.teams].length)+1} · Game ${(main.game-1)%SCHEDULES[main.teams].length+1} of ${SCHEDULES[main.teams].length}`;
  const shared=consecutiveColors(state);
  const boundary=sessionBoundary(state);
  $('session-end-note').textContent=state.finished?(state.finishReason==='insufficient-time'?'Session complete · Not enough time for another game.':'Session complete · End time reached.'):boundary?`Ends ${new Date(boundary.endAt).toLocaleTimeString([], {hour:'numeric',minute:'2-digit'})} · ${{hard:'Hard stop',soft:'Finish last game',full:'Full games only'}[boundary.endMode]}`:'';
  if(state.finished){
    iconButtonLabel('end-session','View session summary','summary','View summary');
    $('timer-status').textContent='SESSION COMPLETE';$('phase-label').textContent='FINAL WHISTLE';renderStartButton('Session finished');
    $('timer-help').textContent='Return to selection to start another session.';
    for(const id of ['start','next','previous','next-card','upcoming-games','team-count-menu','add-time','subtract-time','restart-game','add-team','remove-team'])$(id).disabled=true;
    $('transition').textContent='';
    $('next-match').textContent='Session complete';$('next-match').setAttribute('aria-label','Session complete');$('next-number').textContent='';
    return;
  }
  iconButtonLabel('end-session','End session','stop');
  $('upcoming-games').disabled=false;$('team-count-menu').disabled=false;
  $('start').disabled=preparingStart;$('next').disabled=false;$('restart-game').disabled=false;
  const sharedNames=shared.map(color=>identityName(color));
  $('transition').textContent=sharedNames.length?`Back-to-back: ${sharedNames.join(' & ')} ${sharedNames.length===1?'plays':'play'} again next game. Allow the full changeover.`:'';
}
function announce(text) { $('announcement').textContent=text; }
function playCue(cue) {
  if(!cue || document.visibilityState!=='visible')return;
  // Kickoff clears any remaining celebration even when its whistle is muted.
  if(cue==='start')sounds.stop();
  const audio=activeAudio();
  const shortWhistle=cue==='whistle' && !state.finished && breakWhistleAt(state)===state.deadline-(state.phaseMs??state.changeMs);
  const crowd=soundEnabled(audio,'crowd'),lineup=soundEnabled(audio,'lineup');
  if(soundEnabled(audio,cue))sounds.play(cue,{shortWhistle,crowd,crowdVolume:lineup?0.15:0.45});
  else if(cue==='whistle'){
    if(shortWhistle)sounds.play('break-whistle');
    if(crowd)sounds.recorded('crowd',{at:shortWhistle?BREAK_WHISTLE_COUNT_DELAY:0,volume:0.45,group:'crowd'});
  }
  if(cue==='whistle' && !state.finished && (state.pendingTeams?.teams??state.teams)>2 && soundEnabled(audio,'lineup')){
    const lineup=lineupFor(state);sounds.sayUp(lineup.up,{delay:soundEnabled(audio,'whistle')?3.55:shortWhistle?BREAK_WHISTLE_COUNT_DELAY+0.2:0});announce(lineup.upText);
  }
}
function cueAudible(cue) {
  const audio=activeAudio(),hasTeams=(state.pendingTeams?.teams??state.teams)>2;
  if(cue==='whistle')return soundEnabled(audio,'whistle')||soundEnabled(audio,'crowd')||(hasTeams&&soundEnabled(audio,'lineup'))||
    (soundEnabled(audio,'break-whistle')&&state.changeMs===breakWhistleSecondsFor(audio)*1000&&canStartGame(state,state.deadline+state.changeMs));
  if(WARNING_CUES.includes(cue))return soundEnabled(audio,cue)||(hasTeams&&warningCalloutEnabled(audio,cue));
  return soundEnabled(audio,cue);
}
function tick() {
  if(!state || state.finished || (!state.running && !sessionBoundary(state))) return;
  const before={...state}, now=Date.now();settle(state,now);
  const leadCue=timerLeadCue(before,state);
  if(leadCue && cueAudible(leadCue) && document.visibilityState==='visible')sounds.prime();
  const cue=timerCue(before,state,now);
  if(!state.finished)playCue(cue);
  if(['minute','thirty','ten'].includes(cue))announce({minute:'One minute remaining.',thirty:'Thirty seconds remaining.',ten:'Ten seconds remaining.'}[cue]);
  const audio=activeAudio();
  if(WARNING_CUES.includes(cue) && (state.pendingTeams?.teams??state.teams)>2 && warningCalloutEnabled(audio,cue) && document.visibilityState==='visible') {
    const lineup=lineupFor(state),delay=soundEnabled(audio,cue)?sounds.duration(cue)+0.2:0;
    sounds.sayDeck(lineup.up,{delay,replace:false});announce(`Team ${lineup.up[0]} and team ${lineup.up[1]}, you're on deck!`);
  }
  const count=changeoverCount(before,state,now);
  if(count!==null) {
    if(soundEnabled(activeAudio(),'countdown') && document.visibilityState==='visible'){
      const withWhistle=cue && breakWhistleAt(state)===state.deadline-count*1000;
      sounds.sayCount(count,{delay:withWhistle?BREAK_WHISTLE_COUNT_DELAY:0});
    }
    announce(`${count}. Next game starts soon.`);
  }
  if(!before.finished && state.finished){sounds.stop();playCue(cue);persist();render();announce('Session complete.');openSessionSummary();return;}
  if(before.game!==state.game || before.phase!==state.phase || before.segment!==state.segment) {
    announce(state.phase==='changeover'?`Game ${state.game} finished. Changeover: ${formatTime(state.changeMs)}.`:`Game ${state.game}. ${[...matchup(state.teams,state.game)].map(colorName).join(' versus ')}.`);persist();
  }
  render();
}
for(const b of document.querySelectorAll('[data-teams]')) b.addEventListener('click',()=> {
  const teams=Number(b.dataset.teams);
  selectProfile(preferences,teams);
  const now=Date.now();let ending,elapsedEnd=false;
  const endDefaults=endSettingsForDate(preferences,now);
  try{ending=resolveSessionEnd(endDefaults,now,true);elapsedEnd=endDefaults.endEnabled&&!Number.isFinite(ending.endAt);}catch(error){$('setup-error').textContent=error.message;$('setup-settings').focus();return;}
  $('setup-error').textContent='';
  const colors=colorsForTeams(teams,preferences.colors);
  state={...fresh(teams,colors,preferences.gameMs,preferences.changeMs),...ending,clockView:true,keepAwake:preferences.keepAwake,startCountdown:preferences.startCountdown,audio:audioFor(preferences),labelMode:labelModeFor(preferences),teamLabels:labelsForColors(colors)};
  wantWake=state.keepAwake;
  if(activeAudio().sounds)void sounds.unlock();
  persist();render();$('start').focus();
  if(elapsedEnd)announce('The saved end time has passed. This session will run continuously unless you set a new end time in Session settings.');
});
$('start').onclick=async()=> {
  if(preparingStart)return;
  sounds.stop();tick();
  if(wantWake&&!wakeLock)acquireWake();
  let audioReady=false;
  if(!state.running && !state.finished && activeAudio().sounds){
    preparingStart=true;const original=state,generation=sounds.generation;render();
    audioReady=await sounds.unlock();preparingStart=false;
    if(state!==original || sounds.generation!==generation || state.finished){render();return;}
  }
  const beginning=!state.running && state.phase==='game' && !state.phaseStarted;
  const initial=beginning && state.game===1 && state.startCountdown && !state.countdownDone;
  const resumeOpening=!state.running && state.phase==='countdown';
  toggle(state,Date.now());if(!state.running)sounds.stop();persist();render();
  if(initial && audioReady && state.running && state.phase==='countdown' && soundEnabled(activeAudio(),'countdown')){
    sounds.prime();sounds.sayCount(5);
  }else if(beginning && audioReady && state.running && state.phase==='game')playCue('start');
  if(initial || resumeOpening)announce(state.finished?'Session complete.':initial?'Five-second countdown.':'Countdown resumed.');
};
let rosterAction='add';
function openRosterPicker(action) {
  tick();
  const current=Object.values(state.pendingTeams?.colors || state.colors);
  if((action==='add' && current.length>=5)||(action==='remove' && current.length<=2))return;
  rosterAction=action;
  const candidates=rosterColorChoices(state,action,preferences.colors);
  $('roster-title').textContent=action==='add'?'Add a team':'Remove a team';
  const letters=state.labelMode==='letters';
  $('roster-description').textContent=letters
    ? action==='add'?'Add the next lettered team for this session.':'Choose one of the lettered teams currently in this session. The next cycle starts fresh.'
    : action==='add'?'Choose the arriving team’s color. This changes only the current session; your saved five colors stay the same.':'Choose one of the teams currently in this session. Only selected teams are listed. The remaining teams keep their colors, and the next cycle starts fresh.';
  const choices=letters&&action==='add'?candidates.slice(0,1):candidates;
  $('roster-color-label').textContent=letters?'Team':'Team color';
  $('roster-color').setAttribute('aria-label',letters?'Team to add or remove':'Team color to add or remove');
  const plannedColors=state.pendingTeams?.colors??state.colors,usedLetters=new Set(Object.values(plannedColors).map(color=>state.teamLabels?.[color]).filter(Boolean));
  $('roster-color').innerHTML=`<option value="" disabled ${choices.length===1?'':'selected'}>${letters?'Choose a team':'Choose a color'}</option>`+choices.map(color=>{
    const currentTeam=Object.entries(state.colors).find(([,value])=>value===color)?.[0];
    const previous=state.teamLabels?.[color],label=action==='add'?(previous&&!usedLetters.has(previous)?previous:TEAM_LETTERS.find(letter=>!usedLetters.has(letter))):(previous??currentTeam);
    return `<option value="${color}" ${choices.length===1?'selected':''}>${letters?`Team ${label}`:color}</option>`;
  }).join('');
  $('roster-confirm').textContent=action==='add'?'Add team':'Remove team';
  $('roster-error').textContent='';if($('team-count-dialog').open)$('team-count-dialog').close();$('roster-dialog').showModal();
}
$('team-count-menu').onclick=()=>{tick();render();if(!$('team-count-dialog').open)$('team-count-dialog').showModal();};
$('add-team').onclick=()=>openRosterPicker('add');
$('remove-team').onclick=()=>openRosterPicker('remove');
$('roster-form').onsubmit=event=>{
  event.preventDefault();
  try {
    tick();sounds.stop();const color=$('roster-color').value;
    if(state.labelMode==='letters'&&rosterAction==='add'){
      const planned=state.pendingTeams?.colors??state.colors,used=new Set(Object.values(planned).map(value=>state.teamLabels?.[value]).filter(Boolean));
      const available=TEAM_LETTERS.find(letter=>!used.has(letter));
      if(available)state.teamLabels[color]=available;
    }
    changeTeamRoster(state,rosterAction,color,Date.now());ensureTeamLabels();
    persist();render();$('roster-dialog').close();
    announce(state.pendingTeams?'Roster change queued for next game.':`${state.teams} teams. Fresh cycle ready.`);
  } catch(error){$('roster-error').textContent=error.message;}
};
let colorTeam='';
function openTeamColorPicker(color) {
  if(!state||state.finished)return;
  colorTeam=color;
  const label=identityName(color),used=new Set([
    ...Object.values(state.colors),
    ...Object.values(state.pendingTeams?.colors??{}),
    ...(state.sessionTeamOrder??[]),
    ...(state.teamHistory??[]).flatMap(item=>Object.values(item.colors??{}))
  ]);
  const choices=[color,...PALETTE.filter(candidate=>candidate!==color&&!used.has(candidate))];
  $('team-color-title').textContent=`Change ${label}`;
  $('team-color-description').textContent=state.labelMode==='letters'
    ? `${label} currently uses ${color}. This changes its color for this session only; its rotation position and game history stay the same.`
    : `Choose a new color for the ${color} team. Its rotation position, timer, and game history stay the same.`;
  $('team-color-choice').innerHTML=choices.map(candidate=>`<option value="${candidate}" ${candidate===color?'selected':''}>${candidate}${candidate===color?' (current)':''}</option>`).join('');
  $('team-color-error').textContent='';
  $('team-color-dialog').showModal();
}
$('board').addEventListener('click',event=>{
  const team=event.target.closest?.('.team-letter[data-team-color]');
  if(!team)return;
  event.preventDefault();event.stopPropagation();openTeamColorPicker(team.dataset.teamColor);
});
$('cancel-team-color').onclick=()=>$('team-color-dialog').close();
$('team-color-form').onsubmit=event=>{
  event.preventDefault();
  try {
    tick();const next=$('team-color-choice').value,previous=colorTeam,previousName=identityName(previous);
    if(next===previous){$('team-color-dialog').close();return;}
    changeTeamColor(state,previous,next,Date.now());ensureTeamLabels();
    persist();render();$('team-color-dialog').close();announce(`${previousName} changed from ${previous} to ${next}. Rotation unchanged.`);
  } catch(error){$('team-color-error').textContent=error.message;}
};
$('cancel-team-change').onclick=()=>{delete state.pendingTeams;persist();render();announce('Team-count change canceled.');};
$('restart-game').onclick=()=>{
  sounds.stop();restartGame(state);persist();render();
  announce(`Game ${state.game} restarted with ${formatTime(state.gameMs)}. Timer paused.`);
  $('start').focus();
};
for(const [id,delta] of [['subtract-time',-10000],['add-time',10000]]) $(id).onclick=()=>{
  sounds.stop();adjustTime(state,delta,Date.now());persist();render();
  announce(`${state.phase==='game'?'Game':'Changeover'} timer: ${formatTime(state.remaining)}. ${state.running?'Running':'Paused'}.`);
};
async function selectGame(delta,cardIndex=null,upcomingOffset=null) {
  sounds.stop();const ready=delta>0&&state.teams>2&&soundEnabled(activeAudio(),'lineup')?sounds.unlock():Promise.resolve(false);
  const audioGeneration=sounds.generation;
  const now=Date.now();if(upcomingOffset!==null)jumpToUpcomingGame(state,upcomingOffset,now);else if(cardIndex===null)move(state,delta,now);else jumpToBoardGame(state,cardIndex,now);if(delta>0&&Number.isFinite(state.endAt))prepareSessionGame(state,now);persist();render();announce(state.finished?'Session complete.':`Game ${state.game}. Timer paused.`);
  const movedState=state,movedGame=state.game;
  if(await ready && sounds.generation===audioGeneration && state===movedState && state.game===movedGame && state.teams>2 && !state.finished && document.visibilityState==='visible'){
    const lineup=lineupFor(state,0);sounds.sayUp(lineup.up);announce(lineup.upText);
  }
}
for(const [id,delta] of [['previous',-1],['next',1]])$(id).onclick=()=>selectGame(delta);
$('next-card').onclick=()=>selectGame(1,1);
function formatTime(ms) { const sec = Math.ceil(ms/1000); return `${Math.floor(sec/60).toString().padStart(2,'0')}:${(sec%60).toString().padStart(2,'0')}`; }
function renderColorFields(colors) {
  $('color-fields').innerHTML = 'ABCDE'.split('').map((t,i) => `<label class="color-field">Team ${i+1}<select name="color-${t}" aria-label="Team ${i+1} color">${PALETTE.map(c=>`<option value="${c}" ${colors[t]===c?'selected':''}>${c}</option>`).join('')}</select></label>`).join('');
}
function syncLabelModeFields(){
  const mode=document.querySelector('[name="team-label-mode"]:checked')?.value??'colors';
  $('color-settings').hidden=mode==='letters';
}
function syncColorOptions() {
  const selects=[...$('color-fields').querySelectorAll('select')];
  for(const select of selects) {
    const used=new Set(selects.filter(other=>other!==select).map(other=>other.value));
    for(const option of select.options) option.disabled=used.has(option.value);
  }
}
$('color-fields').addEventListener('change',()=>{syncColorOptions();$('settings-error').textContent='';});
for(const input of document.querySelectorAll('[name="team-label-mode"]'))input.addEventListener('change',syncLabelModeFields);
function selectSettingsTab(name,focus=false) {
  for(const tab of document.querySelectorAll('[data-settings-tab]')) {
    const selected=tab.dataset.settingsTab===name;
    tab.setAttribute('aria-selected',String(selected));tab.tabIndex=selected?0:-1;
    $(tab.getAttribute('aria-controls')).hidden=!selected;
    if(selected && focus)tab.focus();
  }
  if(name!=='audio')sounds.stop();
}
for(const tab of document.querySelectorAll('[data-settings-tab]')) {
  tab.onclick=()=>selectSettingsTab(tab.dataset.settingsTab);
  tab.onkeydown=event=>{
    if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;
    event.preventDefault();
    const names=['game','session','audio'],index=names.indexOf(tab.dataset.settingsTab);
    const name=event.key==='Home'?names[0]:event.key==='End'?names.at(-1):names[(index+(event.key==='ArrowRight'?1:2))%names.length];
    selectSettingsTab(name,true);
  };
}
// Reveal invalid timer fields before native validation tries to focus them.
$('settings-form').addEventListener('invalid',event=>{
  const panel=event.target.closest('[role=tabpanel]');
  if(panel)selectSettingsTab(panel.id==='settings-audio-panel'?'audio':panel.id==='settings-session-panel'?'session':'game');
},true);
let settingsDrafts,settingsTeam,settingsKeepAwake,settingsEndDay=new Date().getDay();
function openSettings() {
  if(state)return;
  settingsDrafts=structuredClone(preferences.profiles);settingsTeam=preferences.setupTeams;settingsKeepAwake=preferences.keepAwake;settingsEndDay=new Date().getDay();
  $('defaults-teams').value=settingsTeam;
  selectSettingsTab('game');fillSettings();$('options-dialog').showModal();
}
function fillSettings() {
  const source=settingsDrafts[settingsTeam];
  renderColorFields(source.colors);
  document.querySelector(`[name="team-label-mode"][value="${labelModeFor(source)}"]`).checked=true;syncLabelModeFields();
  syncColorOptions();
  $('game-minutes').value=Math.floor(source.gameMs/60000);
  $('game-seconds').value=(source.gameMs/1000)%60;
  $('change-minutes').value=Math.floor(source.changeMs/60000);
  $('change-seconds').value=(source.changeMs/1000)%60;
  $('sounds-enabled').checked=source.sounds;
  $('crowd-enabled').checked=source.crowd;
  $('start-countdown-enabled').checked=source.startCountdown;
  $('keep-awake-enabled').checked=settingsKeepAwake;
  $('end-mode').value=source.endMode;fillEndSettings(source);
  $('min-game-minutes').value=Math.floor(source.minGameMs/60000);$('min-game-seconds').value=source.minGameMs/1000%60;
  syncEndFields();
  $('end-time-now').textContent=`Local time now: ${new Date().toLocaleTimeString([], {hour:'numeric',minute:'2-digit'})}`;
  for(const cue of AUDIO_CUES)$(`${cue}-enabled`).checked=source.audioCues[cue];
  for(const cue of WARNING_CUES)$(`${cue}-callout-enabled`).checked=source.warningCallouts[cue];
  fillBreakWhistleTime('',source);
  syncDefaultCalloutFields();
  $('sound-status').textContent='';$('settings-error').textContent='';
}
for(const prefix of ['', 'session-'])$(prefix+'break-whistle-enabled').onchange=()=>{
  $(prefix+'break-whistle-time').disabled=!$(prefix+'break-whistle-enabled').checked;
};
function fillBreakWhistleTime(prefix,source){
  const field=$(prefix+'break-whistle-time');
  field.value=breakWhistleSecondsFor(source);
  field.disabled=!$(prefix+'break-whistle-enabled').checked;
}
function syncDefaultCalloutFields(){for(const cue of WARNING_CUES)$(`${cue}-callout-enabled`).disabled=!$('lineup-enabled').checked;}
$('lineup-enabled').onchange=syncDefaultCalloutFields;
const use12HourClock=new Intl.DateTimeFormat(undefined,{hour:'numeric'}).resolvedOptions().hour12;
const padTime=value=>String(value).padStart(2,'0');
const endTimeOptions=(length,label)=>'<option value="">—</option>'+Array.from({length},(_,index)=>{
  const value=label(index);return `<option value="${value}">${value}</option>`;
}).join('');
for(const id of ['end-time','session-end-time']){
  $(id+'-hour').innerHTML=use12HourClock?endTimeOptions(12,index=>String(index+1)):endTimeOptions(24,padTime);
  $(id+'-minute').innerHTML=endTimeOptions(60,padTime);
  $(id+'-period').hidden=!use12HourClock;
}
function setEndTimeFields(id,time){
  const [hour,minute]=time.split(':');
  $(id+'-hour').value=hour&&use12HourClock?String(Number(hour)%12||12):hour;
  $(id+'-minute').value=minute??'';
  $(id+'-period').value=hour?(Number(hour)>=12?'pm':'am'):'';
}
function readEndTimeFields(id){
  const hour=$(id+'-hour').value,minute=$(id+'-minute').value,period=$(id+'-period').value;
  if(!hour||!minute||(use12HourClock&&!period))return '';
  const hour24=use12HourClock?Number(hour)%12+(period==='pm'?12:0):Number(hour);
  return `${padTime(hour24)}:${minute}`;
}
function enableEndTimeFields(id,enabled){
  $(id+'-hour').disabled=!enabled;
  $(id+'-minute').disabled=!enabled;
  $(id+'-period').disabled=!enabled||!use12HourClock;
}
function fillEndSettings(source) {
  const schedule=endScheduleFor(source),scheduled=schedule.enabled,day=schedule.days[settingsEndDay];
  source.endSchedule=schedule;
  $('end-schedule-enabled').checked=scheduled;$('end-weekday-picker').hidden=!scheduled;
  for(const button of document.querySelectorAll('[data-end-day]')){
    const selected=Number(button.dataset.endDay)===settingsEndDay;
    button.setAttribute('aria-pressed',String(selected));button.classList.toggle('selected',selected);
  }
  $('end-enabled').checked=scheduled?day.enabled:source.endEnabled;
  setEndTimeFields('end-time',scheduled?day.time:source.endTime);
  const name=WEEKDAYS[settingsEndDay].long;
  $('end-enabled-copy').textContent=scheduled?`End sessions on ${name}`:'Set a session end time';
  $('end-time-label').textContent=scheduled?`${name} end time`:'End time today';
  syncEndFields();
}
function storeEndSettings(source) {
  const schedule=endScheduleFor(source),value=readEndTimeFields('end-time');
  if(schedule.enabled){
    schedule.days[settingsEndDay]={enabled:$('end-enabled').checked,time:validEndTime(value)?value:schedule.days[settingsEndDay].time};
    source.endSchedule=schedule;
  } else {
    source.endEnabled=$('end-enabled').checked;
    if(validEndTime(value))source.endTime=value;
  }
}
function syncEndFields(){
  const source=settingsDrafts?.[settingsTeam],schedule=endScheduleFor(source??{}),enabled=$('end-enabled').checked;
  const anyEnabled=schedule.enabled?Object.values(schedule.days).some((day,index)=>Number(index)===settingsEndDay?enabled:day.enabled):enabled;
  const hard=$('end-mode').value==='hard';
  enableEndTimeFields('end-time',enabled);$('end-mode').disabled=!anyEnabled;
  $('min-game-minutes').disabled=!anyEnabled||!hard;$('min-game-seconds').disabled=!anyEnabled||!hard;
}
$('end-enabled').onchange=syncEndFields;$('end-mode').onchange=syncEndFields;
$('end-schedule-enabled').onchange=()=>{
  const source=settingsDrafts[settingsTeam];storeEndSettings(source);
  source.endSchedule=endScheduleFor(source);source.endSchedule.enabled=$('end-schedule-enabled').checked;
  fillEndSettings(source);
};
for(const button of document.querySelectorAll('[data-end-day]'))button.onclick=()=>{
  const source=settingsDrafts[settingsTeam];
  if($('end-enabled').checked&&!validEndTime(readEndTimeFields('end-time'))){$('settings-error').textContent='Choose an end time for this day.';return;}
  storeEndSettings(source);settingsEndDay=Number(button.dataset.endDay);fillEndSettings(source);$('settings-error').textContent='';
};
$('setup-settings').onclick=openSettings;
function readSettingsDraft() {
  settingsKeepAwake=$('keep-awake-enabled').checked;
  const colors = Object.fromEntries('ABCDE'.split('').map(t=>[t,document.querySelector(`[name="color-${t}"]`).value]));
  const gameMs = (Number($('game-minutes').value)*60+Number($('game-seconds').value))*1000;
  const changeMs=(Number($('change-minutes').value)*60+Number($('change-seconds').value))*1000;
  if(!validColors(5,colors))throw new Error('Choose five different team colors.');
  const target=fresh(5);
  applySettings(target,colorsForTeams(target.teams,colors),gameMs,Date.now(),changeMs);
  const draft=settingsDrafts[settingsTeam];
  storeEndSettings(draft);
  const schedule=endScheduleFor(draft),hasEnd=schedule.enabled?Object.values(schedule.days).some(day=>day.enabled):draft.endEnabled;
  const minGameMs=(Number($('min-game-minutes').value)*60+Number($('min-game-seconds').value))*1000;
  if(hasEnd && $('end-mode').value==='hard' && (!durationOK(minGameMs)||minGameMs>gameMs)){selectSettingsTab('session');throw new Error('Minimum final game must be at least 1 second and no longer than a full game.');}
  draft.startCountdown=$('start-countdown-enabled').checked;
  draft.endMode=$('end-mode').value;
  draft.minGameMs=durationOK(minGameMs)?minGameMs:120000;
  draft.gameMs=gameMs;draft.changeMs=changeMs;
  $('setup-error').textContent='';
  draft.colors={...colors};
  draft.labelMode=document.querySelector('[name="team-label-mode"]:checked')?.value??'colors';
  draft.sounds=$('sounds-enabled').checked;
  draft.crowd=$('crowd-enabled').checked;
  draft.audioCues=Object.fromEntries(AUDIO_CUES.map(cue=>[cue,$(`${cue}-enabled`).checked]));
  draft.breakWhistleSeconds=breakWhistleSecondsFor({breakWhistleSeconds:Number($('break-whistle-time').value)});
  draft.warningCallouts=Object.fromEntries(WARNING_CUES.map(cue=>[cue,$(`${cue}-callout-enabled`).checked]));
  return draft;
}
$('defaults-teams').onchange=()=>{
  const next=Number($('defaults-teams').value);
  try {
    if(!$('settings-form').reportValidity())throw new Error('Check the highlighted fields before changing profiles.');
    const source=readSettingsDraft();shareEndDefaults({profiles:settingsDrafts},source);settingsTeam=next;fillSettings();sounds.stop();
  } catch(error){$('defaults-teams').value=settingsTeam;$('settings-error').textContent=error.message;}
};
$('settings-form').onsubmit=event=>{
  event.preventDefault();if(state)return;
  try {
    const source=readSettingsDraft();shareEndDefaults({profiles:settingsDrafts},source);preferences.profiles=structuredClone(settingsDrafts);shareEndDefaults(preferences,source);preferences.keepAwake=settingsKeepAwake;wantWake=preferences.keepAwake;
    selectProfile(preferences,settingsTeam);
    if(!preferences.sounds)sounds.stop();
    persist();render();$('options-dialog').close();announce('Team-count defaults saved.');
  }catch(error){$('settings-error').textContent=error.message;}
};
function selectLiveSettingsTab(name,focus=false){
  for(const tab of document.querySelectorAll('[data-live-settings-tab]')){
    const selected=tab.dataset.liveSettingsTab===name;
    tab.setAttribute('aria-selected',String(selected));tab.tabIndex=selected?0:-1;
    $(tab.getAttribute('aria-controls')).hidden=!selected;
    if(selected&&focus)tab.focus();
  }
  if(name!=='audio')sounds.stop();
}
for(const tab of document.querySelectorAll('[data-live-settings-tab]')){
  tab.onclick=()=>selectLiveSettingsTab(tab.dataset.liveSettingsTab);
  tab.onkeydown=event=>{
    if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;
    event.preventDefault();const next=(event.key==='ArrowRight'||event.key==='End')?'audio':'session';selectLiveSettingsTab(next,true);
  };
}
function fillLiveAudio(){
  const audio=audioFor(state.audio??preferences);
  $('session-sounds-enabled').checked=audio.sounds;$('session-crowd-enabled').checked=audio.crowd;
  for(const cue of AUDIO_CUES)$(`session-${cue}-enabled`).checked=audio.audioCues[cue];
  for(const cue of WARNING_CUES)$(`session-${cue}-callout-enabled`).checked=audio.warningCallouts[cue];
  fillBreakWhistleTime('session-',audio);
  syncLiveCalloutFields();$('session-sound-status').textContent='';
}
function readLiveAudio(){
  return audioFor({
    sounds:$('session-sounds-enabled').checked,crowd:$('session-crowd-enabled').checked,
    audioCues:Object.fromEntries(AUDIO_CUES.map(cue=>[cue,$(`session-${cue}-enabled`).checked])),
    breakWhistleSeconds:Number($('session-break-whistle-time').value),
    warningCallouts:Object.fromEntries(WARNING_CUES.map(cue=>[cue,$(`session-${cue}-callout-enabled`).checked]))
  });
}
function syncLiveCalloutFields(){for(const cue of WARNING_CUES)$(`session-${cue}-callout-enabled`).disabled=!$('session-lineup-enabled').checked;}
$('session-lineup-enabled').onchange=syncLiveCalloutFields;
$('session-timing').onclick=()=>{
  tick();if(state.finished)return;
  for(const [prefix,value] of [['session-game',state.gameMs],['session-change',state.changeMs]]){
    $(prefix+'-minutes').value=Math.floor(value/60000);$(prefix+'-seconds').value=value/1000%60;
  }
  const ending=Number.isFinite(state.endAt);
  $('session-end-enabled').checked=ending;
  const endTime=new Date(state.endAt);
  setEndTimeFields('session-end-time',ending?`${padTime(endTime.getHours())}:${padTime(endTime.getMinutes())}`:'');
  $('session-end-mode').value=state.endMode??'hard';
  const minimum=state.minGameMs??Math.min(120000,state.gameMs);
  $('session-min-game-minutes').value=Math.floor(minimum/60000);$('session-min-game-seconds').value=minimum/1000%60;
  $('session-label-mode').value=labelModeFor(state);
  $('session-keep-awake').checked=state.keepAwake!==false;
  fillLiveAudio();syncSessionEndFields();selectLiveSettingsTab('session');
  $('session-save-defaults').checked=false;$('session-save-defaults-label').textContent=`Save as the ${state.teams}-team defaults`;
  $('timing-error').textContent='';$('timing-dialog').showModal();
};
function syncSessionEndFields(){
  const enabled=$('session-end-enabled').checked,hard=$('session-end-mode').value==='hard';
  enableEndTimeFields('session-end-time',enabled);$('session-end-mode').disabled=!enabled;
  $('session-min-game-minutes').disabled=!enabled||!hard;$('session-min-game-seconds').disabled=!enabled||!hard;
}
$('session-end-enabled').onchange=syncSessionEndFields;$('session-end-mode').onchange=syncSessionEndFields;
$('cancel-timing').onclick=()=>$('timing-dialog').close();
$('timing-form').addEventListener('invalid',event=>{if(event.target.closest('#live-audio-panel'))selectLiveSettingsTab('audio');else if(event.target.closest('#live-session-panel'))selectLiveSettingsTab('session');},true);
$('timing-form').onsubmit=event=>{
  event.preventDefault();
  try {
    tick();
    const duration=prefix=>(Number($(prefix+'-minutes').value)*60+Number($(prefix+'-seconds').value))*1000;
    const now=Date.now(),gameMs=duration('session-game'),minGameMs=duration('session-min-game');
    if($('session-end-enabled').checked&&$('session-end-mode').value==='hard'&&(!durationOK(minGameMs)||minGameMs>gameMs))throw new Error('Minimum final game must be at least 1 second and no longer than a full game.');
    const draft=structuredClone(state);
    updateSessionTiming(draft,gameMs,duration('session-change'),now);
    updateSessionEnd(draft,{endEnabled:$('session-end-enabled').checked,endTime:readEndTimeFields('session-end-time'),endMode:$('session-end-mode').value,minGameMs},now);
    const audio=readLiveAudio();draft.audio=audio;draft.labelMode=LABEL_MODES.includes($('session-label-mode').value)?$('session-label-mode').value:'colors';draft.keepAwake=$('session-keep-awake').checked;
    Object.assign(state,draft);
    ensureTeamLabels();
    const saveDefaults=$('session-save-defaults').checked;
    if(saveDefaults){
      const teams=state.teams,saved=profileFor(preferences,teams);
      const endEnabled=$('session-end-enabled').checked,endTime=readEndTimeFields('session-end-time')||saved.endTime;
      if(endScheduleFor(saved).enabled){
        saved.endSchedule=endScheduleFor(saved);
        saved.endSchedule.days[new Date(now).getDay()]={enabled:endEnabled,time:endTime};
      } else {saved.endEnabled=endEnabled;saved.endTime=endTime;}
      Object.assign(saved,{gameMs:state.gameMs,changeMs:state.changeMs,labelMode:state.labelMode,...audio,endMode:$('session-end-mode').value,minGameMs});preferences.keepAwake=state.keepAwake;
      preferences.profiles[teams]=saved;
      if(preferences.setupTeams===teams)Object.assign(preferences,profileFor(preferences,teams));
      shareEndDefaults(preferences,saved);
    }
    wantWake=state.keepAwake;if(wantWake)acquireWake();else releaseWake();
    if(!audio.sounds)sounds.stop();else void sounds.unlock();
    persist();render();$('timing-dialog').close();announce(saveDefaults?`Session settings updated and saved as the ${state.teams}-team defaults.`:'Session settings updated. Saved defaults unchanged.');
  }catch(error){$('timing-error').textContent=error.message;}
};

function openUpcomingGames(){
  tick();if(!state||state.finished)return;
  const games=upcomingGames(state,Date.now());
  $('upcoming-note').textContent=Number.isFinite(state.endAt)
    ? `${games.length} ${games.length===1?'game':'games'} can start before ${new Date(state.endAt).toLocaleTimeString([], {hour:'numeric',minute:'2-digit'})}. Choose one to play it now.`
    : `Continuous rotation · showing the next complete ${SCHEDULES[state.pendingTeams?.teams??state.teams].length}-game cycle. Choose one to play it now.`;
  const rows=games.map(game=>{
    const button=document.createElement('button');button.type='button';button.className='upcoming-game';button.dataset.offset=game.offset;
    button.setAttribute('aria-label',`Play game ${game.game}: ${matchupName(game.match[0],game.colors)} versus ${matchupName(game.match[1],game.colors)} now`);
    const label=document.createElement('span');label.className='upcoming-game-number';label.textContent=`GAME ${game.game}`;
    const match=document.createElement('span');match.className='upcoming-game-match';match.innerHTML=matchHTML(game.match,game.colors);
    const time=document.createElement('span');time.className='upcoming-game-time';time.textContent=Number.isFinite(state.endAt)?new Date(game.kickoff).toLocaleTimeString([], {hour:'numeric',minute:'2-digit'}):'Play now';
    button.append(label,match,time);return button;
  });
  $('upcoming-games-list').replaceChildren(...rows);
  if(!$('upcoming-dialog').open)$('upcoming-dialog').showModal();
}
$('upcoming-games').onclick=openUpcomingGames;
$('upcoming-games-list').onclick=event=>{
  const button=event.target.closest('.upcoming-game');if(!button)return;
  $('upcoming-dialog').close();selectGame(1,null,Number(button.dataset.offset));
};
function summaryTime(ms) {
  const seconds=Math.max(0,Math.round(ms/1000)),hours=Math.floor(seconds/3600),minutes=Math.floor(seconds%3600/60),rest=seconds%60;
  return hours?`${hours}h ${minutes}m ${rest}s`:minutes?`${minutes}m ${rest}s`:`${rest}s`;
}
function openSessionSummary() {
  const summary=summarizeSession(state);
  $('summary-total-time').textContent=summaryTime(summary.totalSessionMs);
  $('summary-average-time').textContent=summaryTime(summary.averagePlayingMs);
  $('summary-games').textContent=String(summary.totalGames);
  const rows=summary.teams.map(team=>{
    const row=document.createElement('div');row.className='summary-row';row.setAttribute('role','row');
    const name=document.createElement('span');name.setAttribute('role','cell');
    if(state.labelMode==='letters'){
      const marker=document.createElement('i');marker.className='summary-letter';marker.textContent=state.teamLabels?.[team.color]??'?';name.append(marker,identityName(team.color));
    } else {
      const color=document.createElement('i');color.className='summary-color';color.dataset.color=team.color;name.append(color,team.color);
    }
    const games=document.createElement('strong');games.setAttribute('role','cell');games.textContent=team.games;
    const time=document.createElement('strong');time.setAttribute('role','cell');time.textContent=summaryTime(team.playingMs);row.append(name,games,time);return row;
  });
  $('summary-team-rows').replaceChildren(...rows);
  $('summary-empty').hidden=summary.teams.length>0;
  if(!$('session-summary-dialog').open)$('session-summary-dialog').showModal();
}
const requestSessionEnd=()=>state.finished?openSessionSummary():$('end-session-dialog').showModal();
$('end-session').onclick=requestSessionEnd;
$('cancel-end-session').onclick=()=>$('end-session-dialog').close();
$('confirm-end-session').onclick=()=>{sounds.stop();endSession(state,Date.now());persist();render();$('end-session-dialog').close();openSessionSummary();announce('Session complete.');};
$('summary-back-to-selection').onclick=()=>{$('session-summary-dialog').close();backToSelection();};
$('restart').onclick=()=>{sounds.stop();state={...fresh(state.teams, state.colors, state.gameMs, state.changeMs),sessionRoster:!!state.sessionRoster,clockView:true,keepAwake:state.keepAwake!==false,startCountdown:state.startCountdown,audio:audioFor(state.audio??preferences),labelMode:state.labelMode,teamLabels:{...state.teamLabels},...(Number.isFinite(state.endAt)?{endAt:state.endAt,endMode:state.endMode,minGameMs:state.minGameMs}:{})};wantWake=state.keepAwake;persist();render();$('options-dialog').close();$('timing-dialog').close();$('start').focus();announce('Rotation restarted at game 1. Timer paused.');};
function backToSelection(){sounds.stop();state=null;wantWake=preferences.keepAwake;releaseWake();persist();render();$('options-dialog').close();$('timing-dialog').close();if($('team-count-dialog').open)$('team-count-dialog').close();$('setup-settings').focus();}
$('back-to-selection').onclick=backToSelection;
$('home-link').onclick=event=>{event.preventDefault();backToSelection();};
$('schedule-button').onclick=()=>{
  const a=audit(state.teams), s=SCHEDULES[state.teams];
  $('schedule-title').textContent=`${state.teams} teams. ${s.length} ${s.length===1?'game':'games'}. Repeat.`;
  $('audit-summary').textContent=`Each team plays ${a.counts.A} ${a.counts.A===1?'game':'games'} (${Number((a.counts.A*state.gameMs/60000).toFixed(2))} minutes) per loop. Every pairing appears ${state.teams===5?'twice':'once'}. Maximum rest: ${Math.max(...Object.values(a.maxRest))} ${Math.max(...Object.values(a.maxRest))===1?'game':'games'}.`;
  $('schedule-list').innerHTML=s.map((m,i)=>`<div class="schedule-row ${i===(state.game-1)%s.length?'active':''}"><span>Game ${i+1}</span><span>${colorName(m[0])} vs ${colorName(m[1])}</span></div>`).join('');
  $('audit-details').textContent=a.conflicts.length?(state.teams>=4?'Exact supplied schedule: consecutive appearances at ':'Repeating schedule: consecutive appearances at ')+a.conflicts.map(c=>`${colorName(c.team)}, ${c.from}→${c.to}`).join('; ')+(state.teams===4 ? '. Four teams cannot play all six unique matchups without consecutive appearances: after any pairing, the only disjoint pairing is its complement.' : state.teams===3 ? '. With three teams, every two matchups share one team. Each team plays twice per loop and rests at most one game.' : '. With two teams, both teams play every game. Use the changeover for a break.'):'Verified across the loop boundary: no consecutive appearances. Every team rests at most two games.';
  $('team-history').replaceChildren();
  for(const item of state.teamHistory || []) {
    const row=document.createElement('p');row.textContent=`${item.teams} teams · ended after game ${item.lastGame} · ${Object.entries(item.colors).map(([team,color])=>identityName(color,team)).join(', ')}`;
    $('team-history').append(row);
  }
  $('team-history-section').hidden=!(state.teamHistory?.length);
  $('schedule-dialog').showModal();
};
for(const button of document.querySelectorAll('[data-sound]')) button.onclick=async()=>{
  $('sound-status').textContent='Preparing audio…';
  const ready=await sounds.unlock();
  if(!$('options-dialog').open || $('settings-audio-panel').hidden)return;
  $('sound-status').textContent=ready ? 'Preview playing. Check your device volume.' : 'Audio unavailable. Check browser and device sound settings.';
  if(ready){sounds.stop();const cue=button.dataset.sound,letters=document.querySelector('[name="team-label-mode"]:checked')?.value==='letters',up=letters?['A','B']:['Red','Blue'],deck=letters?['C','D']:['Purple','Black'];if(cue==='countdown')sounds.previewCountdown();else if(cue==='lineup')sounds.sayTeams(up,deck);else {sounds.play(cue,{crowd:$('sounds-enabled').checked && $('crowd-enabled').checked});if(WARNING_CUES.includes(cue)&&$('lineup-enabled').checked&&$(`${cue}-callout-enabled`).checked)sounds.sayDeck(deck,{delay:sounds.duration(cue)+0.2,replace:false});}
    if(sounds.failedAssets.length)$('sound-status').textContent='Some recordings could not load. Available fallback cues will play. Reopen online to reload audio.';}
};
for(const button of document.querySelectorAll('[data-session-sound]')) button.onclick=async()=>{
  $('session-sound-status').textContent='Preparing audio…';
  const ready=await sounds.unlock();
  if(!$('timing-dialog').open || $('live-audio-panel').hidden)return;
  $('session-sound-status').textContent=ready?'Preview playing. Check your device volume.':'Audio unavailable. Check browser and device sound settings.';
  if(ready){
    sounds.stop();const cue=button.dataset.sessionSound;
    const letters=$('session-label-mode').value==='letters',up=letters?['A','B']:['Red','Blue'],deck=letters?['C','D']:['Purple','Black'];
    if(cue==='countdown')sounds.previewCountdown();
    else if(cue==='lineup')sounds.sayTeams(up,deck);
    else {
      sounds.play(cue,{crowd:$('session-sounds-enabled').checked&&$('session-crowd-enabled').checked});
      if(WARNING_CUES.includes(cue)&&$('session-lineup-enabled').checked&&$(`session-${cue}-callout-enabled`).checked)sounds.sayDeck(deck,{delay:sounds.duration(cue)+0.2,replace:false});
    }
    if(sounds.failedAssets.length)$('session-sound-status').textContent='Some recordings could not load. Available fallback cues will play. Reopen online to reload audio.';
  }
};
$('options-dialog').addEventListener('close',()=>sounds.stop());
$('timing-dialog').addEventListener('close',()=>sounds.stop());
$('install-button').onclick=()=> $('install-dialog').showModal();
async function acquireWake() {
  if(!wantWake || document.visibilityState!=='visible') return;
  if(nativeHost){nativeHost.postMessage({keepAwake:true});setWakeStatus('Active');return;}
  try {wakeLock=await navigator.wakeLock.request('screen');setWakeStatus('Active');wakeLock.addEventListener('release',()=>{setWakeStatus(wantWake?'Suspended':'');wakeLock=null;});}
  catch { setWakeStatus('Unavailable — check display settings'); }
}
function setWakeStatus(message){$('session-wake-status').textContent=message;$('wake-support-note').textContent=message==='Not supported in this browser'?message:'';}
async function releaseWake(){nativeHost?.postMessage({keepAwake:false});try{await wakeLock?.release();}catch{}wakeLock=null;setWakeStatus('');}
if(!nativeHost && !('wakeLock' in navigator)) { $('keep-awake-enabled').disabled=true;$('session-keep-awake').disabled=true;setWakeStatus('Not supported in this browser'); }
document.addEventListener('visibilitychange',async()=>{
  if(document.visibilityState!=='visible'){
    const session=state;
    if(sounds.scheduleBackground && session?.running && !session.finished && activeAudio().sounds &&
       (sounds.buffers.size || await sounds.unlock()) &&
       document.visibilityState!=='visible' && state===session && session.running && !session.finished) {
      sounds.scheduleBackground(backgroundAudioEvents(session,Date.now()),activeAudio());
    }
  }else{
    sounds.cancelBackground?.();tick();if(wantWake&&!wakeLock)acquireWake();
  }
  persist();
});
window.addEventListener('pagehide',persist);
restore();if(state){delete state.premiumUnlocked;delete state.accessLimitMs;delete state.accessEndAt;if(state.finishReason==='premium-limit'){delete state.finished;delete state.finishedAt;delete state.finishReason;state.running=false;state.deadline=null;state.remaining=state.phase==='game'?state.gameMs:state.changeMs;}settle(state,Date.now());}persist();render();setInterval(tick,200);setInterval(()=>{if(state?.running)persist();},5000);
if(nativeHost){
  $('install-button').hidden=true;
  if(state?.running && !state.finished && activeAudio().sounds)void sounds.unlock();
}
if(!nativeHost && 'serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(()=>{});
createSubstitutionApp({sounds});
