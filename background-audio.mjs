import {settle} from './engine.mjs';
import {lineupFor,breakWhistleAt} from './sounds.mjs';

const HORIZON_MS=12*60*60*1000;
const MIN_LEAD_MS=250;

// Build a complete native-audio timeline before the web view is suspended.
// Native hosts keep this schedule alive while the app is in the background.
export function backgroundAudioEvents(state,now=Date.now(),horizonMs=HORIZON_MS) {
  if(!state?.running||state.finished||!Number.isFinite(state.deadline))return [];
  const simulation=structuredClone(state),events=[],limit=now+horizonMs;
  settle(simulation,now);
  for(let phases=0;phases<400&&!simulation.finished&&simulation.running;phases++){
    const deadline=simulation.deadline;
    if(!Number.isFinite(deadline)||deadline<=now||deadline>limit)break;
    if(simulation.phase==='game'){
      for(const [threshold,cue] of [[60000,'minute'],[30000,'thirty'],[10000,'ten']]){
        const at=deadline-threshold;
        if((simulation.phaseMs??simulation.gameMs)>threshold&&at>now+MIN_LEAD_MS)events.push({at:at-now,type:'warning',cue,teams:simulation.teams>2?lineupFor(simulation).up:[]});
      }
      const after=structuredClone(simulation);settle(after,deadline+1);
      const shortWhistle=breakWhistleAt(after)===deadline;
      events.push({at:deadline-now,type:'whistle',shortWhistle,teams:!after.finished&&simulation.teams>2?lineupFor(simulation).up:[]});
    }else if(['changeover','countdown'].includes(simulation.phase)){
      const breakAt=breakWhistleAt(simulation);
      const phaseStart=deadline-(simulation.phaseMs??simulation.changeMs);
      if(breakAt!==null && breakAt>now && breakAt>phaseStart)
        events.push({at:breakAt-now,type:'break-whistle'});
      for(let count=5;count>=1;count--){
        const at=deadline-count*1000;
        if(at>=phaseStart && at>now+MIN_LEAD_MS)events.push({at:at-now,type:'count',count,withBreakWhistle:at===breakAt});
      }
      events.push({at:deadline-now,type:'start'});
    }
    const previousDeadline=deadline;
    settle(simulation,deadline+1);
    if(simulation.finished||simulation.deadline===previousDeadline)break;
  }
  return events.sort((a,b)=>a.at-b.at);
}
