package com.agedathletics.touchline;

import android.content.Context;
import android.content.res.AssetFileDescriptor;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.media.MediaMetadataRetriever;
import android.media.SoundPool;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import org.json.JSONObject;
import org.json.JSONArray;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.Iterator;
import java.util.Map;
import java.util.Locale;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.FutureTask;
import java.util.concurrent.Semaphore;
import java.util.concurrent.TimeUnit;
import java.util.function.Consumer;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;

/** Transient focus ducks other media only during cues and short gaps between them. */
final class DuckingAudio {
    private static final long DUCK_LEAD_MS = 500;
    private static final class Clip {
        final int soundId;
        final double duration, offset;
        Clip(int soundId,double duration,double offset){this.soundId=soundId;this.duration=duration;this.offset=offset;}
    }
    private static final class Entry {
        final String group; Runnable start,cutoff; int streamId; String utteranceId;
        Entry(String group){this.group=group;}
    }
    private static final class ScheduledEvent {
        Runnable prime,play;
    }
    private final Context context;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Consumer<String> onError;
    private final AudioManager manager;
    private final AudioAttributes attributes;
    private final AudioFocusRequest focusRequest;
    private final SoundPool soundPool;
    private final FutureTask<Map<String,Clip>> preload;
    private boolean closed;
    private TextToSpeech speech;
    private volatile boolean speechReady;
    private volatile Map<String,Clip> clips = Collections.emptyMap();
    private final Map<UUID,Entry> entries = new HashMap<>();
    private final Map<UUID,ScheduledEvent> scheduledEvents = new HashMap<>();
    private boolean focused;
    private final Runnable release = this::abandonFocus;

