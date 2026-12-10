'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createAccountStore } = require('./account-store');

function fixture() {
    const records = new Map();
    const doc = path => ({
        path,
        collection(name) { return { doc(id) { return doc(`${path}/${name}/${id}`); } }; }
    });
    const db = {
        collection(name) { return { doc(id) { return doc(`${name}/${id}`); } }; },
        async runTransaction(work) {
            const writes = [];
            const result = await work({
                async get(ref) {
                    return { exists: records.has(ref.path), data: () => records.get(ref.path) };
                },
                create(ref, value) {
                    writes.push(() => {
                        if (records.has(ref.path)) throw new Error('Already exists');
                        records.set(ref.path, value);
                    });
                },
                update(ref, value) {
                    writes.push(() => records.set(ref.path, { ...records.get(ref.path), ...value }));
                }
            });
            writes.forEach(write => write());
            return result;
        }
    };
    return { records, store: createAccountStore(db) };
}

const legacy = gold => ({
    progress: JSON.stringify({ version: 1, gold }),
    career: '{"chapterStars":[2]}',
    dailyRecruitAd: null
});

test('imports a legacy balance once and preserves its complete snapshot', async () => {
    const { records, store } = fixture();
    assert.deepEqual(await store.initialize({ uid: 'player', legacy: legacy(950) }),
        { balance: 950, debt: 0, created: true, conflict: false, requiresRestore: false });
    assert.deepEqual(await store.initialize({ uid: 'player', legacy: legacy(950) }),
        { balance: 950, debt: 0, created: false, conflict: false, requiresRestore: false });
    const backups = [...records.entries()].filter(([key]) => key.startsWith('accounts/player/legacyBackups/'));
    assert.equal(backups.length, 1);
    assert.equal(backups[0][1].progress, legacy(950).progress);
    assert.equal(backups[0][1].career, legacy(950).career);
});

test('a different device snapshot is backed up without adding its balance', async () => {
    const { records, store } = fixture();
    await store.initialize({ uid: 'player', legacy: legacy(950) });
    const result = await store.initialize({ uid: 'player', legacy: legacy(2000) });
    assert.match(result.conflictId, /^[0-9a-f-]{36}$/);
    assert.deepEqual(result, { balance: 950, debt: 0, created: false, conflict: true,
        conflictId: result.conflictId, requiresRestore: false });
    assert.deepEqual(await store.initialize({ uid: 'player', legacy: legacy(950) }),
        { balance: 950, debt: 0, created: false, conflict: true, conflictId: result.conflictId, requiresRestore: false });
    await assert.rejects(store.initialize({ uid: 'player', legacy: legacy(3000) }),
        { code: 'failed-precondition' });
    assert.equal([...records.keys()].filter(key => key.includes('/legacyBackups/')).length, 2);
    assert.equal(records.get('accounts/player').gold, 950);
});

test('new accounts start at the existing game default and do not import a later snapshot', async () => {
    const { store } = fixture();
    assert.deepEqual(await store.initialize({ uid: 'player', legacy: null }),
        { balance: 600, debt: 0, created: true, conflict: false, requiresRestore: false });
    assert.deepEqual(await store.initialize({ uid: 'player', legacy: null }),
        { balance: 600, debt: 0, created: false, conflict: false, requiresRestore: false });
    const conflict = await store.initialize({ uid: 'player', legacy: legacy(5000) });
    assert.deepEqual(conflict, { balance: 600, debt: 0, created: false, conflict: true,
        conflictId: conflict.conflictId, requiresRestore: false });
});

test('player can preview and select either backup without importing the second balance', async () => {
    for (const choice of ['original', 'incoming']) {
        const { records, store } = fixture();
        await store.initialize({ uid: 'player', legacy: legacy(950) });
        const { conflictId } = await store.initialize({ uid: 'player', legacy: legacy(2000) });
        const preview = await store.getConflict({ uid: 'player', conflictId });
        assert.deepEqual(preview, { conflictId, balance: 950, debt: 0, original: legacy(950), incoming: legacy(2000) });
        const expected = { balance: 950, debt: 0, snapshot: legacy(choice === 'original' ? 950 : 2000) };
        assert.deepEqual(await store.resolveConflict({ uid: 'player', conflictId, choice }), expected);
        assert.deepEqual(await store.resolveConflict({ uid: 'player', conflictId, choice }), expected);
        await assert.rejects(store.resolveConflict({
            uid: 'player', conflictId, choice: choice === 'original' ? 'incoming' : 'original'
        }), { code: 'failed-precondition' });
        assert.equal([...records.keys()].filter(key => key.includes('/legacyBackups/')).length, 2);
        assert.equal(records.get('accounts/player').gold, 950);
    }
});

test('a stale choice cannot resolve a later conflict', async () => {
    const { store } = fixture();
    await store.initialize({ uid: 'player', legacy: legacy(950) });
    const old = await store.initialize({ uid: 'player', legacy: legacy(2000) });
    await store.resolveConflict({ uid: 'player', conflictId: old.conflictId, choice: 'original' });
    const next = await store.initialize({ uid: 'player', legacy: legacy(2000) });
    assert.notEqual(next.conflictId, old.conflictId);
    await assert.rejects(store.resolveConflict({ uid: 'player', conflictId: old.conflictId, choice: 'original' }),
        { code: 'failed-precondition' });
});

