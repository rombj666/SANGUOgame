package com.chaosstudio.sanguotd;

import android.app.Activity;
import android.os.Bundle;
import androidx.credentials.Credential;
import androidx.credentials.CredentialManager;
import androidx.credentials.CredentialManagerCallback;
import androidx.credentials.CustomCredential;
import androidx.credentials.GetCredentialRequest;
import androidx.credentials.GetCredentialResponse;
import androidx.credentials.exceptions.GetCredentialException;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.android.libraries.identity.googleid.GetGoogleIdOption;
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential;
import com.google.android.libraries.identity.googleid.GoogleIdTokenParsingException;
import com.google.firebase.FirebaseApp;
import com.google.firebase.auth.FirebaseAuth;
import com.google.firebase.auth.FirebaseUser;
import com.google.firebase.auth.GoogleAuthProvider;

@CapacitorPlugin(name = "GameAuth")
public class GameAuthPlugin extends Plugin {
    private FirebaseAuth getAuth(PluginCall call) {
        if (FirebaseApp.getApps(getContext()).isEmpty()) {
            call.reject("Firebase configuration is missing.");
            return null;
        }
        return FirebaseAuth.getInstance();
    }

    private JSObject userResult(FirebaseUser user) {
        JSObject result = new JSObject();
        result.put("signedIn", user != null);
        if (user != null) result.put("uid", user.getUid());
        return result;
    }

    private GoogleIdTokenCredential parseGoogleCredential(Bundle data) throws GoogleIdTokenParsingException {
        return GoogleIdTokenCredential.createFrom(data);
    }

    @PluginMethod
    public void getCurrentUser(PluginCall call) {
        FirebaseAuth auth = getAuth(call);
        if (auth != null) call.resolve(userResult(auth.getCurrentUser()));
    }

    @PluginMethod
    public void signInWithGoogle(PluginCall call) {
        FirebaseAuth auth = getAuth(call);
        if (auth == null) return;
        if (auth.getCurrentUser() != null) {
            call.resolve(userResult(auth.getCurrentUser()));
            return;
        }
        int clientIdResource = getContext().getResources().getIdentifier(
            "default_web_client_id", "string", getContext().getPackageName()
        );
        if (clientIdResource == 0) {
            call.reject("Google sign-in configuration is missing.");
            return;
        }

        Activity activity = getActivity();
        activity.runOnUiThread(() -> {
            GetGoogleIdOption option = new GetGoogleIdOption.Builder()
                .setFilterByAuthorizedAccounts(false)
                .setServerClientId(getContext().getString(clientIdResource))
                .build();
            GetCredentialRequest request = new GetCredentialRequest.Builder()
                .addCredentialOption(option)
                .build();
            CredentialManager.create(activity).getCredentialAsync(
                activity, request, null, ContextCompat.getMainExecutor(activity),
                new CredentialManagerCallback<GetCredentialResponse, GetCredentialException>() {
                    @Override
                    public void onResult(GetCredentialResponse response) {
                        Credential credential = response.getCredential();
                        if (!(credential instanceof CustomCredential) ||
                            !GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL.equals(credential.getType())) {
                            call.reject("Google returned an unsupported credential.");
                            return;
                        }
                        try {
                            GoogleIdTokenCredential googleCredential =
                                parseGoogleCredential(credential.getData());
                            auth.signInWithCredential(GoogleAuthProvider.getCredential(googleCredential.getIdToken(), null))
                                .addOnCompleteListener(activity, task -> {
                                    if (!task.isSuccessful()) {
                                        call.reject("Google sign-in failed.", task.getException());
                                    } else if (auth.getCurrentUser() == null) {
                                        call.reject("Google sign-in did not return a user.");
                                    } else {
                                        call.resolve(userResult(auth.getCurrentUser()));
                                    }
                                });
                        } catch (GoogleIdTokenParsingException exception) {
                            call.reject("Google credential could not be read.", exception);
                        }
                    }

                    @Override
                    public void onError(GetCredentialException exception) {
                        call.reject("Google sign-in was cancelled or failed.", exception);
                    }
                }
            );
        });
    }
}
