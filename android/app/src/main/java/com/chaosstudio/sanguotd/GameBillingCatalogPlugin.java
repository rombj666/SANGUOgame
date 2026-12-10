package com.chaosstudio.sanguotd;

import android.content.pm.ApplicationInfo;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import com.android.billingclient.api.BillingClient;
import com.android.billingclient.api.BillingClientStateListener;
import com.android.billingclient.api.BillingResult;
import com.android.billingclient.api.PendingPurchasesParams;
import com.android.billingclient.api.ProductDetails;
import com.android.billingclient.api.QueryProductDetailsParams;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

@CapacitorPlugin(name = "GameBillingCatalog")
public class GameBillingCatalogPlugin extends Plugin {
    private static final List<String> PRODUCT_IDS = Arrays.asList("gold_300", "gold_2000", "gold_5000");
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private BillingClient client;
    private PluginCall pending;
    private Runnable timeout;

    @PluginMethod
    public void queryProducts(PluginCall call) {
        getActivity().runOnUiThread(() -> startQuery(call));
    }

    private void startQuery(PluginCall call) {
        if ((getContext().getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) == 0) {
            call.reject("Product testing is not available in this build.");
            return;
        }
        if (pending != null) {
            call.reject("Product query is already in progress.");
            return;
        }
        pending = call;
        client = BillingClient.newBuilder(getContext())
            .setListener((result, purchases) ->
                Log.w("GameBillingCatalog", "Unexpected purchase update; no purchase flow is enabled."))
            .enablePendingPurchases(PendingPurchasesParams.newBuilder().enableOneTimeProducts().build())
            .enableAutoServiceReconnection()
            .build();
        timeout = () -> fail(call, "Google Play product query timed out.");
        mainHandler.postDelayed(timeout, 20000);
        client.startConnection(new BillingClientStateListener() {
            @Override
            public void onBillingSetupFinished(BillingResult result) {
                mainHandler.post(() -> {
                    if (pending != call) return;
                    if (result.getResponseCode() != BillingClient.BillingResponseCode.OK) {
                        fail(call, "Could not connect to Google Play: " + result.getResponseCode());
                        return;
                    }
                    query(call);
                });
            }

            @Override
            public void onBillingServiceDisconnected() {
                mainHandler.post(() -> fail(call, "Google Play billing connection was lost."));
            }
        });
    }

    private void query(PluginCall call) {
        List<QueryProductDetailsParams.Product> products = new ArrayList<>();
        for (String id : PRODUCT_IDS) {
            products.add(QueryProductDetailsParams.Product.newBuilder()
                .setProductId(id)
                .setProductType(BillingClient.ProductType.INAPP)
                .build());
        }
        client.queryProductDetailsAsync(QueryProductDetailsParams.newBuilder().setProductList(products).build(),
            (result, details) -> mainHandler.post(() -> {
                if (pending != call) return;
                if (result.getResponseCode() != BillingClient.BillingResponseCode.OK) {
                    fail(call, "Google Play product query failed: " + result.getResponseCode());
                    return;
                }
                JSArray items = new JSArray();
                for (String id : PRODUCT_IDS) {
                    ProductDetails match = null;
                    for (ProductDetails product : details.getProductDetailsList()) {
                        if (id.equals(product.getProductId())) match = product;
                    }
                    ProductDetails.OneTimePurchaseOfferDetails standard = null;
                    if (match != null && match.getOneTimePurchaseOfferDetailsList() != null) {
                        for (ProductDetails.OneTimePurchaseOfferDetails offer : match.getOneTimePurchaseOfferDetailsList()) {
                            if ("standard".equals(offer.getPurchaseOptionId()) && offer.getOfferId() == null) {
                                standard = offer;
                                break;
                            }
                        }
                    }
                    JSObject item = new JSObject();
                    item.put("productId", id);
                    item.put("available", standard != null);
                    if (standard != null) item.put("price", standard.getFormattedPrice());
                    items.put(item);
                }
                JSObject response = new JSObject();
                response.put("products", items);
                finish();
                call.resolve(response);
            }));
    }

    private void fail(PluginCall call, String message) {
        if (pending != call) return;
        finish();
        call.reject(message);
    }

    private void finish() {
        if (timeout != null) mainHandler.removeCallbacks(timeout);
        timeout = null;
        if (client != null) client.endConnection();
        client = null;
        pending = null;
    }

    @Override
    protected void handleOnDestroy() {
        if (pending != null) fail(pending, "Product query was interrupted.");
        super.handleOnDestroy();
    }
}
