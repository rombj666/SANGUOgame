'use strict';

(function (root) {
    const KEYS = {
        progress: 'sg_td_v210_progress',
        career: 'sg_td_v210_career',
        dailyRecruitAd: 'sg_td_v210_daily_free_summon'
    };
    const PENDING = 'sg_td_v210_migration_pending';
    const JOURNAL = 'sg_td_v210_migration_journal';
    const BACKUP_PREFIX = 'sg_td_v210_migration_backup_';
    const ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

    function checkSnapshot(snapshot) {
        if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot) ||
            Object.keys(snapshot).length !== Object.keys(KEYS).length ||
            Object.keys(KEYS).some(key => !Object.hasOwn(snapshot, key) ||
                (snapshot[key] !== null && typeof snapshot[key] !== 'string'))) {
            throw new Error('Invalid save snapshot.');
        }
    }

    function capture(storage) {
        return Object.fromEntries(Object.entries(KEYS).map(([field, key]) => [field, storage.getItem(key)]));
    }

    function apply(storage, snapshot) {
        checkSnapshot(snapshot);
        for (const [field, key] of Object.entries(KEYS)) {
            if (snapshot[field] === null) storage.removeItem(key);
            else storage.setItem(key, snapshot[field]);
        }
    }

    function stage(storage, { id, snapshot, balance }) {
        if (typeof id !== 'string' || !ID_PATTERN.test(id) ||
            !Number.isSafeInteger(balance) || balance < 0) throw new Error('Invalid migration request.');
        checkSnapshot(snapshot);
        if (storage.getItem(PENDING) !== null || storage.getItem(JOURNAL) !== null) {
            throw new Error('A save migration is already pending.');
        }
        if (storage.getItem(BACKUP_PREFIX + id) !== null) throw new Error('Migration was already attempted.');
        storage.setItem(PENDING, JSON.stringify({ id, snapshot, balance }));
    }

    function recover(storage, validateProgress) {
        const journalRaw = storage.getItem(JOURNAL);
        if (journalRaw !== null) {
            const journal = JSON.parse(journalRaw);
            if (!journal || typeof journal.backupKey !== 'string' ||
                !journal.backupKey.startsWith(BACKUP_PREFIX) ||
                !ID_PATTERN.test(journal.backupKey.slice(BACKUP_PREFIX.length))) {
                throw new Error('Invalid save recovery journal.');
            }
            const backupRaw = storage.getItem(journal.backupKey);
            if (backupRaw === null) throw new Error('Save recovery backup is missing.');
            const backup = JSON.parse(backupRaw);
            apply(storage, backup);
            storage.removeItem(PENDING);
            storage.removeItem(JOURNAL);
            return 'rolledBack';
        }
        const pendingRaw = storage.getItem(PENDING);
        if (pendingRaw === null) return 'none';
        const pending = JSON.parse(pendingRaw);
        if (!pending || typeof pending.id !== 'string' ||
            !ID_PATTERN.test(pending.id) ||
            !Number.isSafeInteger(pending.balance) || pending.balance < 0) throw new Error('Invalid pending migration.');
        checkSnapshot(pending.snapshot);
        const desired = { ...pending.snapshot };
        if (desired.progress === null) {
            if (pending.balance !== 600) throw new Error('Cannot restore balance without a progress save.');
        } else {
            const progress = JSON.parse(desired.progress);
            if (!progress || typeof progress !== 'object' || Array.isArray(progress)) {
                throw new Error('Invalid progress save.');
            }
            progress.gold = pending.balance;
            validateProgress(progress);
            desired.progress = JSON.stringify(progress);
        }
        for (const key of ['career', 'dailyRecruitAd']) {
            if (desired[key] !== null) {
                const value = JSON.parse(desired[key]);
                if (!value || typeof value !== 'object' || Array.isArray(value)) {
                    throw new Error('Invalid auxiliary save.');
                }
                const count = number => Number.isSafeInteger(number) && number >= 0;
                if (key === 'career' &&
                    ((value.endlessCycle !== undefined && !count(value.endlessCycle)) ||
                    (value.chapterStars !== undefined && (!Array.isArray(value.chapterStars) ||
                        !value.chapterStars.every(stars => count(stars) && stars <= 3))))) {
                    throw new Error('Invalid career save.');
                }
                if (key === 'dailyRecruitAd' &&
                    (typeof value.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value.date) || !count(value.count))) {
                    throw new Error('Invalid ad usage save.');
                }
            }
        }
        const backupKey = BACKUP_PREFIX + pending.id;
        const original = JSON.stringify(capture(storage));
        const previousBackup = storage.getItem(backupKey);
        if (previousBackup !== null && previousBackup !== original) throw new Error('Save backup already exists.');
        if (previousBackup === null) storage.setItem(backupKey, original);
        storage.setItem(JOURNAL, JSON.stringify({ backupKey }));
        apply(storage, desired);
        storage.removeItem(PENDING);
        storage.removeItem(JOURNAL);
        return 'restored';
    }

    const api = { capture, stage, recover };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.GameSaveMigration = api;
})(globalThis);
