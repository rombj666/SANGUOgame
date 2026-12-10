'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createAccountAuth } = require('../www/account-auth');

function fixture() {
    const states = [];
    const errors = [];
    const plugin = {
        async getCurrentUser() { return { signedIn: false }; },
        async signInWithGoogle() { return { signedIn: true, uid: 'player' }; }
    };
    const capacitor = { DEBUG: true, getPlatform: () => 'android', Plugins: { GameAuth: plugin } };
    const create = () => createAccountAuth(capacitor, state => states.push(state), error => errors.push(error));
    return { capacitor, create, errors, plugin, states };
}

test('sign-in is unavailable outside an Android debug build or without the native bridge', () => {
    const f = fixture();
    f.capacitor.DEBUG = false;
    assert.equal(f.create(), null);
    f.capacitor.DEBUG = true;
    f.capacitor.getPlatform = () => 'web';
    assert.equal(f.create(), null);
    f.capacitor.getPlatform = () => 'android';
    delete f.capacitor.Plugins.GameAuth;
    assert.equal(f.create(), null);
});

test('refresh and sign-in show the actual bridge state', async () => {
    const f = fixture();
    const auth = f.create();
    await auth.refresh();
    await auth.signIn();
    assert.deepEqual(f.states, ['loading', 'signedOut', 'loading', 'signedIn']);
    assert.deepEqual(f.errors, []);
});

test('bridge failures and malformed responses are reported without claiming sign-in succeeded', async () => {
    const f = fixture();
    f.plugin.getCurrentUser = async () => { throw new Error('unavailable'); };
    f.plugin.signInWithGoogle = async () => ({ signedIn: true });
    const auth = f.create();
    await auth.refresh();
    await auth.signIn();
    assert.deepEqual(f.states, ['loading', 'error', 'loading', 'error']);
    assert.equal(f.errors.length, 2);
});

test('a second request cannot start while a sign-in operation is pending', async () => {
    const f = fixture();
    let finish;
    f.plugin.signInWithGoogle = () => new Promise(resolve => { finish = resolve; });
    const auth = f.create();
    const first = auth.signIn();
    await auth.refresh();
    assert.deepEqual(f.states, ['loading']);
    finish({ signedIn: true, uid: 'player' });
    await first;
    assert.deepEqual(f.states, ['loading', 'signedIn']);
});
