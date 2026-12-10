'use strict';

const { PRODUCTS, PurchaseError } = require('./purchase');

function balanceOf(account) {
    if (!account || !Number.isSafeInteger(account.gold) || account.gold < 0 ||
        !Number.isSafeInteger(account.goldDebt) || account.goldDebt < 0 ||
        (account.gold > 0 && account.goldDebt > 0)) {
        throw new PurchaseError('failed-precondition', 'Account balance is unavailable.');
    }
    return account;
}

function validRecordedPurchase(recorded) {
    return recorded && typeof recorded.uid === 'string' && recorded.uid &&
        !recorded.uid.includes('/') && Object.hasOwn(PRODUCTS, recorded.productId) &&
        recorded.amount === PRODUCTS[recorded.productId];
}

function createPurchaseStore(db) {
    return {
        async creditOnce({ uid, productId, tokenHash, amount, canCreate }) {
            if (typeof uid !== 'string' || !uid || uid.includes('/') ||
                typeof tokenHash !== 'string' || !/^[a-f0-9]{64}$/.test(tokenHash) ||
                !Object.hasOwn(PRODUCTS, productId) || amount !== PRODUCTS[productId] ||
                typeof canCreate !== 'boolean') {
                throw new PurchaseError('invalid-argument', 'Invalid purchase information.');
            }
            const accountRef = db.collection('accounts').doc(uid);
            const purchaseRef = db.collection('purchases').doc(tokenHash);
            return db.runTransaction(async transaction => {
                const [account, purchase] = await Promise.all([
                    transaction.get(accountRef),
                    transaction.get(purchaseRef)
                ]);
                const current = balanceOf(account.exists ? account.data() : null);
                if (current.conflictId !== null || current.conflictingLegacyHash !== null) {
                    throw new PurchaseError('failed-precondition', 'Resolve the save conflict before redeeming a purchase.');
                }
                if (purchase.exists) {
                    const recorded = purchase.data();
                    if (recorded.status === 'voided') {
                        throw new PurchaseError('failed-precondition', 'Purchase has been refunded.');
                    }
                    if (recorded.status !== 'credited' || !validRecordedPurchase(recorded)) {
                        throw new PurchaseError('failed-precondition', 'Purchase record is invalid.');
                    }
                    if (recorded.uid !== uid || recorded.productId !== productId) {
                        throw new PurchaseError('permission-denied', 'Purchase already belongs to another account.');
                    }
                    return { balance: current.gold, debt: current.goldDebt, credited: false };
                }
                if (!canCreate) {
                    throw new PurchaseError('failed-precondition', 'Purchase was already consumed.');
                }
                const repaid = Math.min(current.goldDebt, amount);
                const balance = current.gold + amount - repaid;
                const debt = current.goldDebt - repaid;
                if (!Number.isSafeInteger(balance)) {
                    throw new PurchaseError('failed-precondition', 'Account balance exceeds supported limits.');
                }
                transaction.create(purchaseRef, { uid, productId, amount, status: 'credited', createdAt: new Date() });
                transaction.update(accountRef, { gold: balance, goldDebt: debt });
                return { balance, debt, credited: true };
            });
        },

        async voidOnce({ tokenHash }) {
            if (typeof tokenHash !== 'string' || !/^[a-f0-9]{64}$/.test(tokenHash)) {
                throw new PurchaseError('invalid-argument', 'Invalid purchase reference.');
            }
            const purchaseRef = db.collection('purchases').doc(tokenHash);
            return db.runTransaction(async transaction => {
                const purchase = await transaction.get(purchaseRef);
                if (!purchase.exists) {
                    transaction.create(purchaseRef, { status: 'voided', voidedAt: new Date() });
                    return { voided: true, credited: false };
                }
                const recorded = purchase.data();
                if (recorded.status === 'voided') {
                    if (recorded.uid === undefined && recorded.productId === undefined && recorded.amount === undefined) {
                        return { voided: false, credited: false };
                    }
                    if (validRecordedPurchase(recorded)) return { voided: false, credited: true };
                }
                if (recorded.status !== 'credited' || !validRecordedPurchase(recorded)) {
                    throw new PurchaseError('failed-precondition', 'Purchase record is invalid.');
                }
                const accountRef = db.collection('accounts').doc(recorded.uid);
                const account = await transaction.get(accountRef);
                const current = balanceOf(account.exists ? account.data() : null);
                const removed = Math.min(current.gold, recorded.amount);
                const balance = current.gold - removed;
                const debt = current.goldDebt + recorded.amount - removed;
                if (!Number.isSafeInteger(debt)) {
                    throw new PurchaseError('failed-precondition', 'Account debt exceeds supported limits.');
                }
                transaction.update(accountRef, { gold: balance, goldDebt: debt });
                transaction.update(purchaseRef, { status: 'voided', voidedAt: new Date() });
                return { voided: true, credited: true, balance, debt };
            });
        }
    };
}

module.exports = { createPurchaseStore };
