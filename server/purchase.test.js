'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { PurchaseError, accountId, redeemPurchase } = require('./purchase');
const { createPurchaseStore } = require('./purchase-store');

function fixture() {
    const accounts = new Map([['player', 600]]);
    const ledger = new Map();
    const purchase = {
        purchaseState: 0,
        consumptionState: 0,
        obfuscatedExternalAccountId: accountId('player')
    };
    const play = {
        async getPurchase() { return { ...purchase }; },
        async consumePurchase() { purchase.consumptionState = 1; }
    };
    const store = {
        async creditOnce({ uid, productId, tokenHash, amount, canCreate }) {
            const existing = ledger.get(tokenHash);
            if (existing) {
                if (existing.uid !== uid || existing.productId !== productId) {
                    throw new PurchaseError('permission-denied', 'Purchase already belongs to another account.');
                }
                return { balance: accounts.get(uid), credited: false };
            }
            if (!canCreate) throw new PurchaseError('failed-precondition', 'Purchase was already consumed.');
            if (!accounts.has(uid)) throw new PurchaseError('failed-precondition', 'Account is not initialized.');
            accounts.set(uid, accounts.get(uid) + amount);
            ledger.set(tokenHash, { uid, productId });
            return { balance: accounts.get(uid), credited: true };
        }
    };
    return { purchase, play, store, accounts };
}

test('completed purchase is credited once and can be retried after consumption', async () => {
    const f = fixture();
    const request = { uid: 'player', productId: 'gold_300', token: 'token', ...f };
    assert.deepEqual(await redeemPurchase(request), { balance: 900, credited: true });
    assert.deepEqual(await redeemPurchase(request), { balance: 900, credited: false });
    assert.equal(f.accounts.get('player'), 900);
});

test('pending, wrong-account, unknown and previously consumed purchases are not credited', async () => {
    const f = fixture();
    const request = { uid: 'player', productId: 'gold_300', token: 'token', ...f };
    f.purchase.purchaseState = 2;
    await assert.rejects(redeemPurchase(request), { code: 'failed-precondition' });
    f.purchase.purchaseState = 0;
    f.purchase.obfuscatedExternalAccountId = accountId('other');
    await assert.rejects(redeemPurchase(request), { code: 'permission-denied' });
    f.purchase.obfuscatedExternalAccountId = accountId('player');
    await assert.rejects(redeemPurchase({ ...request, productId: 'unknown' }), { code: 'invalid-argument' });
    f.purchase.consumptionState = 1;
    await assert.rejects(redeemPurchase(request), { code: 'failed-precondition' });
    assert.equal(f.accounts.get('player'), 600);
});

test('a failed consume can be retried without another credit', async () => {
    const f = fixture();
    const request = { uid: 'player', productId: 'gold_2000', token: 'token', ...f };
    const consume = f.play.consumePurchase;
    f.play.consumePurchase = async () => { throw new Error('Play unavailable'); };
    await assert.rejects(redeemPurchase(request), /Play unavailable/);
    assert.equal(f.accounts.get('player'), 2600);
    f.play.consumePurchase = consume;
    assert.deepEqual(await redeemPurchase(request), { balance: 2600, credited: false });
});

test('a refunded purchase or mismatched returned token cannot be credited', async () => {
    const f = fixture();
    const request = { uid: 'player', productId: 'gold_300', token: 'token', ...f };
    f.purchase.refundableQuantity = 0;
    await assert.rejects(redeemPurchase(request), { code: 'failed-precondition' });
    f.purchase.refundableQuantity = 1;
    f.purchase.purchaseToken = 'different-token';
    await assert.rejects(redeemPurchase(request), { code: 'failed-precondition' });
    assert.equal(f.accounts.get('player'), 600);
});

test('Firestore transaction records the token and balance together, and rejects replay by another account', async () => {
    const records = new Map([
        ['accounts/player', { gold: 600, goldDebt: 0, conflictId: null, conflictingLegacyHash: null }],
        ['accounts/other', { gold: 50, goldDebt: 0, conflictId: null, conflictingLegacyHash: null }]
    ]);
    const db = {
        collection(name) { return { doc(id) { return `${name}/${id}`; } }; },
        async runTransaction(work) {
            const writes = [];
            const result = await work({
                async get(ref) {
                    return { exists: records.has(ref), data: () => records.get(ref) };
                },
                create(ref, value) { writes.push(() => records.set(ref, value)); },
                update(ref, value) { writes.push(() => records.set(ref, { ...records.get(ref), ...value })); }
            });
            writes.forEach(write => write());
            return result;
        }
    };
    const store = createPurchaseStore(db);
    const credit = { uid: 'player', productId: 'gold_300', tokenHash: 'a'.repeat(64), amount: 300, canCreate: true };
    assert.deepEqual(await store.creditOnce(credit), { balance: 900, debt: 0, credited: true });
    assert.deepEqual(await store.creditOnce({ ...credit, canCreate: false }), { balance: 900, debt: 0, credited: false });
    await assert.rejects(store.creditOnce({ ...credit, uid: 'other' }), { code: 'permission-denied' });
    assert.equal(records.get('accounts/other').gold, 50);
    records.set('accounts/player', { ...records.get('accounts/player'), conflictId: 'unresolved' });
    await assert.rejects(store.creditOnce({ ...credit, tokenHash: 'b'.repeat(64) }), { code: 'failed-precondition' });
    assert.equal(records.get('accounts/player').gold, 900);
});
