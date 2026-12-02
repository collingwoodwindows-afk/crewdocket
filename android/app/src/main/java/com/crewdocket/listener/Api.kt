package com.crewdocket.listener

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

/** Talks to app.crewdocket.com. Every call runs off the main thread. */
object Api {
    private const val BASE = "https://app.crewdocket.com/api/ambient"
    private const val PREFS = "crewdocket"

    fun token(ctx: Context): String? = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString("token", null)
    fun business(ctx: Context): String? = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString("business", null)

    fun forget(ctx: Context) {
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().clear().apply()
    }

    /** Swaps the 8-character code from CrewDocket for this phone's token. Returns an error message, or null. */
    fun pair(ctx: Context, code: String, label: String): String? {
        val (status, body) = post("$BASE/claim", JSONObject().put("code", code).put("label", label), null)
        if (status != 200) return body.optString("error", "Couldn't pair. Check the code and try again.")
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
            .putString("token", body.optString("token"))
            .putString("business", body.optString("business"))
            .apply()
        return null
    }

    /** Sends picked-up messages. Returns the HTTP status (401 means the phone was disconnected). */
    fun send(ctx: Context, items: JSONArray): Int {
        val t = token(ctx) ?: return 401
        val (status, _) = post("$BASE/ingest", JSONObject().put("items", items), t)
        if (status == 401) forget(ctx)
        return status
    }

    private fun post(url: String, json: JSONObject, token: String?): Pair<Int, JSONObject> {
        return try {
            val c = URL(url).openConnection() as HttpURLConnection
            c.requestMethod = "POST"
            c.connectTimeout = 15000
            c.readTimeout = 45000
            c.doOutput = true
            c.setRequestProperty("Content-Type", "application/json; charset=utf-8")
            if (token != null) c.setRequestProperty("Authorization", "Bearer $token")
            c.outputStream.use { it.write(json.toString().toByteArray(Charsets.UTF_8)) }
            val status = c.responseCode
            val text = (if (status in 200..299) c.inputStream else c.errorStream)?.bufferedReader()?.use { it.readText() } ?: "{}"
            status to (try { JSONObject(text) } catch (e: Exception) { JSONObject() })
        } catch (e: Exception) {
            0 to JSONObject().put("error", "No connection. Try again.")
        }
    }
}