    DuckingAudio(Context context,Consumer<String> onError) {
        this.context=context;this.onError=onError;
        manager=(AudioManager)context.getSystemService(Context.AUDIO_SERVICE);
        attributes=new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA)
            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build();
        focusRequest=new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
            .setAudioAttributes(attributes).setAcceptsDelayedFocusGain(false).setWillPauseWhenDucked(true)
            .setOnAudioFocusChangeListener(change->{if(change<0)stop();},handler).build();
        soundPool=new SoundPool.Builder().setMaxStreams(8).setAudioAttributes(attributes).build();
        preload=new FutureTask<>(this::loadClips);
        new Thread(preload,"Touchline audio preload").start();
        speech=new TextToSpeech(context,status->handler.post(()->configureSpeech(status)));
    }
    private void configureSpeech(int status) {
        if(status!=TextToSpeech.SUCCESS||speech==null)return;
        speechReady=true;speech.setLanguage(Locale.UK);speech.setAudioAttributes(attributes);
        speech.setOnUtteranceProgressListener(new UtteranceProgressListener() {
            @Override public void onStart(String id) {}
            @Override public void onDone(String id) {handler.post(()->finishSpeech(id));}
            @Override public void onError(String id) {handler.post(()->{onError.accept("Unable to speak the team callout.");finishSpeech(id);});}
        });
    }

    private Map<String,Clip> loadClips() throws Exception {
        JSONObject files;
        try (java.io.InputStream stream=context.getAssets().open("audio-catalog.json")) {
            java.io.ByteArrayOutputStream bytes=new java.io.ByteArrayOutputStream();
            byte[] buffer=new byte[4096];int length;
            while((length=stream.read(buffer))!=-1)bytes.write(buffer,0,length);
            files=new JSONObject(new String(bytes.toByteArray(),StandardCharsets.UTF_8));
        }
        Semaphore loadedSamples=new Semaphore(0);
        Map<Integer,Integer> loadStatuses=new ConcurrentHashMap<>();
        synchronized(this) {
            if(closed)return Collections.emptyMap();
            soundPool.setOnLoadCompleteListener((pool,id,status)->{
                loadStatuses.put(id,status);
                loadedSamples.release();
            });
        }
        Map<String,Clip> loaded=new HashMap<>();
        Iterator<String> keys=files.keys();
        while(keys.hasNext()) {
            String key=keys.next();
            JSONObject sample=files.getJSONObject(key);
            String file=sample.getString("file");
            double offset=sample.getDouble("offset");
            MediaMetadataRetriever metadata=new MediaMetadataRetriever();
            try (AssetFileDescriptor descriptor=context.getAssets().openFd(file)) {
                metadata.setDataSource(descriptor.getFileDescriptor(),descriptor.getStartOffset(),descriptor.getLength());
                double duration=Double.parseDouble(metadata.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION))/1000.0;
                if(!Double.isFinite(duration)||duration<=0)throw new IllegalStateException("Invalid clip: "+key);
                int soundId;
                synchronized(this) {
                    if(closed)return Collections.emptyMap();
                    soundId=soundPool.load(descriptor,1);
                }
                if(soundId!=0)loaded.put(key,new Clip(soundId,duration+offset,offset));
            } catch(Exception error) {
                android.util.Log.w("Touchline","Could not preload "+key,error);
            } finally {metadata.release();}
        }
        loadedSamples.tryAcquire(loaded.size(),10,TimeUnit.SECONDS);
        synchronized(this) {
            if(closed)return Collections.emptyMap();
            soundPool.setOnLoadCompleteListener(null);
        }
        loaded.values().removeIf(clip->loadStatuses.getOrDefault(clip.soundId,-1)!=0);
        android.util.Log.i("Touchline","Preloaded "+loaded.size()+" native audio clips");
        clips=Collections.unmodifiableMap(loaded);
        return clips;
    }

    // The WebView bridge may wait for the preload without blocking the UI thread.
    JSONObject prepare() throws Exception {
        JSONObject durations=new JSONObject();
        for(Map.Entry<String,Clip> entry:preload.get().entrySet())durations.put(entry.getKey(),entry.getValue().duration);
        return durations;
    }

    // All playback operations execute on the Activity's main thread.
    void handle(JSONObject command) throws Exception {
        String action=command.getString("action");
        switch(action) {
            case "armSchedule": break;
            case "prime": prime();break;
            case "play":
                Clip clip=clips.get(command.getString("name"));
                String group=command.getString("group");
                double delay=command.getDouble("at"),duration=command.getDouble("duration"),offset=command.optDouble("offset",0),volume=command.getDouble("volume");
                if(clip==null || !validGroup(group) || !inRange(delay,0,60) || !inRange(duration,0.001,120) || Math.abs(offset-clip.offset)>0.0001 || !Double.isFinite(offset) || !inRange(volume,0,1))
                    throw new IllegalArgumentException("Invalid audio command");
                schedule(clip,group,delay,Math.min(duration,clip.duration-offset),(float)volume);break;
            case "speak":
                String text=command.getString("text");double speechDelay=command.getDouble("at"),rate=command.getDouble("rate");
                if(text.trim().isEmpty()||text.length()>240||!inRange(speechDelay,0,60)||!inRange(rate,0.7,1.3))throw new IllegalArgumentException("Invalid speech command");
                scheduleSpeech(text,speechDelay,(float)rate);break;
            case "stopGroup":
                String selected=command.getString("group");
                if(!validGroup(selected))throw new IllegalArgumentException("Invalid audio group");
                for(UUID id:new ArrayList<>(entries.keySet()))if(entries.get(id).group.equals(selected))remove(id);
                releaseIfIdle();break;
            case "schedule": schedulePlan(command.getJSONArray("events"));break;
            case "cancelSchedule": cancelSchedule();break;
            case "stop": stop();break;
            default: throw new IllegalArgumentException("Unknown audio command");
        }
    }
    private static boolean validGroup(String group) {
        return group.equals("voice")||group.equals("whistle")||group.equals("break-whistle")||group.equals("crowd")||group.equals("effect");
    }
    private static boolean inRange(double n,double min,double max){return Double.isFinite(n)&&n>=min&&n<=max;}

    private void schedulePlan(JSONArray events) throws Exception {
        if(events.length()>2500)throw new IllegalArgumentException("Audio schedule is too large");
        cancelSchedule();
        for(int index=0;index<events.length();index++){
            JSONObject event=events.getJSONObject(index);double delay=event.getDouble("at");JSONArray commands=event.getJSONArray("commands");
            if(!inRange(delay,0,12*60*60)||commands.length()<1||commands.length()>12)throw new IllegalArgumentException("Invalid scheduled audio event");
            UUID id=UUID.randomUUID();ScheduledEvent scheduled=new ScheduledEvent();long delayMs=Math.round(delay*1000);
            scheduled.prime=()->{if(!scheduledEvents.containsKey(id))return;try{prime();}catch(Exception error){onError.accept("Unable to duck other audio for the next cue.");}};
            scheduled.play=()->{
                if(scheduledEvents.remove(id)==null)return;
                for(int commandIndex=0;commandIndex<commands.length();commandIndex++)try{handle(commands.getJSONObject(commandIndex));}
                catch(Exception error){onError.accept(error.getMessage()==null?"Unable to play a scheduled cue.":error.getMessage());}
            };
            scheduledEvents.put(id,scheduled);
            handler.postDelayed(scheduled.prime,Math.max(0,delayMs-DUCK_LEAD_MS));
            handler.postDelayed(scheduled.play,delayMs);
        }
    }
    private void cancelSchedule() {
        for(ScheduledEvent scheduled:new ArrayList<>(scheduledEvents.values())){
            handler.removeCallbacks(scheduled.prime);handler.removeCallbacks(scheduled.play);
        }
        scheduledEvents.clear();
    }

    private void acquireFocus() {
        if(focused)return;
        if(manager.requestAudioFocus(focusRequest)!=AudioManager.AUDIOFOCUS_REQUEST_GRANTED)
            throw new IllegalStateException("Audio focus unavailable. Close other voice or call apps and try again.");
        focused=true;
        android.util.Log.d("Touchline","Audio focus acquired (transient may duck)");
    }
    private void prime() {
        handler.removeCallbacks(release);acquireFocus();
        handler.postDelayed(release,1100);
    }

    private void schedule(Clip clip,String group,double delay,double duration,float volume) {
        UUID id=UUID.randomUUID();Entry entry=new Entry(group);
        handler.removeCallbacks(release);
        acquireFocus();
        entry.start=()->{
            if(!entries.containsKey(id))return;
            entry.streamId=soundPool.play(clip.soundId,volume,volume,1,0,1f);
            if(entry.streamId==0) {
                onError.accept("Unable to play this audio cue.");finish(id);return;
            }
            entry.cutoff=()->finish(id);
            handler.postDelayed(entry.cutoff,Math.round(duration*1000));
        };
        entries.put(id,entry);handler.postDelayed(entry.start,Math.round(delay*1000));
    }
    private void scheduleSpeech(String text,double delay,float rate) {
        if(!speechReady)throw new IllegalStateException("Device speech is not ready yet.");
        UUID id=UUID.randomUUID();Entry entry=new Entry("voice");entry.utteranceId=id.toString();
        handler.removeCallbacks(release);acquireFocus();
        entry.start=()->{
            if(!entries.containsKey(id))return;
            speech.setSpeechRate(rate);
            Bundle options=new Bundle();options.putFloat(TextToSpeech.Engine.KEY_PARAM_VOLUME,1f);
            if(speech.speak(text,TextToSpeech.QUEUE_FLUSH,options,entry.utteranceId)==TextToSpeech.ERROR){onError.accept("Unable to speak the team callout.");finish(id);}
        };
        entries.put(id,entry);handler.postDelayed(entry.start,Math.round(delay*1000));
    }
    private void finishSpeech(String utteranceId) {
        for(Map.Entry<UUID,Entry> item:new ArrayList<>(entries.entrySet()))if(utteranceId.equals(item.getValue().utteranceId)){finish(item.getKey());return;}
    }
    private void remove(UUID id) {
        Entry entry=entries.remove(id);if(entry==null)return;
        handler.removeCallbacks(entry.start);
        if(entry.cutoff!=null)handler.removeCallbacks(entry.cutoff);
        if(entry.streamId!=0)soundPool.stop(entry.streamId);
        if(entry.utteranceId!=null)speech.stop();
    }
    private void finish(UUID id){remove(id);releaseIfIdle();}
    private void releaseIfIdle() {
        if(entries.isEmpty()&&focused){handler.removeCallbacks(release);handler.postDelayed(release,1100);}
    }
    private void abandonFocus() {
        if(entries.isEmpty()&&focused){manager.abandonAudioFocusRequest(focusRequest);focused=false;android.util.Log.d("Touchline","Audio focus released");}
    }
    void stop() {
        handler.removeCallbacks(release);
        cancelSchedule();
        for(UUID id:new ArrayList<>(entries.keySet()))remove(id);
        abandonFocus();
    }
    synchronized void shutdown() {
        stop();closed=true;preload.cancel(true);soundPool.release();
        speechReady=false;if(speech!=null)speech.shutdown();
    }
}
