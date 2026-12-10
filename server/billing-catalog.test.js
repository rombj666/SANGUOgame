'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createBillingCatalog } = require('../www/billing-catalog');

function fixture() {
    const states = [];
    const errors = [];
    const plugin = {
        async queryProducts() {
            return { products: [
                { productId: 'gold_5000', available: false },
                { productId: 'gold_300', available: true, price: 'RM4.90' },
                { productId: 'gold_2000', available: true, price: 'RM19.90' }
            ] };
        }
    };
    const cap = { DEBUG: true, getPlatform: () => 'android', Plugins: { GameBillingCatalog: plugin } };
    const create = () => createBillingCatalog(cap, (state, data) => states.push({ state, data }), error => errors.push(error));
    return { cap, create, errors, plugin, states };
}

test('catalog is restricted to Android debug builds with the native plugin', () => {
    const f = fixture();
    f.cap.DEBUG = false;
    assert.equal(f.create(), null);
    f.cap.DEBUG = true;
    f.cap.getPlatform = () => 'web';
    assert.equal(f.create(), null);
    f.cap.getPlatform = () => 'android';
    delete f.cap.Plugins.GameBillingCatalog;
    assert.equal(f.create(), null);
});

test('catalog displays returned localized prices and unavailable products in order', async () => {
    const f = fixture();
    await f.create().query();
    assert.equal(f.states[0].state, 'loading');
    assert.deepEqual(f.states[1], { state: 'ready', data: [
        { productId: 'gold_300', available: true, price: 'RM4.90' },
        { productId: 'gold_2000', available: true, price: 'RM19.90' },
        { productId: 'gold_5000', available: false }
    ] });
    assert.deepEqual(f.errors, []);
});

test('failed or malformed responses surface an error rather than showing prices', async () => {
    const f = fixture();
    f.plugin.queryProducts = async () => { throw new Error('network unavailable'); };
    const catalog = f.create();
    await catalog.query();
    f.plugin.queryProducts = async () => ({ products: [
        { productId: 'gold_300', available: true, price: '' },
        { productId: 'gold_300', available: true, price: 'RM4.90' },
        { productId: 'gold_5000', available: false }
    ] });
    await catalog.query();
    assert.deepEqual(f.states.map(entry => entry.state), ['loading', 'error', 'loading', 'error']);
    assert.equal(f.errors.length, 2);
});

test('catalog prevents duplicate queries while a request is pending', async () => {
    const f = fixture();
    let finish;
    f.plugin.queryProducts = () => new Promise(resolve => { finish = resolve; });
    const catalog = f.create();
    const request = catalog.query();
    await catalog.query();
    assert.equal(f.states.length, 1);
    finish({ products: [
        { productId: 'gold_300', available: false },
        { productId: 'gold_2000', available: false },
        { productId: 'gold_5000', available: false }
    ] });
    await request;
    assert.equal(f.states[1].state, 'ready');
});
