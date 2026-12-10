'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { createPurchaseStore } = require('./purchase-store');
const { reconcileVoidedPurchases } = require('./voided-purchases');

const hash = token => createHash('sha256').update(token).digest('hex');

function fixture(gold = 600) {
    const records = new Map([['accounts/player', { gold, goldDebt: 0, conflictId: null, conflictingLegacyHash: null }]]);
    const db = {
        collection(name) { return { doc(id) { return `${name}/${id}`; } }; },
        async runTransaction(work) {
            const writes = [];
            const result = await work({
                async get(ref) { return { exists: records.has(ref), data: () => records.get(ref) }; },
                create(ref, value) { writes.push(() => records.set(ref, value)); },
                update(ref, value) { writes.push(() => records.set(ref, { ...records.get(ref), ...value })); }
            });
            writes.forEach(write => write());
            return result;
        }
    };
    const store = createPurchaseStore(db);
    const credit = (token, productId = 'gold_300', amount = 300) =>
        store.creditOnce({ uid: 'player', tokenHash: hash(token), productId, amount, canCreate: true });
    return { records, store, credit };
}

test('refund reverses a credited purchase only once and keeps the remaining balance', async () => {
    const f = fixture();
    await f.credit('first');
    assert.deepEqual(await f.store.voidOnce({ tokenHash: hash('first') }),
        { voided: true, credited: true, balance: 600, debt: 0 });
    assert.deepEqual(await f.store.voidOnce({ tokenHash: hash('first') }), { voided: false, credited: true });
    await assert.rejects(f.credit('first'), { code: 'failed-precondition' });
    assert.equal(f.records.get('accounts/player').gold, 600);
});

test('spent refunded gold becomes debt, and later purchases repay it first', async () => {
    const f = fixture();
    await f.credit('first', 'gold_2000', 2000);
    f.records.set('accounts/player', { ...f.records.get('accounts/player'), gold: 100 });
    assert.deepEqual(await f.store.voidOnce({ tokenHash: hash('first') }),
        { voided: true, credited: true, balance: 0, debt: 1900 });
    assert.deepEqual(await f.credit('second'), { balance: 0, debt: 1600, credited: true });
    assert.deepEqual(await f.credit('third', 'gold_2000', 2000), { balance: 400, debt: 0, credited: true });
});

test('a refund observed before credit prevents later delivery', async () => {
    const f = fixture();
    assert.deepEqual(await f.store.voidOnce({ tokenHash: hash('first') }), { voided: true, credited: false });
    assert.deepEqual(await f.store.voidOnce({ tokenHash: hash('first') }), { voided: false, credited: false });
    await assert.rejects(f.credit('first'), { code: 'failed-precondition' });
    assert.equal(f.records.get('accounts/player').gold, 600);
});

test('invalid balances and overflow fail without modifying a purchase', async () => {
    const f = fixture();
    await f.credit('first');
    f.records.set('accounts/player', { ...f.records.get('accounts/player'), gold: 0, goldDebt: Number.MAX_SAFE_INTEGER });
    await assert.rejects(f.store.voidOnce({ tokenHash: hash('first') }), { code: 'failed-precondition' });
    assert.equal(f.records.get(`purchases/${hash('first')}`).status, 'credited');
});

test('multiple refunds accumulate debt and malformed purchase records fail closed', async () => {
    const f = fixture(0);
    await f.credit('first');
    await f.credit('second');
    f.records.set('accounts/player', { ...f.records.get('accounts/player'), gold: 0 });
    await f.store.voidOnce({ tokenHash: hash('first') });
    await f.store.voidOnce({ tokenHash: hash('second') });
    assert.equal(f.records.get('accounts/player').goldDebt, 600);
    f.records.set(`purchases/${hash('corrupt')}`, { status: 'credited', uid: 'player', productId: 'gold_300', amount: 1 });
    await assert.rejects(f.store.voidOnce({ tokenHash: hash('corrupt') }), { code: 'failed-precondition' });
    await assert.rejects(f.credit('corrupt'), { code: 'failed-precondition' });
    assert.equal(f.records.get('accounts/player').goldDebt, 600);
});

test('refund reconciliation processes every page using hashed tokens and rejects repeated pagination', async () => {
    const f = fixture();
    await f.credit('first');
    const pages = [];
    const play = {
        async listVoidedPurchases(input) {
            pages.push(input.pageToken);
            return input.pageToken
                ? { voidedPurchases: [{ purchaseToken: 'second', voidedQuantity: 1 }] }
                : { voidedPurchases: [{ purchaseToken: 'first' }], tokenPagination: { nextPageToken: 'next' } };
        }
    };
    assert.deepEqual(await reconcileVoidedPurchases({ play, store: f.store, startTime: 1, endTime: 2 }),
        { processed: 2 });
    assert.deepEqual(pages, [undefined, 'next']);
    assert.equal(f.records.get('accounts/player').gold, 600);
    assert.equal(f.records.get(`purchases/${hash('second')}`).status, 'voided');
    play.listVoidedPurchases = async () => ({ tokenPagination: { nextPageToken: 'same' } });
    await assert.rejects(reconcileVoidedPurchases({ play, store: f.store, startTime: 1, endTime: 2 }),
        { code: 'unavailable' });
});

test('refund reconciliation rejects malformed or unsupported quantities', async () => {
    const f = fixture();
    for (const purchase of [{ purchaseToken: '' }, { purchaseToken: 'token', voidedQuantity: 2 }]) {
        await assert.rejects(reconcileVoidedPurchases({
            play: { async listVoidedPurchases() { return { voidedPurchases: [purchase] }; } },
            store: f.store, startTime: 1, endTime: 2
        }), { code: 'failed-precondition' });
    }
    assert.equal(f.records.size, 1);
});
