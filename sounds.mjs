import {PALETTE,upcomingGame,matchup} from './engine.mjs';
import {canStartGame} from './session.mjs';
import {breakWhistleSecondsFor,soundEnabled} from './preferences.mjs';
// Recorded assets are decoded once per page, then scheduled with Web Audio offline.
// Synthesized cues and device speech remain a fallback if an asset cannot load.
export const TEAM_CALLOUTS = Object.freeze(PALETTE.flatMap((first,i)=>PALETTE.slice(i+1).flatMap(second=>['up','deck'].map(role=>({
  key:`${role}-${first}-${second}`,file:`callouts/${role}-${first.toLowerCase()}-${second.toLowerCase()}.mp3`
})))));
export function calloutKey(pair,role) {
  if(!['up','deck'].includes(role) || !Array.isArray(pair) || pair.length!==2 || pair[0]===pair[1])return null;
  const order=pair.every(c=>PALETTE.includes(c))?PALETTE:pair.every(c=>/^[A-E]$/.test(c))?'ABCDE'.split(''):null;
  if(!order)return null;
  const [first,second]=[...pair].sort((a,b)=>order.indexOf(a)-order.indexOf(b));
  return `${role}-${first}-${second}`;
}
export const AUDIO_FILES = Object.freeze({
  ...Object.fromEntries(TEAM_CALLOUTS.map(({key,file})=>[key,file])),
  referee:'referee.mp3', crowd:'crowd.mp3', minute:'minute.mp3', thirty:'thirty.mp3', ten:'ten.mp3', substitution:'substitution.mp3',
  ...Object.fromEntries([1,2,3,4,5].map(n=>[`count-${n}`,`count-${n}.mp3`]))
});
// Trim only measured leading room tone so the first audible syllable lands on the clock boundary.
export const AUDIO_START_OFFSETS = Object.freeze({'count-3':0.05,'count-4':0.07,'count-5':0.11,thirty:0.10,ten:0.06});
const whistlePart=part=>({...part,frequency:2600,type:'sine',volume:0.17});
export const SOUND_PLANS = {
  start: [{at:0, duration:1.25, frequency:2600, type:'sine', volume:0.17}],
  count: [{at:0, duration:0.12, frequency:880, type:'sine', volume:0.14}],
  whistle: [{at:0, duration:0.4}, {at:0.85, duration:0.45}, {at:1.75, duration:1.6}].map(whistlePart),
  'break-whistle': [{at:0,duration:0.24},{at:0.39,duration:0.28}].map(whistlePart)
};
export function lineupFor(state, offset=1) {
  const colorsAt=offset=>{const game=upcomingGame(state,offset);return [...matchup(game.teams,game.game)].map(t=>{
    const color=game.colors[t];return state.labelMode==='letters'?(state.teamLabels?.[color]??t):color;
  });};
  const up=colorsAt(offset),deck=colorsAt(offset+1);
  const upText=`Team ${up[0]} and team ${up[1]}, you're up!`,deckText=`Team ${deck[0]} and team ${deck[1]}, you're on deck!`;
  return {up,deck,upText,deckText,text:`${upText} ${deckText}`};
}
export const BREAK_WHISTLE_COUNT_DELAY = 0.7;
export function breakWhistleAt(state) {
  const leadMs=breakWhistleSecondsFor(state.audio)*1000;
  if(state.phase!=='changeover' || (state.audio && !soundEnabled(state.audio,'break-whistle')) ||
     (state.phaseMs??state.changeMs)<leadMs ||
     !Number.isFinite(state.deadline) || !canStartGame(state,state.deadline))return null;
  return state.deadline-leadMs;
}
export function timerCue(before, after, now) {
  if(!before.finished && after.finished && before.running && now>=after.finishedAt && now-after.finishedAt<=1500)return 'whistle';
  if (!before.running || !after.running) return null;
  const gameMs=after.gameMs, changeMs=after.changeMs;
  const recent = at => now >= at && now-at <= 1500;
  if (after.phase==='changeover' && (before.phase!=='changeover'||before.game!==after.game||before.segment!==after.segment)) return recent(after.deadline-changeMs) ? 'whistle' : null;
  if (after.phase==='game' && (before.phase!=='game'||before.game!==after.game||before.segment!==after.segment)) return recent(after.deadline-(after.phaseMs??gameMs)) ? 'start' : null;
  const breakAt=breakWhistleAt(after);
  if(breakAt!==null && recent(breakAt)){
    const threshold=after.deadline-breakAt;
    if(before.remaining>threshold && after.remaining<=threshold)return 'break-whistle';
  }
  // Never carry a warning across a game boundary or replay stale background cues.
  if(after.phase==='game' && before.phase==='game' && before.game===after.game && before.segment===after.segment) {
    for(const [threshold,cue] of [[10000,'ten'],[30000,'thirty'],[60000,'minute']])
      if((after.phaseMs??gameMs)>threshold && before.remaining>threshold && after.remaining<=threshold && recent(after.deadline-threshold))return cue;
  }
  return null;
}
export function timerLeadCue(before, after, lead=500) {
  if(!before.running || !after.running || before.phase!==after.phase || before.game!==after.game || before.segment!==after.segment)return null;
  const crossed=threshold=>before.remaining>threshold+lead && after.remaining<=threshold+lead && after.remaining>threshold;
  if(after.phase==='game') {
    for(const [threshold,cue] of [[60000,'minute'],[30000,'thirty'],[10000,'ten']])
      if((after.phaseMs??after.gameMs)>threshold && crossed(threshold))return cue;
    if(crossed(0))return 'whistle';
  }
  const breakAt=breakWhistleAt(after);
  if(breakAt!==null && crossed(after.deadline-breakAt))return 'break-whistle';
  if(['changeover','countdown'].includes(after.phase)) {
    for(let n=5;n>=1;n--)if(crossed(n*1000))return 'countdown';
    if(crossed(0))return 'start';
  }
  return null;
}
export function changeoverCount(before, after, now) {
  if(!before.running || !after.running || !['changeover','countdown'].includes(after.phase)) return null;
  const n=Math.ceil(after.remaining/1000);
  if(n<1 || n>5) return null;
  const entered=before.phase!==after.phase || before.game!==after.game||before.segment!==after.segment;
  const crossed=entered || Math.ceil(before.remaining/1000)>n;
  const lateness=now-(after.deadline-n*1000);
  return crossed && lateness>=0 && lateness<=350 ? n : null;
}
export class MatchSounds {
  constructor() {
    this.generation=0;this.context=null; this.active=new Set();this.previewTimers=new Set();
    this.buffers=new Map();this.groups=new Map();this.failedAssets=[];this.loadPromise=null;
    this.speech=globalThis.speechSynthesis;this.Utterance=globalThis.SpeechSynthesisUtterance;
  }
  async unlock() {
    try {
      // Prime device speech from a user tap as well as the Web Audio context.
      if(this.speech && this.Utterance && !this.speechPrimed) {
        this.speech.speak(new this.Utterance(''));this.speechPrimed=true;
      }
      this.context ||= new (window.AudioContext||window.webkitAudioContext)(); await this.context.resume(); await this.load(); return this.context.state==='running';} catch {return false;}
  }
  async load() {
    this.loadPromise ||= Promise.all(Object.entries(AUDIO_FILES).map(async([name,file])=>{
      try {
        const response=await fetch(new URL(`./audio/${file}`,import.meta.url));
        if(!response.ok)throw new Error('Audio request failed');
        const buffer=await this.context.decodeAudioData(await response.arrayBuffer());
        this.buffers.set(name,buffer);
      } catch {this.failedAssets.push(name);}
    }));
    return this.loadPromise;
  }
  prime() { return false; }
  stopGroup(group) {
    for(const [node,label] of this.groups)if(label===group){
      try{node.stop();}catch{}this.active.delete(node);this.groups.delete(node);
    }
  }
  recorded(name,{at=0,duration,volume=1,group='effect'}={}) {
    const buffer=this.buffers.get(name),ctx=this.context;
    if(!buffer || !ctx || ctx.state!=='running')return false;
    const source=ctx.createBufferSource(),gain=ctx.createGain();
    source.buffer=buffer;source.connect(gain);gain.connect(ctx.destination);
    const start=ctx.currentTime+0.02+at,length=Math.min(duration??buffer.duration,buffer.duration);
    gain.gain.setValueAtTime(0,start);gain.gain.linearRampToValueAtTime(volume,start+0.01);
    gain.gain.setValueAtTime(volume,Math.max(start+0.01,start+length-0.025));gain.gain.linearRampToValueAtTime(0,start+length);
    this.active.add(source);this.groups.set(source,group);
    source.onended=()=>{this.active.delete(source);this.groups.delete(source);source.disconnect();gain.disconnect();};
    source.start(start,0,length);return true;
  }
  stopSpeech() {this.stopGroup('voice'); try {this.speech?.cancel();} catch {} }
  stop() { this.generation++;for(const timer of this.previewTimers) clearTimeout(timer);this.previewTimers.clear();this.stopSpeech(); for(const node of this.active) {try {node.stop();} catch {}} this.active.clear();this.groups.clear(); }
  sayCount(number,{delay=0}={}) {
    if(!Number.isInteger(number) || number<1 || number>5) return false;
    this.stopGroup('whistle');this.stopGroup('crowd');
    if(this.buffers.has(`count-${number}`)){this.stopSpeech();return this.recorded(`count-${number}`,{at:delay,group:'voice'});}
    return this.speak(String(number),1.25,delay);
  }
  speak(text,rate=1,delay=0) {
    if(!this.speech || !this.Utterance) return this.play('count');
    if(delay){const timer=setTimeout(()=>{this.previewTimers.delete(timer);this.speak(text,rate);},delay*1000);this.previewTimers.add(timer);return true;}
    try {
      this.stopSpeech();
      const utterance=new this.Utterance(text);
      utterance.lang='en-US';utterance.rate=rate;utterance.volume=1;
      const voices=this.speech.getVoices();
      const voice=voices.find(v=>v.localService && /^en(-|$)/i.test(v.lang)) || voices.find(v=>/^en(-|$)/i.test(v.lang));
      if(voice)utterance.voice=voice;
      // If device speech fails, retain an audible tick alongside the visible alert.
      utterance.onerror=event=>{if(!['canceled','interrupted'].includes(event.error))this.play('count');};
      this.speech.speak(utterance);return true;
    } catch {return this.play('count');}
  }
  sayTeams(up,deck,{delay=0}={}) {
    const keys=[calloutKey(up,'up'),calloutKey(deck,'deck')];
    if(keys.some(key=>!key))return false;
    this.stopSpeech();
    // Each matchup and its instruction is one continuous spoken sentence.
    if(keys.every(key=>this.buffers.has(key))) {
      this.recorded(keys[0],{at:delay,group:'voice'});
      this.recorded(keys[1],{at:delay+this.buffers.get(keys[0]).duration+0.25,group:'voice'});
      return true;
    }
    const text=`Team ${up[0]} and team ${up[1]}, you're up! Team ${deck[0]} and team ${deck[1]}, you're on deck!`;
    return this.speak(text,1,delay);
  }
  sayPair(pair,role,{delay=0,replace=true}={}) {
    const key=calloutKey(pair,role);
    if(!key)return false;
    if(replace)this.stopSpeech();
    if(this.buffers.has(key)){this.recorded(key,{at:delay,group:'voice'});return true;}
    const text=`Team ${pair[0]} and team ${pair[1]}, you're ${role==='up'?'up':'on deck'}!`;
    return this.speak(text,1,delay);
  }
  sayUp(pair,options) { return this.sayPair(pair,'up',options); }
  sayDeck(pair,options) { return this.sayPair(pair,'deck',options); }
  duration(name,fallback=1.5) { return this.buffers.get(name)?.duration ?? fallback; }
  previewCountdown() {
    this.stop();this.sayCount(5);
    for(let i=1;i<=5;i++) {
      const timer=setTimeout(()=>{this.previewTimers.delete(timer);if(i===5)this.play('start');else this.sayCount(5-i);},i*1000);
      this.previewTimers.add(timer);
    }
  }
  play(name,{crowd=false,crowdVolume=0.45,shortWhistle=false}={}) {
    if(['minute','thirty','ten'].includes(name)) {
      if(this.buffers.has(name)){this.stopSpeech();return this.recorded(name,{group:'voice'});}
      return this.speak({minute:'One minute remaining',thirty:'Thirty seconds remaining',ten:'Ten seconds remaining'}[name]);
    }
    if(name==='crowd')return this.recorded('crowd',{volume:0.45,group:'crowd'});
    if(name==='substitution'){this.stopGroup('effect');return this.recorded('substitution',{volume:1,group:'effect'});}
    if(name==='start'){this.stopGroup('crowd');this.stopGroup('whistle');this.stopGroup('break-whistle');this.stopSpeech();}
    const plan=shortWhistle&&name==='whistle'?'break-whistle':name;
    const referee=['start','whistle','break-whistle'].includes(name);
    if(referee && this.buffers.has('referee')) {
      const group=plan==='break-whistle'?'break-whistle':'whistle';
      if(group==='break-whistle')this.stopGroup('whistle');
      this.stopGroup(group);
      for(const p of SOUND_PLANS[plan])this.recorded('referee',{at:p.at,duration:p.duration,volume:1,group});
      if(name==='whistle' && crowd)this.recorded('crowd',{at:3.35,volume:crowdVolume,group:'crowd'});
      return true;
    }
    if (!this.context || this.context.state!=='running') return false;
    const ctx=this.context, base=ctx.currentTime+0.02;
    for(const p of SOUND_PLANS[plan] || []) {
      const osc=ctx.createOscillator(), gain=ctx.createGain(), filter=ctx.createBiquadFilter();
      osc.type=p.type;osc.frequency.value=p.frequency;filter.type='lowpass';filter.frequency.value=6000;
      osc.connect(filter);filter.connect(gain);gain.connect(ctx.destination);
      const start=base+p.at, end=start+p.duration;
      gain.gain.setValueAtTime(0.0001,start);gain.gain.exponentialRampToValueAtTime(p.volume,start+0.015);
      {gain.gain.setValueAtTime(p.volume,Math.max(start+0.02,end-0.035));gain.gain.exponentialRampToValueAtTime(0.0001,end);}
      if(referee) {
        const wobble=ctx.createOscillator(), depth=ctx.createGain();wobble.frequency.value=34;depth.gain.value=65;
        wobble.connect(depth);depth.connect(osc.frequency);wobble.start(start);wobble.stop(end);this.active.add(wobble);
        wobble.onended=()=>{this.active.delete(wobble);wobble.disconnect();depth.disconnect();};
      }
      this.active.add(osc);osc.onended=()=>{this.active.delete(osc);osc.disconnect();filter.disconnect();gain.disconnect();};osc.start(start);osc.stop(end);
    }
    return true;
  }
}
