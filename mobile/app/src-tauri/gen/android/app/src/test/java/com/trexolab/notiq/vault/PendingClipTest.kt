package com.trexolab.notiq.vault

import org.junit.Assert.*
import org.junit.Test

class PendingClipTest {
    @Test fun backgroundThenResumePreservesOtherCopies() {
        val clip = PendingClip()
        clip.record("first", 30)
        assertFalse(clip.ready(29))
        assertTrue(clip.ready(31))
        assertFalse(clip.owns(null))
        assertFalse(clip.owns("replacement"))
        assertTrue(clip.owns("first"))
        clip.finish()
        assertFalse(clip.ready(32))
    }

    @Test fun olderCallbacksCannotClearNewCopiesEarly() {
        val clip = PendingClip()
        clip.record("old", 10)
        clip.record("new", 20)
        assertFalse(clip.ready(10))
        assertFalse(clip.owns("old"))
        clip.expire()
        assertTrue(clip.ready(11))
        assertTrue(clip.owns("new"))
    }
}
