package com.crewdocket.listener

import android.app.Activity
import android.content.ComponentName
import android.content.Intent
import android.graphics.Color
import android.graphics.Typeface
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.text.InputFilter
import android.text.InputType
import android.view.Gravity
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import java.util.concurrent.Executors

/** Pair with CrewDocket, allow notification access, done. Nothing else to set. */
class MainActivity : Activity() {

    private val io = Executors.newSingleThreadExecutor()
    private lateinit var root: LinearLayout
    private val green = Color.rgb(4, 120, 87)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        root = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(dp(24), dp(48), dp(24), dp(32)) }
        setContentView(ScrollView(this).apply { addView(root) })
    }

    override fun onResume() {
        super.onResume()
        render()
    }

    private fun render() {
        root.removeAllViews()
        root.addView(text("CrewDocket Listener", 26f, bold = true))
        val business = Api.business(this)
        val access = hasAccess()
        if (business == null) {
            root.addView(text("Keep texting customers the way you do now. When someone agrees to a day or a price, CrewDocket asks you to confirm the booking.", 16f, top = 12))
            root.addView(text("1. In CrewDocket, open the assistant and tap Get a pairing code.\n2. Type the code here.", 15f, top = 16))
            val code = EditText(this).apply {
                hint = "8-character code"
                inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_CAP_CHARACTERS or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
                filters = arrayOf(InputFilter.LengthFilter(8), InputFilter.AllCaps())
                textSize = 22f
                typeface = Typeface.MONOSPACE
            }
            root.addView(code, block(top = 16))
            root.addView(button("Pair with CrewDocket") {
                val c = code.text.toString().trim()
                io.execute {
                    val err = Api.pair(this, c, Build.MANUFACTURER + " " + Build.MODEL)
                    runOnUiThread { if (err != null) toast(err) else render() }
                }
            })
            return
        }
        root.addView(text("Paired with $business", 17f, top = 12, color = green, bold = true))
        if (!access) {
            root.addView(text("One more step: let the Listener read message notifications. Android will warn that it can read everything in notifications. It only sends conversations that talk about jobs, days or prices.", 15f, top = 16))
            root.addView(button("Allow notification access") {
                startActivity(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS))
            })
        } else {
            root.addView(text("Listening to Messages, Samsung Messages, WhatsApp and Messenger. You'll get a CrewDocket alert when something is agreed. Nothing is booked until you tap confirm in CrewDocket.", 15f, top = 16))
        }
        root.addView(text("Personal chats with no booking words never leave this phone.", 13f, top = 24, color = Color.GRAY))
        root.addView(button("Disconnect", primary = false) { Api.forget(this); render() })
    }

    private fun hasAccess(): Boolean {
        val flat = Settings.Secure.getString(contentResolver, "enabled_notification_listeners") ?: return false
        val me = ComponentName(this, ListenerService::class.java).flattenToString()
        return flat.split(":").any { it == me }
    }

    private fun text(s: String, size: Float, top: Int = 0, color: Int = Color.rgb(17, 24, 39), bold: Boolean = false) =
        TextView(this).apply {
            text = s; textSize = size; setTextColor(color)
            if (bold) setTypeface(typeface, Typeface.BOLD)
            setLineSpacing(0f, 1.2f)
            layoutParams = block(top)
        }

    private fun button(label: String, primary: Boolean = true, onClick: () -> Unit) = Button(this).apply {
        text = label; isAllCaps = false; textSize = 16f
        if (primary) { setBackgroundColor(green); setTextColor(Color.WHITE) }
        gravity = Gravity.CENTER
        layoutParams = block(top = 16)
        setOnClickListener { onClick() }
    }

    private fun block(top: Int = 0) = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(top) }
    private fun dp(v: Int) = (v * resources.displayMetrics.density).toInt()
    private fun toast(s: String) = android.widget.Toast.makeText(this, s, android.widget.Toast.LENGTH_LONG).show()
}
