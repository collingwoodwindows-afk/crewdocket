package com.crewdocket.listener

import android.app.Notification
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import androidx.core.app.NotificationCompat
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.Executors

/**
 * Reads incoming messages from the messaging apps' notifications (the same
 * text the lock screen shows) and forwards the ones that look like business
 * to CrewDocket. A conversation with no booking words never leaves the phone,
 * unless it already talked business in the last three days.
 */
class ListenerService : NotificationListenerService() {

    companion object {
        val APPS = setOf(
            "com.google.android.apps.messaging", "com.samsung.android.messaging",
            "com.whatsapp", "com.whatsapp.w4b", "com.facebook.orca", "com.facebook.mlite",
            "org.thoughtcrime.securesms", "com.textra"
        )
        // Mirrors functions/lib/ambient.js SIGNAL: words that show up when a job is being arranged.
        private val SIGNAL = Regex(
            "\\b(book|booked|booking|quote|estimate|price|cost|how much|\\$\\s?\\d|\\d+\\s?(dollars|bucks)|tomorrow|today|tonight|" +
            "monday|tuesday|wednesday|thursday|friday|saturday|sunday|next week|this week|\\d{1,2}(:\\d{2})?\\s?(am|pm)|o'?clock|" +
            "works|perfect|sounds good|see you|confirm|cancel|reschedule|rain|windows?|gutters?|eaves|eavestroughs?|lawn|snow|plow|lights|pressure wash|clean)",
            RegexOption.IGNORE_CASE
        )
        private const val ACTIVE_MS = 3L * 24 * 3600 * 1000
    }

    private val io = Executors.newSingleThreadExecutor()
    private val seen = LinkedHashSet<String>()

    override fun onNotificationPosted(sbn: StatusBarNotification) {
        if (sbn.packageName !in APPS) return
        val n = sbn.notification ?: return
        if (n.flags and Notification.FLAG_GROUP_SUMMARY != 0) return
        if (Api.token(this) == null) return

        val items = JSONArray()
        val style = NotificationCompat.MessagingStyle.extractMessagingStyleFromNotification(n)
        val extras = n.extras
        val title = (style?.conversationTitle ?: extras.getCharSequence(Notification.EXTRA_TITLE))?.toString()?.trim().orEmpty()
        if (title.isEmpty()) return

        if (style != null) {
            val me = style.user.name?.toString()
            for (m in style.messages.takeLast(6)) {
                val text = m.text?.toString()?.trim().orEmpty()
                if (text.isEmpty()) continue
                val sender = m.person?.name?.toString()
                val mine = m.person == null || (me != null && sender == me)
                add(items, sbn.packageName, title, sender ?: title, text, mine, m.timestamp)
            }
        } else {
            val text = (extras.getCharSequence(Notification.EXTRA_BIG_TEXT) ?: extras.getCharSequence(Notification.EXTRA_TEXT))?.toString()?.trim().orEmpty()
            if (text.isNotEmpty()) add(items, sbn.packageName, title, title, text, false, sbn.postTime)
        }
        if (items.length() == 0) return

        // Only conversations that look like business leave the phone.
        val prefs = getSharedPreferences("threads", MODE_PRIVATE)
        val key = sbn.packageName + "|" + title.lowercase()
        val active = System.currentTimeMillis() - prefs.getLong(key, 0) < ACTIVE_MS
        var business = active
        for (i in 0 until items.length()) if (SIGNAL.containsMatchIn(items.getJSONObject(i).getString("text"))) business = true
        if (!business) return
        prefs.edit().putLong(key, System.currentTimeMillis()).apply()

        io.execute { Api.send(applicationContext, items) }
    }

    private fun add(items: JSONArray, app: String, title: String, sender: String, text: String, me: Boolean, ts: Long) {
        val k = "$app|$title|$text|${ts / 60000}"
        synchronized(seen) {
            if (!seen.add(k)) return
            if (seen.size > 400) seen.remove(seen.first())
        }
        items.put(JSONObject().put("app", app).put("title", title).put("sender", sender).put("text", text).put("me", me).put("ts", ts))
    }
}
