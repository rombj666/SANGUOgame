'use strict';

const { createHash } = require('node:crypto');

const PRODUCTS = Object.freeze({
    gold_300: 300,
    gold_2000: 2000,
    gold_5000: 5000
});

class PurchaseError extends Error {
    constructor(code, message) {
        super(message);
        this.code = code;
    }
}

function accountId(uid) {
    return createHash('sha256').update(uid, 'utf8').digest('hex');
}

async function redeemPurchase({ uid, productId, token, play, store }) {
    if (typeof uid !== 'string' || !uid || typeof productId !== 'string' ||
        !Object.hasOwn(PRODUCTS, productId) || typeof token !== 'string' ||
        !token || token.length > 4096) {
        throw new PurchaseError('invalid-argument', 'Invalid purchase information.');
    }

    const purchase = await play.getPurchase(productId, token);
    if (!purchase || purchase.purchaseState !== 0) {
        throw new PurchaseError('failed-precondition', 'Purchase is not completed.');
    }
    if (purchase.obfuscatedExternalAccountId !== accountId(uid)) {
        throw new PurchaseError('permission-denied', 'Purchase does not belong to this account.');
    }
    if (purchase.productId != null && purchase.productId !== productId) {
        throw new PurchaseError('failed-precondition', 'Purchase product does not match.');
    }
    if (purchase.purchaseToken != null && purchase.purchaseToken !== token) {
        throw new PurchaseError('failed-precondition', 'Purchase token does not match.');
    }
    const quantity = purchase.quantity == null ? 1 : purchase.quantity;
    if (quantity !== 1 || ![0, 1].includes(purchase.consumptionState) ||
        (purchase.refundableQuantity != null && purchase.refundableQuantity !== quantity)) {
        throw new PurchaseError('failed-precondition', 'Unsupported purchase state.');
    }

    const result = await store.creditOnce({
        uid,
        productId,
        tokenHash: createHash('sha256').update(token, 'utf8').digest('hex'),
        amount: PRODUCTS[productId],
        canCreate: purchase.consumptionState === 0
    });

    if (purchase.consumptionState === 0) {
        await play.consumePurchase(productId, token);
    }
    return result;
}

module.exports = { PRODUCTS, PurchaseError, accountId, redeemPurchase };
