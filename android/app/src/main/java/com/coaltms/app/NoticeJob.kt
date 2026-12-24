package com.coaltms.app

import android.Manifest
import android.annotation.SuppressLint
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import org.json.JSONArray
import java.net.HttpURLConnection
import java.net.URL
import kotlin.concurrent.thread

/** Asks the server for new trips and urgent alerts about every 15 minutes, the shortest gap Android allows. */
class NoticeJob : JobService() {
    override fun onStartJob(params: JobParameters): Boolean {
        thread {
            val again = try { check(this, quiet = false); false } catch (_: Exception) { true }
            jobFinished(params, again)
        }
        return true
    }

    override fun onStopJob(params: JobParameters) = true

    companion object {
        private const val JOB = 1
        private const val CHANNEL = "alerts"
        private const val WAITING = 2
        private const val MANY = 3

        // The boot permission is in the manifest; lint cannot see it through setPersisted.
        @SuppressLint("MissingPermission")
        fun schedule(context: Context, on: Boolean) {
            val jobs = context.getSystemService(JobScheduler::class.java)
            if (!on) { jobs.cancel(JOB); return }
            if (jobs.getPendingJob(JOB) != null) return
            jobs.schedule(
                JobInfo.Builder(JOB, ComponentName(context, NoticeJob::class.java))
                    .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY).setPeriodic(15 * 60 * 1000L).setPersisted(true).build()
            )
        }

        /** [quiet] marks what is there now as seen: the person has the app open and is looking at it. */
        @Synchronized
        fun check(context: Context, quiet: Boolean) {
            val store = Store(context)
            if (!quiet && !MainActivity.visible && store.pending > 0 && !store.reminded) {
                show(context, WAITING, context.getString(R.string.pending_title), context.getString(R.string.pending_help), "/")
                store.reminded = true
            }
            val server = store.server ?: return
            val token = store.token ?: return
            val connection = URL("$server/api/notices").openConnection() as HttpURLConnection
            val text = try {
                connection.connectTimeout = 15000
                connection.readTimeout = 20000
                connection.instanceFollowRedirects = false // never hand the login to another address
                connection.setRequestProperty("Authorization", "Bearer $token")
                when (connection.responseCode) {
                    200 -> connection.inputStream.bufferedReader().use { it.readText() }
                    401 -> { if (store.token == token) { store.token = null; schedule(context, false) }; return } // unless he signed in again meanwhile
                    else -> return
                }
            } finally { connection.disconnect() }
            val list = JSONArray(text).let { all -> List(all.length()) { all.getJSONObject(it) } }
            val seen = store.seen
            // The server sends only the first few, so one that drops out of the list and comes back is still an old one.
            store.seen = list.map { it.getString("id") }.toSet().let { now -> if (seen == null || seen.size > 500) now else seen + now }
            if (quiet || seen == null) return
            val fresh = list.filter { it.getString("id") !in seen }
            if (fresh.size > 4) show(context, MANY, context.getString(R.string.many_notices, fresh.size), fresh.joinToString("\n") { it.getString("title") }, "/")
            else for (n in fresh) show(context, 100 + (n.getString("id").hashCode() and 0xFFFFFF), n.getString("title"), n.optString("body"), n.optString("link", "/"))
        }

        fun clearWaiting(context: Context) = NotificationManagerCompat.from(context).cancel(WAITING)

        private fun show(context: Context, id: Int, title: String, body: String, link: String) {
            if (Build.VERSION.SDK_INT >= 33 && ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return
            if (Build.VERSION.SDK_INT >= 26) context.getSystemService(NotificationManager::class.java)
                .createNotificationChannel(NotificationChannel(CHANNEL, context.getString(R.string.channel), NotificationManager.IMPORTANCE_HIGH))
            val open = Intent(context, MainActivity::class.java).putExtra(MainActivity.LINK, link)
            val tap = PendingIntent.getActivity(context, id, open, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
            NotificationManagerCompat.from(context).notify(
                id,
                NotificationCompat.Builder(context, CHANNEL).setSmallIcon(R.drawable.ic_notice).setColor(ContextCompat.getColor(context, R.color.sign))
                    .setContentTitle(title).setContentText(body).setStyle(NotificationCompat.BigTextStyle().bigText(body))
                    .setPriority(NotificationCompat.PRIORITY_HIGH).setAutoCancel(true).setContentIntent(tap).build()
            )
        }
    }
}
