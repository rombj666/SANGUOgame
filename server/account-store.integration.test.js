'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID, createHash } = require('node:crypto');
const { initializeApp, deleteApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const { createAccountStore } = require('./account-store');
const { createPurchaseStore } = require('./purchase-store');
const { createPurchaseHandler } = require('./purchase-handler');
const { accountId } = require('./purchase');

test('Firestore transactions import once and retain both conflicting saves',
    { skip: !process.env.FIRESTORE_EMULATOR_HOST }, async () => {
        assert.match(process.env.FIRESTORE_EMULATOR_HOST, /^(localhost|127\.0\.0\.1):\d+$/);
        const app = initializeApp({ projectId: 'demo-sanguo' }, randomUUID());
        try {
            const db = getFirestore(app);
            const store = createAccountStore(db);
            const uid = `test-${randomUUID()}`;
            const snapshot = gold => ({ progress: JSON.stringify({ version: 1, gold }) });
            const first = snapshot(950);
            const results = await Promise.all([
                store.initialize({ uid, legacy: first }),
                store.initialize({ uid, legacy: first })
            ]);
            assert.deepEqual(results.map(result => result.created).sort(), [false, true]);
            assert.ok(results.every(result => result.balance === 950 && !result.conflict));

            const conflict = await store.initialize({ uid, legacy: snapshot(2000) });
            assert.equal(conflict.conflict, true);
            assert.equal(conflict.balance, 950);
            await assert.rejects(store.initialize({ uid, legacy: snapshot(3000) }),
                { code: 'failed-precondition' });

            const account = await db.collection('accounts').doc(uid).get();
            const backups = await account.ref.collection('legacyBackups').get();
            assert.equal(account.data().gold, 950);
            assert.deepEqual(backups.docs.map(doc => JSON.parse(doc.data().progress).gold).sort((a, b) => a - b),
                [950, 2000]);
            const clientRead = await fetch(`http://${process.env.FIRESTORE_EMULATOR_HOST}/v1/projects/demo-sanguo/databases/(default)/documents/accounts/${uid}`);
            assert.equal(clientRead.status, 403);

            const preview = await store.getConflict({ uid, conflictId: conflict.conflictId });
            assert.equal(JSON.parse(preview.original.progress).gold, 950);
            assert.equal(JSON.parse(preview.incoming.progress).gold, 2000);
            const choices = await Promise.allSettled([
                store.resolveConflict({ uid, conflictId: conflict.conflictId, choice: 'original' }),
                store.resolveConflict({ uid, conflictId: conflict.conflictId, choice: 'incoming' })
            ]);
            assert.equal(choices.filter(result => result.status === 'fulfilled').length, 1);
            assert.equal(choices.filter(result => result.status === 'rejected')[0].reason.code, 'failed-precondition');
            assert.equal((await account.ref.get()).data().gold, 950);
            assert.equal((await account.ref.collection('legacyBackups').get()).size, 2);
        } finally {
            await deleteApp(app);
        }
    });

test('racing a refund against purchase delivery never grants refunded gold',
    { skip: !process.env.FIRESTORE_EMULATOR_HOST }, async () => {
        assert.match(process.env.FIRESTORE_EMULATOR_HOST, /^(localhost|127\.0\.0\.1):\d+$/);
        const app = initializeApp({ projectId: 'demo-sanguo' }, randomUUID());
        try {
            const db = getFirestore(app);
            const uid = `test-${randomUUID()}`;
            await createAccountStore(db).initialize({ uid, legacy: null });
            const store = createPurchaseStore(db);
            const tokenHash = createHash('sha256').update(randomUUID()).digest('hex');
            const results = await Promise.allSettled([
                store.creditOnce({ uid, tokenHash, productId: 'gold_300', amount: 300, canCreate: true }),
                store.voidOnce({ tokenHash })
            ]);
            assert.equal(results[1].status, 'fulfilled');
            if (results[0].status === 'rejected') assert.equal(results[0].reason.code, 'failed-precondition');
            const account = (await db.collection('accounts').doc(uid).get()).data();
            assert.equal(account.gold, 600);
            assert.equal(account.goldDebt, 0);
            assert.equal((await db.collection('purchases').doc(tokenHash).get()).data().status, 'voided');

            const second = createHash('sha256').update(randomUUID()).digest('hex');
            await store.creditOnce({ uid, tokenHash: second, productId: 'gold_300', amount: 300, canCreate: true });
            const refunds = await Promise.all([store.voidOnce({ tokenHash: second }), store.voidOnce({ tokenHash: second })]);
            assert.deepEqual(refunds.map(result => result.voided).sort(), [false, true]);
            assert.equal((await db.collection('accounts').doc(uid).get()).data().gold, 600);
        } finally {
            await deleteApp(app);
        }
    });

test('concurrent device saves retain both versions for conflict resolution',
    { skip: !process.env.FIRESTORE_EMULATOR_HOST }, async () => {
        assert.match(process.env.FIRESTORE_EMULATOR_HOST, /^(localhost|127\.0\.0\.1):\d+$/);
        const app = initializeApp({ projectId: 'demo-sanguo' }, randomUUID());
        try {
            const db = getFirestore(app);
            const uid = `test-${randomUUID()}`;
            const store = createAccountStore(db);
            const progress = gold => JSON.stringify({ version: 1, gold });
            await store.initialize({ uid, legacy: { progress: progress(950) } });
            const makeRequest = device => ({
                uid, snapshot: { progress: progress(950), career: JSON.stringify({ device }), dailyRecruitAd: null },
                expectedRevision: 0, requestId: randomUUID()
            });
            const requests = [makeRequest('first'), makeRequest('second')];
            const results = await Promise.all(requests.map(request => store.saveProgress(request)));
            const winner = requests[results.findIndex(result => !result.conflict)];
            const loserIndex = results.findIndex(result => result.conflict);
            const conflict = results[loserIndex];
            assert.deepEqual(await store.saveProgress(requests[loserIndex]), conflict);
            const preview = await store.getConflict({ uid, conflictId: conflict.conflictId });
            assert.equal(preview.original.career, winner.snapshot.career);
            assert.equal(preview.incoming.career, requests[loserIndex].snapshot.career);
            assert.equal((await db.collection('accounts').doc(uid).collection('legacyBackups').get()).size, 3);
            await store.resolveConflict({ uid, conflictId: conflict.conflictId, choice: 'original' });
            const current = await store.getSaveForUpdate({ uid });
            assert.equal(current.revision, 2);
            assert.equal(current.snapshot.career, winner.snapshot.career);
        } finally {
            await deleteApp(app);
        }
    });

test('concurrent purchase recovery credits once and refuses unresolved save conflicts',
    { skip: !process.env.FIRESTORE_EMULATOR_HOST }, async () => {
        assert.match(process.env.FIRESTORE_EMULATOR_HOST, /^(localhost|127\.0\.0\.1):\d+$/);
        const app = initializeApp({ projectId: 'demo-sanguo' }, randomUUID());
        try {
            const db = getFirestore(app);
            const uid = `test-${randomUUID()}`;
            const accounts = createAccountStore(db);
            await accounts.initialize({ uid, legacy: null });
            let consumed = false;
            const play = {
                async getPurchase() {
                    return { purchaseState: 0, consumptionState: consumed ? 1 : 0, obfuscatedExternalAccountId: accountId(uid) };
                },
                async consumePurchase() { consumed = true; }
            };
            const handler = createPurchaseHandler({ play, store: createPurchaseStore(db) });
            const auth = { uid, token: { firebase: { sign_in_provider: 'google.com' } } };
            const request = { auth, data: { productId: 'gold_300', token: 'test-token' } };
            const results = await Promise.all([handler(request), handler(request)]);
            assert.deepEqual(results.map(result => result.credited).sort(), [false, true]);
            assert.equal((await db.collection('accounts').doc(uid).get()).data().gold, 900);
            assert.deepEqual(await handler(request), { balance: 900, debt: 0, credited: false });
            await accounts.initialize({ uid, legacy: { progress: '{"version":1,"gold":2000}' } });
            consumed = false;
            await assert.rejects(handler({ auth, data: { productId: 'gold_300', token: 'other-token' } }),
                { code: 'failed-precondition' });
            assert.equal((await db.collection('accounts').doc(uid).get()).data().gold, 900);
        } finally {
            await deleteApp(app);
        }
    });
