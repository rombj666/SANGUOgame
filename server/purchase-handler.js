'use strict';

const { googleUid, validateData } = require('./account-handler');
const { redeemPurchase } = require('./purchase');

function createPurchaseHandler({ play, store }) {
    return async function handlePurchase(request) {
        const uid = googleUid(request);
        validateData(request.data, ['productId', 'token']);
        return redeemPurchase({ uid, productId: request.data.productId, token: request.data.token, play, store });
    };
}

module.exports = { createPurchaseHandler };
