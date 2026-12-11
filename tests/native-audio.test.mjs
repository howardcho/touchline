import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {MatchSounds,AUDIO_FILES} from '../sounds.mjs';
import {NativeMatchSounds,createMatchSounds} from '../native-audio.mjs';
const fixture=()=>{
 const commands=[],durations=Object.fromEntries(Object.keys(AUDIO_FILES).map(key=>[key,key==='referee'?1.9:key==='crowd'?6:1.3]));
 const bridge={postMessage:async command=>{commands.push(command);return command.action==='prepare'?durations:null;}};
 return {sounds:new NativeMatchSounds(bridge),bridge,commands};
};
test('native audio prepares bundled recordings without a browser AudioContext',async()=>{
 const {sounds,commands,bridge}=fixture();assert.deepEqual(await Promise.all([sounds.unlock(),sounds.unlock()]),[true,true]);
 assert.equal(await sounds.unlock(),true);
 assert.equal(sounds.context,null);assert.deepEqual(sounds.failedAssets,[]);
 assert.deepEqual(commands,[{action:'prepare'}]);
 assert.ok(createMatchSounds({webkit:{messageHandlers:{touchlineAudio:bridge}}}) instanceof NativeMatchSounds);
 assert.ok(createMatchSounds({touchlineNative:{audio:bridge}}) instanceof NativeMatchSounds);
 assert.equal(createMatchSounds({}).constructor,MatchSounds);
});
test('native whistle and crowd retain the existing full-time timing and mix',async()=>{
 const {sounds,commands}=fixture();await sounds.unlock();sounds.play('whistle',{crowd:true,crowdVolume:0.15});
 const clips=commands.filter(command=>command.action==='play');
 assert.deepEqual(clips.map(({name,at,duration,volume,group})=>({name,at,duration,volume,group})),[
  {name:'referee',at:0,duration:0.4,volume:1,group:'whistle'},
  {name:'referee',at:0.85,duration:0.45,volume:1,group:'whistle'},
  {name:'referee',at:1.75,duration:1.6,volume:1,group:'whistle'},
  {name:'crowd',at:3.35,duration:6,volume:0.15,group:'crowd'}
 ]);
});
test('native team speech uses complete clips and countdown cancels competing cues',async()=>{
 const {sounds,commands}=fixture();await sounds.unlock();sounds.sayTeams(['Blue','Red'],['Purple','Black'],{delay:3.55});
 const clips=commands.filter(command=>command.action==='play');
 assert.equal(clips[0].name,'up-Red-Blue');assert.equal(clips[0].at,3.55);
 assert.equal(clips[1].name,'deck-Black-Purple');assert.equal(clips[1].at,5.1);
 sounds.sayCount(5);assert.deepEqual(commands.slice(-4).map(command=>command.group),['whistle','crowd','voice','voice']);
 assert.equal(commands.at(-1).name,'count-5');
 sounds.previewCountdown();sounds.stop();assert.equal(sounds.previewTimers.size,0);assert.equal(commands.at(-1).action,'stop');assert.ok(sounds.generation>0);
});
test('native countdown and warning recordings play in full from the beginning',async()=>{
 const {sounds,commands}=fixture();await sounds.unlock();
 const audio={sounds:true};
 for(const count of [1,2,3,4,5])sounds.sayCount(count);
 for(const cue of ['minute','thirty','ten'])sounds.play(cue);
 const foreground=commands.filter(command=>command.action==='play');
 const events=[...[1,2,3,4,5].map(count=>({type:'count',count})),...['minute','thirty','ten'].map(cue=>({type:'warning',cue}))];
 const background=events.flatMap(event=>sounds.backgroundCommands(event,audio)).filter(command=>command.action==='play');
 assert.deepEqual(foreground,background);
 assert.deepEqual(foreground.map(clip=>clip.name),['count-1','count-2','count-3','count-4','count-5','minute','thirty','ten']);
 for(const clip of foreground){
  assert.equal(clip.duration,1.3);
  assert.ok(!Object.hasOwn(clip,'offset'));
 }
});
test('letter team callouts use native device speech with the requested delay',async()=>{
 const {sounds,commands}=fixture();await sounds.unlock();
 assert.equal(sounds.sayDeck(['A','C'],{delay:1.7}),true);
 assert.deepEqual(commands.at(-1),{action:'speak',text:"Team A and team C, you're on deck!",rate:1,at:1.7});
});
test('native bridge failure does not start browser audio',async()=>{
 const sounds=new NativeMatchSounds({postMessage:async()=>{throw new Error('unavailable');}});
 assert.equal(await sounds.unlock(),false);assert.equal(sounds.context,null);
});
test('native pre-duck can be canceled before its queued cue plays',async()=>{
 const {sounds,commands}=fixture();await sounds.unlock();
 assert.equal(sounds.prime(),true);sounds.stop();
 const actions=commands.slice(1).map(({action})=>action);
 assert.equal(actions[0],'prime');assert.equal(actions.at(-1),'stop');assert.ok(actions.indexOf('prime')<actions.indexOf('stop'));
});
test('native background schedule expands warnings and final whistle into recorded commands',async()=>{
 const {sounds,commands}=fixture();await sounds.unlock();
 const audio={sounds:true,crowd:true,audioCues:{start:true,minute:true,thirty:true,ten:true,whistle:true,countdown:true,lineup:true},warningCallouts:{minute:false,thirty:false,ten:true}};
 sounds.scheduleBackground([{at:10000,type:'warning',cue:'ten',teams:['Red','Blue']},{at:20000,type:'whistle',teams:['Green','Black']}],audio);
 const schedule=commands.at(-1);assert.equal(schedule.action,'schedule');assert.equal(schedule.events.length,2);
 assert.equal(schedule.events[0].at,10);assert.ok(schedule.events[0].commands.some(command=>command.name==='ten'));
 assert.ok(schedule.events[0].commands.some(command=>command.name==='deck-Red-Blue'));
 assert.deepEqual(schedule.events[1].commands.filter(command=>command.name==='referee').map(command=>command.at),[0,.85,1.75]);
 assert.ok(schedule.events[1].commands.some(command=>command.name==='up-Green-Black'));
 sounds.cancelBackground();assert.equal(commands.at(-1).action,'cancelSchedule');
});
test('offline packaged UI boots with native audio and preserves shared settings/session separation',()=>{
 execFileSync('python3',['ios/prepare_web.py'],{cwd:new URL('..',import.meta.url)});
 const events=new Map(),elements=new Map(),stored=new Map(),element=id=>{
  if(!elements.has(id))elements.set(id,{checked:false,hidden:false,style:{},textContent:'',setAttribute(){},addEventListener(){},querySelectorAll(){return [];}});
  return elements.get(id);
 };
 const context=vm.createContext({console,structuredClone,setInterval(){},setTimeout,clearTimeout,
  localStorage:{getItem:key=>stored.get(key)??null,setItem:(key,value)=>stored.set(key,value),removeItem:key=>stored.delete(key)},
  document:{getElementById:element,querySelectorAll:()=>[],addEventListener(type,handler){events.set(type,handler);},visibilityState:'visible'},
  navigator:{},webkit:{messageHandlers:{touchlineAudio:{postMessage:async()=>({})},touchlineHost:{postMessage(){}}}},
  window:{addEventListener(){}}});
 const bundle=readFileSync(new URL('../ios/Touchline/Web/touchline.js',import.meta.url),'utf8');
 vm.runInContext(bundle,context);
 assert.equal(element('setup-time').textContent,'04:00');assert.equal(element('setup-changeover').textContent,'00:30');
 assert.equal(element('setup').hidden,false);assert.equal(element('install-button').hidden,true);
 assert.equal(JSON.parse(stored.get('touchline-preferences-v1')).profiles[5].gameMs,240000);
 const html=readFileSync(new URL('../ios/Touchline/Web/index.html',import.meta.url),'utf8');
 assert.ok(html.includes('<script src="touchline.js"></script>'));assert.ok(!html.includes('type="module"'));
 assert.match(html,/id="break-whistle-time"/);assert.match(html,/id="session-break-whistle-time"/);
 const minutes={value:'',validity:{}},seconds={value:'30',validity:{}};
 const row={querySelector:selector=>selector.includes('minutes')?minutes:seconds};
 for(const field of [minutes,seconds])Object.assign(field,{matches:()=>true,closest:()=>row});
 events.get('focusout')({target:minutes});
 assert.equal(minutes.value,'0');
 seconds.value='90';
 events.get('focusout')({target:seconds});
 assert.deepEqual([minutes.value,seconds.value],['1','30']);
});

