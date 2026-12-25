package com.coaltms.app

import android.content.Context
import androidx.core.content.edit

/** The few things the app itself remembers. Private to the app and left out of phone backups. */
class Store(context: Context) {
    private val prefs = context.getSharedPreferences("coal-tms", Context.MODE_PRIVATE)

    var server: String?
        get() = prefs.getString("server", null)
        set(value) = prefs.edit { clear(); putString("server", value) } // a new server means a new login and new notices
    var token: String?
        get() = prefs.getString("token", null)
        set(value) = prefs.edit { if (value.isNullOrEmpty()) { remove("token"); remove("seen") } else putString("token", value) }
    var pending: Int
        get() = prefs.getInt("pending", 0)
        set(value) = prefs.edit { putInt("pending", value) }
    var reminded: Boolean
        get() = prefs.getBoolean("reminded", false)
        set(value) = prefs.edit { putBoolean("reminded", value) }
    /** Ids already shown. Null until the first check, so signing in does not set off a pile of old alerts. */
    var seen: Set<String>?
        get() = prefs.getStringSet("seen", null)?.toSet()
        set(value) = prefs.edit { putStringSet("seen", value) }
}
