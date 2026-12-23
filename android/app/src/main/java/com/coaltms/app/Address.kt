package com.coaltms.app

import java.net.URI

/** Turns what a person types into a server address, and refuses to send passwords over plain http on the internet. */
object Address {
    sealed interface Result
    data class Good(val url: String) : Result
    data object NotAnAddress : Result
    data object NeedsHttps : Result

    fun read(typed: String): Result {
        val text = typed.trim().trimEnd('/')
        if (text.isEmpty() || text.any { it.isWhitespace() }) return NotAnAddress
        val hasScheme = "://" in text
        val uri = try { URI(if (hasScheme) text else "http://$text") } catch (_: Exception) { return NotAnAddress }
        val host = uri.host?.lowercase() ?: return NotAnAddress
        if (uri.userInfo != null) return NotAnAddress
        val office = isOffice(host)
        if (!office && '.' !in host) return NotAnAddress
        val scheme = if (hasScheme) uri.scheme.lowercase() else if (office) "http" else "https"
        if (scheme != "http" && scheme != "https") return NotAnAddress
        if (scheme == "http" && !office) return NeedsHttps
        // The server listens on 4000 unless the office changed it, so people can leave the port out.
        val port = if (uri.port > 0) uri.port else if (scheme == "http") 4000 else -1
        val standard = (scheme == "https" && port == 443) || (scheme == "http" && port == 80)
        return Good("$scheme://$host" + if (port > 0 && !standard) ":$port" else "")
    }

    /** Addresses that never leave the building, or a private tunnel such as Tailscale (100.64 to 100.127). */
    private fun isOffice(host: String): Boolean {
        if (host == "localhost" || host.endsWith(".local")) return true
        val parts = host.split('.').map { it.toIntOrNull() ?: return false }
        if (parts.size != 4 || parts.any { it !in 0..255 }) return false
        val (a, b) = parts
        return a == 10 || a == 127 || (a == 192 && b == 168) || (a == 172 && b in 16..31) || (a == 100 && b in 64..127)
    }

    fun origin(url: String?): String? = try {
        val uri = URI(url!!)
        val port = uri.port.takeIf { it > 0 && !(uri.scheme == "https" && it == 443) && !(uri.scheme == "http" && it == 80) }
        "${uri.scheme.lowercase()}://${uri.host.lowercase()}" + (port?.let { ":$it" } ?: "")
    } catch (_: Exception) { null }
}
