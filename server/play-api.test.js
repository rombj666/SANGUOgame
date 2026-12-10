'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createPlayApi } = require('./play-api');
const { createPurchaseHandler } = require('./purchase-handler');
const { accountId } = require('./purchase');

test('Play adapter queries and consumes the correct product without redirecting or retrying', async () => {
    const calls = [];
    const play = createPlayApi({
        async request(options) {
            calls.push(options);
            return { data: { purchaseState: 0 } };
        }
    });
    assert.deepEqual(await play.getPurchase('gold_300', 'token/+=?'), { purchaseState: 0 });
    await play.consumePurchase('gold_300', 'token/+=?');
    const base = 'https://androidpublisher.googleapis.com/androidpublisher/v3/applications/' +
        'com.chaosstudio.sanguotd/purchases/products/gold_300/tokens/token%2F%2B%3D%3F';
    assert.deepEqual(calls, [
        { method: 'GET', url: base, timeout: 15000, retry: false, maxRedirects: 0 },
        { method: 'POST', url: base + ':consume', timeout: 15000, retry: false, maxRedirects: 0 }
    ]);
    await assert.rejects(play.getPurchase('invalid', 'token'), { code: 'invalid-argument' });
    await assert.rejects(play.getPurchase('gold_300', '..'), { code: 'invalid-argument' });
    assert.equal(calls.length, 2);
});

test('Play errors do not expose purchase tokens or credential details', async () => {
    let status = 404;
    const play = createPlayApi({
        async request() { throw Object.assign(new Error('secret token in URL'), { response: { status } }); }
    });
    await assert.rejects(play.getPurchase('gold_300', 'secret'), error =>
        error.code === 'failed-precondition' && !error.message.includes('secret'));
    status = 503;
    const original = console.error;
    const logged = [];
    console.error = (...args) => logged.push(args);
    try {
        await assert.rejects(play.consumePurchase('gold_300', 'secret'), error =>
            error.code === 'unavailable' && !error.message.includes('secret'));
    } finally {
        console.error = original;
    }
    assert.doesNotMatch(JSON.stringify(logged), /secret/);
    assert.deepEqual(logged, [['Google Play purchase request failed.', { status: 503 }]]);
});

test('voided purchase query requests one-time refunds and safely encodes pagination', async () => {
    const calls = [];
    const play = createPlayApi({ async request(options) { calls.push(options); return { data: {} }; } });
    await play.listVoidedPurchases({ startTime: 100, endTime: 200, pageToken: 'page/+' });
    const url = new URL(calls[0].url);
    assert.equal(url.pathname, '/androidpublisher/v3/applications/com.chaosstudio.sanguotd/purchases/voidedpurchases');
    assert.equal(url.searchParams.get('startTime'), '100');
    assert.equal(url.searchParams.get('endTime'), '200');
    assert.equal(url.searchParams.get('includeQuantityBasedPartialRefund'), 'true');
    assert.equal(url.searchParams.get('type'), '0');
    assert.equal(url.searchParams.get('token'), 'page/+');
    await assert.rejects(play.listVoidedPurchases({ startTime: 200, endTime: 100 }), { code: 'invalid-argument' });
    assert.equal(calls.length, 1);
});

test('purchase handler requires Google authentication and uses the authenticated UID', async () => {
    const calls = [];
    const play = {
        async getPurchase(product, token) {
            calls.push(['get', product, token]);
            return { purchaseState: 0, consumptionState: 0, obfuscatedExternalAccountId: accountId('player') };
        },
        async consumePurchase(product, token) { calls.push(['consume', product, token]); }
    };
    const store = {
        async creditOnce(input) { calls.push(['credit', input.uid, input.amount]); return { balance: 900, credited: true }; }
    };
    const handler = createPurchaseHandler({ play, store });
    const auth = { uid: 'player', token: { firebase: { sign_in_provider: 'google.com' } } };
    await assert.rejects(handler({ data: { productId: 'gold_300', token: 'token' } }), { code: 'unauthenticated' });
    await assert.rejects(handler({ auth, data: { productId: 'gold_300', token: 'token', uid: 'other' } }),
        { code: 'invalid-argument' });
    assert.deepEqual(await handler({ auth, data: { productId: 'gold_300', token: 'token' } }),
        { balance: 900, credited: true });
    assert.deepEqual(calls, [
        ['get', 'gold_300', 'token'],
        ['credit', 'player', 300],
        ['consume', 'gold_300', 'token']
    ]);
});
