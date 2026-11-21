package com.agedathletics.touchline;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.os.IBinder;

/** Keeps the native cue scheduler eligible for audio focus while Touchline is hidden. */
public final class BackgroundAudioService extends Service {
    private static final String CHANNEL="touchline_match_audio";
    private static final int NOTIFICATION_ID=2147;

    static void start(Context context) {
        Intent intent=new Intent(context,BackgroundAudioService.class);
        if(Build.VERSION.SDK_INT>=26)context.startForegroundService(intent);else context.startService(intent);
    }
    static void stop(Context context) {context.stopService(new Intent(context,BackgroundAudioService.class));}

    @Override public void onCreate() {
        super.onCreate();
        NotificationManager manager=(NotificationManager)getSystemService(NOTIFICATION_SERVICE);
        if(Build.VERSION.SDK_INT>=26)manager.createNotificationChannel(new NotificationChannel(CHANNEL,"Match timer audio",NotificationManager.IMPORTANCE_LOW));
        Intent open=new Intent(this,MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP|Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent pending=PendingIntent.getActivity(this,0,open,PendingIntent.FLAG_UPDATE_CURRENT|PendingIntent.FLAG_IMMUTABLE);
        Notification notification=new Notification.Builder(this,CHANNEL)
            .setSmallIcon(R.mipmap.ic_launcher).setContentTitle("Touchline match timer")
            .setContentText("Warnings and whistles are active in the background")
            .setContentIntent(pending).setOngoing(true).setCategory(Notification.CATEGORY_SERVICE).build();
        startForeground(NOTIFICATION_ID,notification);
    }
    @Override public int onStartCommand(Intent intent,int flags,int startId){return START_NOT_STICKY;}
    @Override public IBinder onBind(Intent intent){return null;}
}
