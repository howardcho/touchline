import test from 'node:test';
import assert from 'node:assert/strict';
import {fresh,toggle,settle} from '../engine.mjs';
import {timerCue,timerLeadCue} from '../sounds.mjs';
import {backgroundAudioEvents} from '../background-audio.mjs';

test('background schedule spans warnings, final whistle, changeover countdown, and next kickoff',()=>{
  const state=fresh(5);toggle(state,0);
  const events=backgroundAudioEvents(state,0,280000);
  assert.deepEqual(events.filter(event=>event.type==='warning').slice(0,3).map(({at,cue})=>[at,cue]),[
    [180000,'minute'],[210000,'thirty'],[230000,'ten']
  ]);
  assert.equal(events.find(event=>event.type==='whistle').at,240000);
  assert.equal(events.find(event=>event.type==='break-whistle').at,260000);
  assert.deepEqual(events.filter(event=>event.type==='count').slice(0,5).map(({at,count})=>[at,count]),[
    [265000,5],[266000,4],[267000,3],[268000,2],[269000,1]
  ]);
  assert.equal(events.find(event=>event.type==='start').at,270000);
});

test('background schedule omits stale cues and all team callouts for two teams',()=>{
  const state=fresh(2);toggle(state,0);
  const events=backgroundAudioEvents(state,225000,60000);
  assert.deepEqual(events.filter(event=>event.type==='warning').map(event=>event.cue),['ten']);
  assert.ok(events.filter(event=>['warning','whistle'].includes(event.type)).every(event=>event.teams.length===0));
});

test('exactly ten seconds shares the full-time whistle, while shorter breaks skip the warning',()=>{
  for(const changeMs of [9000,10000]) {
    const state=fresh(2,undefined,240000,changeMs);toggle(state,0);
    const events=backgroundAudioEvents(state,0,270000);
    assert.equal(events.find(event=>event.type==='whistle').shortWhistle,changeMs===10000);
    assert.ok(!events.some(event=>event.type==='break-whistle'));
    const before={...state};settle(state,240000);
    assert.equal(timerCue(before,state,240000),'whistle');
  }
});

test('running break primes and plays the two-blast cue once at ten seconds',()=>{
  const state=fresh(4);toggle(state,0);settle(state,259400);
  let before={...state};settle(state,259600);
  assert.equal(timerLeadCue(before,state),'break-whistle');
  assert.equal(timerCue(before,state,259600),null);
  before={...state};settle(state,260000);
  assert.equal(timerCue(before,state,260000),'break-whistle');
  before={...state};settle(state,260200);
  assert.equal(timerCue(before,state,260200),null);
  assert.ok(!backgroundAudioEvents(state,260200,9900).some(event=>event.type==='break-whistle'));
});

test('custom break timing applies in the foreground and background',()=>{
 const state={...fresh(4),audio:{sounds:true,breakWhistleSeconds:15}};
 toggle(state,0);settle(state,254900);
 const before={...state};settle(state,255000);
 assert.equal(timerCue(before,state,255000),'break-whistle');
 const upcoming={...fresh(4),audio:state.audio};toggle(upcoming,0);
 assert.equal(backgroundAudioEvents(upcoming,0,275000).find(event=>event.type==='break-whistle').at,255000);
 upcoming.audio.audioCues={'break-whistle':false};
 assert.ok(!backgroundAudioEvents(upcoming,0,275000).some(event=>event.type==='break-whistle'));
 state.audio=upcoming.audio;
 assert.equal(timerCue(before,state,255000),null);
});

test('a short break only schedules countdown numbers that fit in the break',()=>{
 const state={...fresh(4,undefined,240000,3000),audio:{sounds:true,breakWhistleSeconds:3}};
 toggle(state,0);
 const events=backgroundAudioEvents(state,0,245000);
 assert.equal(events.find(event=>event.type==='whistle').shortWhistle,true);
 assert.deepEqual(events.filter(event=>event.type==='count').map(({at,count,withBreakWhistle})=>[at,count,withBreakWhistle]),[
  [240000,3,true],[241000,2,false],[242000,1,false]
 ]);
});