test('a new account can keep its empty original save rather than importing a later one', async () => {
    const { store } = fixture();
    await store.initialize({ uid: 'player', legacy: null });
    const { conflictId } = await store.initialize({ uid: 'player', legacy: legacy(5000) });
    const preview = await store.getConflict({ uid: 'player', conflictId });
    assert.equal(preview.original, null);
    assert.deepEqual(await store.resolveConflict({ uid: 'player', conflictId, choice: 'original' }),
        { balance: 600, debt: 0, snapshot: null });
});

test('missing or altered backups prevent a choice from being applied', async () => {
    const { records, store } = fixture();
    await store.initialize({ uid: 'player', legacy: legacy(950) });
    const { conflictId } = await store.initialize({ uid: 'player', legacy: legacy(2000) });
    const account = records.get('accounts/player');
    const backupKey = `accounts/player/legacyBackups/${account.conflictingLegacyHash}`;
    records.set(backupKey, { ...records.get(backupKey), progress: legacy(3000).progress });
    await assert.rejects(store.getConflict({ uid: 'player', conflictId }), { code: 'failed-precondition' });
    await assert.rejects(store.resolveConflict({ uid: 'player', conflictId, choice: 'incoming' }),
        { code: 'failed-precondition' });
    assert.equal(records.get('accounts/player').conflictId, conflictId);
});

test('a device without a local save is told that the original save needs restoring', async () => {
    const { store } = fixture();
    await store.initialize({ uid: 'player', legacy: legacy(950) });
    assert.deepEqual(await store.initialize({ uid: 'player', legacy: null }),
        { balance: 950, debt: 0, created: false, conflict: false, requiresRestore: true });
    assert.deepEqual(await store.getActiveSave({ uid: 'player' }), { balance: 950, debt: 0, snapshot: legacy(950) });
    const { conflictId } = await store.initialize({ uid: 'player', legacy: legacy(2000) });
    await assert.rejects(store.getActiveSave({ uid: 'player' }), { code: 'failed-precondition' });
    await store.resolveConflict({ uid: 'player', conflictId, choice: 'incoming' });
    assert.deepEqual(await store.getActiveSave({ uid: 'player' }), { balance: 950, debt: 0, snapshot: legacy(2000) });
});

test('a missing recorded backup is not silently replaced', async () => {
    const { records, store } = fixture();
    await store.initialize({ uid: 'player', legacy: legacy(950) });
    const backupKey = [...records.keys()].find(key => key.includes('/legacyBackups/'));
    records.delete(backupKey);
    await assert.rejects(store.initialize({ uid: 'player', legacy: legacy(950) }),
        { code: 'failed-precondition' });
    assert.equal(records.has(backupKey), false);
});

test('an orphaned backup or malformed account is never overwritten', async () => {
    const { records, store } = fixture();
    await store.initialize({ uid: 'player', legacy: legacy(950) });
    const account = records.get('accounts/player');
    records.delete('accounts/player');
    await assert.rejects(store.initialize({ uid: 'player', legacy: legacy(950) }),
        { code: 'failed-precondition' });
    records.set('accounts/player', { ...account, conflictingLegacyHash: 'invalid' });
    await assert.rejects(store.initialize({ uid: 'player', legacy: legacy(950) }),
        { code: 'failed-precondition' });
});

test('invalid or oversized legacy data does not create an account or backup', async () => {
    const { records, store } = fixture();
    for (const data of [
        { progress: '{' },
        { progress: JSON.stringify({ version: 1, gold: -1 }) },
        { progress: JSON.stringify({ version: 1, gold: 1.5 }) },
        { career: 'x'.repeat(512 * 1024) },
        { unknown: 'data' }
    ]) {
        await assert.rejects(store.initialize({ uid: 'player', legacy: data }), { code: 'invalid-argument' });
    }
    assert.equal(records.size, 0);
});

test('versioned progress saves preserve old backups and allow a safe retry', async () => {
    const { records, store } = fixture();
    await store.initialize({ uid: 'player', legacy: legacy(950) });
    const initial = await store.getSaveForUpdate({ uid: 'player' });
    assert.deepEqual(initial, { balance: 950, debt: 0, revision: 0, snapshot: legacy(950) });
    const snapshot = { ...legacy(950), career: '{"chapterStars":[3]}' };
    const request = {
        uid: 'player', snapshot, expectedRevision: 0,
        requestId: '79bac9c6-97dc-4ab0-ab21-df3ba0cc6a98'
    };
    const expected = { balance: 950, debt: 0, revision: 1 };
    assert.deepEqual(await store.saveProgress(request), expected);
    assert.deepEqual(await store.saveProgress(request), expected);
    assert.deepEqual(await store.getSaveForUpdate({ uid: 'player' }), { ...expected, snapshot });
    assert.equal([...records.keys()].filter(key => key.includes('/legacyBackups/')).length, 2);
    await assert.rejects(store.saveProgress({ ...request, snapshot: legacy(950) }), { code: 'failed-precondition' });
    await assert.rejects(store.saveProgress({
        ...request, requestId: 'b3a43e3b-4a69-4a05-aa82-a6d27eb18d43'
    }), { code: 'failed-precondition' });
    assert.deepEqual(await store.getSaveForUpdate({ uid: 'player' }), { ...expected, snapshot });
});

