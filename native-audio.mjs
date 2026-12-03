import {MatchSounds,AUDIO_FILES,AUDIO_START_OFFSETS,SOUND_PLANS,calloutKey,BREAK_WHISTLE_COUNT_DELAY} from './sounds.mjs';
import {soundEnabled,warningCalloutEnabled} from './preferences.mjs';
// Native hosts own playback and audio focus; the browser stays silent.
export class NativeMatchSounds extends MatchSounds {
  constructor(bridge) {super();this.bridge=bridge;this.backgroundArmed=false;}
  async unlock() {
    if(this.buffers.size)return true;
    this.loadPromise??=this.prepare();
    const ready=await this.loadPromise;
    if(!ready)this.loadPromise=null;
    return ready;
  }
  async prepare() {
    try {
      const durations=await this.bridge.postMessage({action:'prepare'});
      this.buffers=new Map(Object.entries(durations).map(([key,duration])=>[key,{duration}]));
      this.failedAssets=Object.keys(AUDIO_FILES).filter(key=>!this.buffers.has(key));
      return this.buffers.size>0;
    }catch {return false;}
  }
  send(command) {
    try {
      Promise.resolve(this.bridge.postMessage(command)).catch(error=>this.report(error));return true;
    }catch(error){this.report(error);return false;}
  }
  report(error) {
    console.error('Native audio unavailable:',error);
    const status=globalThis.document?.getElementById('sound-status');
    if(status)status.textContent='Audio unavailable. Check your device audio output and try again.';
  }
  recorded(name,{at=0,duration,volume=1,group='effect'}={}) {
    if(!this.buffers.has(name))return false;
    return this.send({action:'play',name,at,duration:duration??this.buffers.get(name).duration,offset:AUDIO_START_OFFSETS[name]??0,volume,group});
  }
  prime() {return this.send({action:'prime'});}
  armBackground() {
    if(this.backgroundArmed)return true;
    this.backgroundArmed=true;return this.send({action:'armSchedule'});
  }
  clip(name,{at=0,duration,volume=1,group='effect'}={}) {
    const clip=this.buffers.get(name);if(!clip)return null;
    return {action:'play',name,at,duration:duration??clip.duration,offset:AUDIO_START_OFFSETS[name]??0,volume,group};
  }
  pairCommand(pair,role,at=0) {
    const key=calloutKey(pair,role),clip=key&&this.clip(key,{at,group:'voice'});
    return clip??(key?{action:'speak',text:`Team ${pair[0]} and team ${pair[1]}, you're ${role==='up'?'up':'on deck'}!`,rate:1,at}:null);
  }
  backgroundCommands(event,audio) {
    const commands=[],stop=group=>commands.push({action:'stopGroup',group});
    const whistlePlan=(name,group='whistle')=>{
      if(group==='break-whistle')stop('whistle');
      stop(group);
      for(const {at,duration} of SOUND_PLANS[name]){
        const clip=this.clip('referee',{at,duration,group});if(clip)commands.push(clip);
      }
    };
    if(event.type==='count'){
      if(!soundEnabled(audio,'countdown'))return commands;
      stop('whistle');stop('crowd');stop('voice');
      const withWhistle=event.withBreakWhistle&&soundEnabled(audio,'break-whistle');
      const clip=this.clip(`count-${event.count}`,{at:withWhistle?BREAK_WHISTLE_COUNT_DELAY:0,group:'voice'});
      if(clip)commands.push(clip);
    }else if(event.type==='start'){
      if(!soundEnabled(audio,'start'))return commands;
      stop('crowd');stop('voice');stop('break-whistle');whistlePlan('start');
    }else if(event.type==='break-whistle'){
      if(soundEnabled(audio,'break-whistle'))whistlePlan('break-whistle','break-whistle');
    }else if(event.type==='warning'){
      const audible=soundEnabled(audio,event.cue),callout=event.teams?.length===2&&warningCalloutEnabled(audio,event.cue);
      if(audible){stop('voice');const clip=this.clip(event.cue,{group:'voice'});if(clip)commands.push(clip);}
      if(callout){const command=this.pairCommand(event.teams,'deck',(audible?this.duration(event.cue):0)+0.2);if(command)commands.push(command);}
    }else if(event.type==='whistle'){
      const whistle=soundEnabled(audio,'whistle'),crowd=soundEnabled(audio,'crowd'),lineup=event.teams?.length===2&&soundEnabled(audio,'lineup');
      const chirp=event.shortWhistle&&soundEnabled(audio,'break-whistle');
      if(chirp)whistlePlan('break-whistle','break-whistle');
      else if(whistle)whistlePlan('whistle');
      const afterWhistle=whistle?3.35:chirp?BREAK_WHISTLE_COUNT_DELAY:0;
      if(crowd){const clip=this.clip('crowd',{at:afterWhistle,volume:lineup?0.15:0.45,group:'crowd'});if(clip)commands.push(clip);}
      if(lineup){const command=this.pairCommand(event.teams,'up',whistle?3.55:chirp?BREAK_WHISTLE_COUNT_DELAY+0.2:0);if(command)commands.push(command);}
    }
    return commands;
  }
  scheduleBackground(events,audio) {
    if(!Array.isArray(events))return false;
    const schedule=events.map(event=>({at:event.at/1000,commands:this.backgroundCommands(event,audio)})).filter(event=>event.commands.length);
    if(!schedule.length)return this.cancelBackground();
    return this.send({action:'schedule',events:schedule});
  }
  cancelBackground() {return this.send({action:'cancelSchedule'});}
  stopGroup(group) {this.send({action:'stopGroup',group});}
  stopSpeech() {this.stopGroup('voice');}
  stop() {super.stop();this.backgroundArmed=false;this.send({action:'stop'});}
  speak(text,rate=1,delay=0) {
    if(typeof text!=='string'||!text.trim())return false;
    return this.send({action:'speak',text,rate,at:delay});
  }
}
export function createMatchSounds(host=globalThis) {
  const bridge=host.touchlineNative?.audio ?? host.webkit?.messageHandlers?.touchlineAudio;
  return bridge?new NativeMatchSounds(bridge):new MatchSounds();
}
