'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

test('unfinished account functions refuse to run outside the emulator', async () => {
    delete process.env.FUNCTIONS_EMULATOR;
    process.env.GCLOUD_PROJECT = 'demo-sanguo';
    const functions = require('./index');
    for (const name of ['initializeAccountTest', 'getActiveSaveTest', 'getSaveForUpdateTest',
        'saveProgressTest', 'getSaveConflictTest', 'resolveSaveConflictTest']) {
        await assert.rejects(functions[name].run({}), { code: 'failed-precondition' });
    }
});
