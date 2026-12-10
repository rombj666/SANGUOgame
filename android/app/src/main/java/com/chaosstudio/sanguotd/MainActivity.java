package com.chaosstudio.sanguotd;

import android.os.Bundle;
import android.view.View;
import androidx.activity.EdgeToEdge;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(GameAuthPlugin.class);
        registerPlugin(GameBillingCatalogPlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        View content = findViewById(android.R.id.content);
        int left = content.getPaddingLeft();
        int top = content.getPaddingTop();
        int right = content.getPaddingRight();
        int bottom = content.getPaddingBottom();
        int safeAreas = WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout();
        ViewCompat.setOnApplyWindowInsetsListener(content, (view, insets) -> {
            Insets safe = insets.getInsets(safeAreas);
            view.setPadding(left + safe.left, top + safe.top, right + safe.right, bottom + safe.bottom);
            return new WindowInsetsCompat.Builder(insets).setInsets(safeAreas, Insets.NONE).build();
        });
        ViewCompat.requestApplyInsets(content);
    }
}
