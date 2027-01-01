package com.trexolab.notiq.vault

/** A missing description is inconclusive. Keep this receipt until the clipboard is visible again. */
internal class PendingClip {
    var id: String? = null
        private set
    private var due = 0L

    fun record(token: String, deadline: Long) {
        id = token
        due = deadline
    }

    fun ready(now: Long) = id != null && now >= due
    fun owns(token: String?) = id != null && id == token
    fun expire() { due = 0L }
    fun finish() { id = null }
}