test('progress saves reject client balance changes and unresolved or stale conflicts', async () => {
    const { records, store } = fixture();
    await store.initialize({ uid: 'player', legacy: legacy(950) });
    const request = {
        uid: 'player', snapshot: legacy(9999), expectedRevision: 0,
        requestId: '79bac9c6-97dc-4ab0-ab21-df3ba0cc6a98'
    };
    await assert.rejects(store.saveProgress(request), { code: 'failed-precondition' });
    assert.equal(records.get('accounts/player').gold, 950);
    const conflict = await store.initialize({ uid: 'player', legacy: legacy(2000) });
    await assert.rejects(store.saveProgress({ ...request, snapshot: legacy(950) }), { code: 'failed-precondition' });
    await store.resolveConflict({ uid: 'player', conflictId: conflict.conflictId, choice: 'original' });
    await assert.rejects(store.saveProgress({ ...request, snapshot: legacy(950) }), { code: 'failed-precondition' });
    assert.equal((await store.getSaveForUpdate({ uid: 'player' })).revision, 1);
});

test('progress saves reject malformed data and corrupted existing backups', async () => {
    const { records, store } = fixture();
    await store.initialize({ uid: 'player', legacy: legacy(950) });
    const request = {
        uid: 'player', snapshot: legacy(950), expectedRevision: 0,
        requestId: '79bac9c6-97dc-4ab0-ab21-df3ba0cc6a98'
    };
    await assert.rejects(store.saveProgress({ ...request, requestId: 'invalid' }), { code: 'invalid-argument' });
    await assert.rejects(store.saveProgress({ ...request, expectedRevision: -1 }), { code: 'invalid-argument' });
    await assert.rejects(store.saveProgress({ ...request, snapshot: { career: '{}' } }), { code: 'invalid-argument' });
    const account = records.get('accounts/player');
    const key = `accounts/player/legacyBackups/${account.initialLegacyHash}`;
    records.set(key, { ...records.get(key), career: '{"chapterStars":[1]}' });
    await assert.rejects(store.saveProgress(request), { code: 'failed-precondition' });
    assert.equal(records.get('accounts/player').saveRevision, 0);
});

test('a missing active backup is never replaced by a later save', async () => {
    const { records, store } = fixture();
    await store.initialize({ uid: 'player', legacy: legacy(950) });
    const account = records.get('accounts/player');
    records.delete(`accounts/player/legacyBackups/${account.initialLegacyHash}`);
    const snapshot = { ...legacy(950), career: '{"chapterStars":[3]}' };
    await assert.rejects(store.saveProgress({
        uid: 'player', snapshot, expectedRevision: 0,
        requestId: '79bac9c6-97dc-4ab0-ab21-df3ba0cc6a98'
    }), { code: 'failed-precondition' });
    assert.equal(records.get('accounts/player').saveRevision, 0);
    assert.equal([...records.keys()].filter(key => key.includes('/legacyBackups/')).length, 0);
});

test('a stale device save is backed up as a conflict without changing account balance', async () => {
    const { records, store } = fixture();
    await store.initialize({ uid: 'player', legacy: legacy(950) });
    const first = {
        uid: 'player', snapshot: { ...legacy(950), career: '{"chapterStars":[3]}' }, expectedRevision: 0,
        requestId: '79bac9c6-97dc-4ab0-ab21-df3ba0cc6a98'
    };
    const second = {
        ...first, snapshot: { ...legacy(2000), career: '{"chapterStars":[1]}' },
        requestId: 'b3a43e3b-4a69-4a05-aa82-a6d27eb18d43'
    };
    await store.saveProgress(first);
    const result = await store.saveProgress(second);
    assert.equal(result.conflict, true);
    assert.equal(result.balance, 950);
    assert.equal(result.revision, 1);
    assert.deepEqual(await store.saveProgress(second), result);
    const preview = await store.getConflict({ uid: 'player', conflictId: result.conflictId });
    assert.deepEqual(preview.original, first.snapshot);
    assert.deepEqual(preview.incoming, second.snapshot);
    await assert.rejects(store.saveProgress({ ...second, snapshot: legacy(3000) }), { code: 'failed-precondition' });
    const resolved = await store.resolveConflict({ uid: 'player', conflictId: result.conflictId, choice: 'incoming' });
    assert.equal(resolved.balance, 950);
    assert.deepEqual(resolved.snapshot, second.snapshot);
    assert.equal((await store.getSaveForUpdate({ uid: 'player' })).revision, 2);
    assert.equal(records.get('accounts/player').gold, 950);
});
