package br.com.zypay.app

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class LockMachineTest {
    @Test fun locksOnFirstOpen() {
        val m = LockMachine()
        assertTrue(m.onResume(prompting = false, secure = true))
        assertTrue(m.locked)
        assertFalse("não pede duas vezes", m.onResume(false, true))
    }

    @Test fun noLockWithoutSecureLockScreen() {
        val m = LockMachine()
        assertFalse(m.onResume(false, secure = false))
        assertFalse(m.locked)
    }

    @Test fun shortBackgroundKeepsUnlocked() {
        val m = LockMachine(30_000)
        m.onResume(false, true); m.unlocked()
        m.onStop(1_000, false)
        m.onStart(20_000, false)
        assertFalse(m.onResume(false, true))
        assertFalse(m.locked)
    }

    @Test fun longBackgroundLocks() {
        val m = LockMachine(30_000)
        m.onResume(false, true); m.unlocked()
        m.onStop(1_000, false)
        m.onStart(31_000, false)
        assertTrue(m.onResume(false, true))
        assertTrue(m.locked)
    }

    @Test fun authPromptDoesNotCountAsBackground() {
        val m = LockMachine(30_000)
        m.onResume(false, true)
        m.onStop(1_000, prompting = true)   // tela de PIN do sistema por cima
        m.onStart(100_000, prompting = true)
        assertFalse(m.onResume(prompting = true, secure = true))
        m.unlocked()
        m.onStart(100_001, false)
        assertFalse(m.onResume(false, true))
    }

    @Test fun cancelledPromptAsksAgainAfterReturningFromBackground() {
        val m = LockMachine(30_000)
        assertTrue(m.onResume(false, true))  // usuário cancela; continua bloqueado
        assertFalse("sem laço de prompts no mesmo resume", m.onResume(false, true))
        m.onStop(5_000, false)
        m.onStart(6_000, false)
        assertTrue(m.onResume(false, true))
        assertTrue(m.locked)
    }
}
