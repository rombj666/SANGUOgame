'use strict';

const { initializeApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const { HttpsError, onCall } = require('firebase-functions/v2/https');
const { createAccountHandler, createConflictHandlers } = require('./account-handler');
const { createAccountStore } = require('./account-store');
const { PurchaseError } = require('./purchase');

initializeApp();
const store = createAccountStore(getFirestore());
const initialize = createAccountHandler(store);
const conflict = createConflictHandlers(store);

function emulatorCallable(handler) {
    return onCall({
        region: 'asia-southeast1',
        enforceAppCheck: true,
        maxInstances: 3
    }, async request => {
        if (process.env.FUNCTIONS_EMULATOR !== 'true') {
            throw new HttpsError('failed-precondition', 'Account migration is available only in the emulator.');
        }
        try {
            return await handler(request);
        } catch (error) {
            if (error instanceof PurchaseError) throw new HttpsError(error.code, error.message);
            throw error;
        }
    });
}

exports.initializeAccountTest = emulatorCallable(initialize);
exports.getActiveSaveTest = emulatorCallable(conflict.getActive);
exports.getSaveForUpdateTest = emulatorCallable(conflict.getForUpdate);
exports.saveProgressTest = emulatorCallable(conflict.save);
exports.getSaveConflictTest = emulatorCallable(conflict.get);
exports.resolveSaveConflictTest = emulatorCallable(conflict.resolve);