test('foreground and background use two short referee blasts and respect whistle mute',async()=>{
 const {sounds,commands}=fixture();await sounds.unlock();
 const blasts=commands=>commands.filter(c=>c.name==='referee').map(({at,duration})=>[at,duration]);
 sounds.play('break-whistle',{crowd:true});
 const expected=[[0,.12],[.18,.12]];
 assert.deepEqual(blasts(commands),expected);
 assert.ok(!commands.some(c=>c.name==='crowd'));
 const audio={sounds:true,crowd:true};
 assert.deepEqual(blasts(sounds.backgroundCommands({type:'break-whistle'},audio)),expected);
 const merged=sounds.backgroundCommands({type:'whistle',shortWhistle:true,teams:['Red','Blue']},audio);
 assert.deepEqual(blasts(merged),expected);
 assert.ok(merged.some(c=>c.name==='crowd'));
 assert.ok(merged.some(c=>c.name==='up-Red-Blue'));
 assert.deepEqual(sounds.backgroundCommands({type:'break-whistle'},{...audio,audioCues:{whistle:true,'break-whistle':false}}),[]);
 const chirpOnly={...audio,audioCues:{whistle:false,'break-whistle':true}};
 assert.deepEqual(blasts(sounds.backgroundCommands({type:'whistle',shortWhistle:true},chirpOnly)),expected);
 const countdown=sounds.backgroundCommands({type:'count',count:3,withBreakWhistle:true},chirpOnly);
 assert.equal(countdown.find(command=>command.name==='count-3').at,0.35);
 assert.ok(!countdown.some(command=>command.group==='break-whistle'));
});
