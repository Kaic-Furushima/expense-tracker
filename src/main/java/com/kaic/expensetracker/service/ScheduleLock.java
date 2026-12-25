package com.kaic.expensetracker.service;

import com.kaic.expensetracker.profile.ProfileContext;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.locks.ReentrantLock;

/**
 * One at a time, per profile, for what creates or pays things that are due (recurring payments and the monthly money of the
 * pots). The screen asks for several lists at once and each request brings them up to date first: without this, two of them
 * would see the same payment as pending and pay it twice. A {@code synchronized} method is not enough, because it lets the
 * next one in before the transaction is committed; this lock is only released after that.
 */
final class ScheduleLock {

    private static final Map<String, ReentrantLock> LOCKS = new ConcurrentHashMap<>();

    private ScheduleLock() {
    }

    /** Call first thing in a transactional method: held until the transaction ends. */
    static void hold() {
        if (!TransactionSynchronizationManager.isSynchronizationActive()) {
            throw new IllegalStateException("ScheduleLock só vale dentro de uma transação");
        }
        ReentrantLock lock = LOCKS.computeIfAbsent(ProfileContext.current(), id -> new ReentrantLock());
        if (lock.isHeldByCurrentThread()) return;
        lock.lock();
        try {
            TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
                @Override
                public void afterCompletion(int status) {
                    lock.unlock();
                }
            });
        } catch (RuntimeException e) {
            lock.unlock();
            throw e;
        }
    }
}
