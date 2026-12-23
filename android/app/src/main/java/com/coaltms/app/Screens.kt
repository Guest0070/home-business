package com.coaltms.app

import android.app.Activity
import android.content.Context
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat

internal fun Context.dp(value: Int) = (value * resources.displayMetrics.density).toInt()

/** Newer phones draw apps under the status bar and keyboard, so leave room for both. */
internal fun Activity.fillScreen(content: View) {
    WindowCompat.setDecorFitsSystemWindows(window, false)
    WindowCompat.getInsetsController(window, window.decorView).run { isAppearanceLightStatusBars = false; isAppearanceLightNavigationBars = false }
    ViewCompat.setOnApplyWindowInsetsListener(content) { view, all ->
        val room = all.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout() or WindowInsetsCompat.Type.ime())
        view.setPadding(room.left, room.top, room.right, room.bottom)
        WindowInsetsCompat.CONSUMED
    }
    setContentView(content)
}

/** A simple green page: a heading, some words, then whatever [build] adds. */
internal fun Context.greenPage(build: LinearLayout.() -> Unit): ScrollView {
    val column = LinearLayout(this).apply {
        orientation = LinearLayout.VERTICAL
        gravity = Gravity.CENTER_VERTICAL
        setPadding(dp(24), dp(24), dp(24), dp(24))
        build()
    }
    return ScrollView(this).apply {
        isFillViewport = true
        setBackgroundColor(ContextCompat.getColor(context, R.color.sign))
        addView(column, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
    }
}

internal fun LinearLayout.words(text: CharSequence, size: Float = 17f, bold: Boolean = false) = TextView(context).also {
    it.text = text
    it.textSize = size
    it.setTextColor(Color.WHITE)
    if (bold) it.typeface = Typeface.DEFAULT_BOLD
    addView(it, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { bottomMargin = context.dp(14) })
}

internal fun LinearLayout.action(text: Int, strong: Boolean, onClick: () -> Unit) = Button(context).also {
    it.setText(text)
    it.isAllCaps = false
    it.textSize = 18f
    it.minHeight = context.dp(56)
    it.setTextColor(if (strong) Color.BLACK else Color.WHITE)
    it.background = GradientDrawable().apply {
        cornerRadius = context.dp(6).toFloat()
        setColor(if (strong) ContextCompat.getColor(context, R.color.plate) else Color.TRANSPARENT)
        setStroke(context.dp(2), if (strong) Color.BLACK else Color.WHITE)
    }
    it.setOnClickListener { onClick() }
    addView(it, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = context.dp(10) })
}
