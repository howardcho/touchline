import test from 'node:test';
import assert from 'node:assert/strict';
import {fresh,toggle} from '../engine.mjs';
import {backgroundAudioEvents} from '../background-audio.mjs';

test('background schedule spans warnings, final whistle, changeover countdown, and next kickoff',()=>{
  const state=fresh(5);toggle(state,0);
  const events=backgroundAudioEvents(state,0,280000);
  assert.deepEqual(events.filter(event=>event.type==='warning').slice(0,3).map(({at,cue})=>[at,cue]),[
    [180000,'minute'],[210000,'thirty'],[230000,'ten']
  ]);
  assert.equal(events.find(event=>event.type==='whistle').at,240000);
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
