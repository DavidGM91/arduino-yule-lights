package com.yulelights.app;

import android.Manifest;
import android.annotation.SuppressLint;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothManager;
import android.bluetooth.BluetoothSocket;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Bundle;
import android.provider.Settings;
import android.view.ViewGroup;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

import androidx.activity.OnBackPressedCallback;
import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.webkit.WebViewAssetLoader;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public class MainActivity extends AppCompatActivity {
    private static final int REQ_BT_CONNECT = 1001;
    private static final UUID SPP_UUID = UUID.fromString("00001101-0000-1000-8000-00805F9B34FB");

    private WebView webView;
    private BluetoothAdapter btAdapter;

    private final ExecutorService connectExecutor = Executors.newSingleThreadExecutor();
    private final ExecutorService writeExecutor = Executors.newSingleThreadExecutor();

    private volatile BluetoothSocket activeSocket;
    private volatile OutputStream activeOutput;

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(@Nullable Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        BluetoothManager btManager = getSystemService(BluetoothManager.class);
        btAdapter = btManager != null ? btManager.getAdapter() : BluetoothAdapter.getDefaultAdapter();

        FrameLayout rootContainer = new FrameLayout(this);
        webView = new WebView(this);
        rootContainer.addView(webView, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
        ));
        setContentView(rootContainer);

        // Keep WebView content clear of status and gesture navigation bars (Android 15+ edge-to-edge)
        ViewCompat.setOnApplyWindowInsetsListener(rootContainer, (view, insets) -> {
            Insets bars = insets.getInsets(WindowInsetsCompat.Type.systemBars());
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom);
            return insets;
        });

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);

        WebViewAssetLoader assetLoader = new WebViewAssetLoader.Builder()
                .addPathHandler("/assets/", new WebViewAssetLoader.AssetsPathHandler(this))
                .build();

        webView.setWebViewClient(new WebViewClient() {
            @Nullable
            @Override
            public WebResourceResponse shouldInterceptRequest(
                    WebView view,
                    WebResourceRequest request
            ) {
                WebResourceResponse res = assetLoader.shouldInterceptRequest(request.getUrl());
                if (res != null && request.getUrl() != null && request.getUrl().getPath() != null) {
                    String path = request.getUrl().getPath().toLowerCase(Locale.ROOT);
                    if (path.endsWith(".js")) {
                        res.setMimeType("text/javascript");
                    } else if (path.endsWith(".css")) {
                        res.setMimeType("text/css");
                    } else if (path.endsWith(".html")) {
                        res.setMimeType("text/html");
                    } else if (path.endsWith(".webmanifest")) {
                        res.setMimeType("application/manifest+json");
                    }
                }
                return res;
            }
        });

        webView.addJavascriptInterface(new BluetoothBridge(), "AndroidBT");
        webView.loadUrl("https://appassets.androidplatform.net/assets/index.html");

        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                if (webView.canGoBack()) {
                    webView.goBack();
                } else {
                    setEnabled(false);
                    getOnBackPressedDispatcher().onBackPressed();
                }
            }
        });
    }

    @Override
    protected void onDestroy() {
        closeSocketQuietly(activeSocket);
        activeSocket = null;
        activeOutput = null;
        connectExecutor.shutdownNow();
        writeExecutor.shutdownNow();
        super.onDestroy();
    }

    @Override
    public void onRequestPermissionsResult(
            int requestCode,
            @NonNull String[] permissions,
            @NonNull int[] grantResults
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQ_BT_CONNECT) {
            boolean granted = grantResults.length > 0
                    && grantResults[0] == PackageManager.PERMISSION_GRANTED;
            evalJs("window.__onAndroidBtPermission && window.__onAndroidBtPermission(" + granted + ")");
        }
    }

    private boolean hasBtConnectPermission() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) {
            return true;
        }
        return ContextCompat.checkSelfPermission(this, Manifest.permission.BLUETOOTH_CONNECT)
                == PackageManager.PERMISSION_GRANTED;
    }

    private void evalJs(String script) {
        runOnUiThread(() -> {
            if (webView != null) {
                webView.evaluateJavascript(script, null);
            }
        });
    }

    private void notifyStatus(boolean connected, String name, String address, String errorMsg) {
        String js = String.format(
                "window.__onAndroidBtStatus && window.__onAndroidBtStatus(%s, %s, %s, %s)",
                connected ? "true" : "false",
                JSONObject.quote(name != null ? name : ""),
                JSONObject.quote(address != null ? address : ""),
                JSONObject.quote(errorMsg != null ? errorMsg : "")
        );
        evalJs(js);
    }

    private void closeSocketQuietly(@Nullable BluetoothSocket socket) {
        if (socket != null) {
            try {
                socket.close();
            } catch (IOException ignored) {
            }
        }
    }

    public class BluetoothBridge {
        @JavascriptInterface
        public boolean isAvailable() {
            return btAdapter != null;
        }

        @JavascriptInterface
        public boolean hasPermission() {
            return hasBtConnectPermission();
        }

        @JavascriptInterface
        public void requestPermission() {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && !hasBtConnectPermission()) {
                runOnUiThread(() -> ActivityCompat.requestPermissions(
                        MainActivity.this,
                        new String[]{Manifest.permission.BLUETOOTH_CONNECT},
                        REQ_BT_CONNECT
                ));
            } else {
                evalJs("window.__onAndroidBtPermission && window.__onAndroidBtPermission(true)");
            }
        }

        @JavascriptInterface
        public void openBluetoothSettings() {
            runOnUiThread(() -> startActivity(new Intent(Settings.ACTION_BLUETOOTH_SETTINGS)));
        }

        @SuppressLint("MissingPermission")
        @JavascriptInterface
        public String getPairedDevicesJson() {
            JSONObject root = new JSONObject();
            try {
                if (btAdapter == null) {
                    root.put("enabled", false);
                    root.put("devices", new JSONArray());
                    return root.toString();
                }
                if (!hasBtConnectPermission()) {
                    root.put("enabled", false);
                    root.put("needsPermission", true);
                    root.put("devices", new JSONArray());
                    return root.toString();
                }
                root.put("enabled", btAdapter.isEnabled());
                List<BluetoothDevice> list = new ArrayList<>();
                if (btAdapter.isEnabled()) {
                    Set<BluetoothDevice> bonded = btAdapter.getBondedDevices();
                    if (bonded != null) {
                        list.addAll(bonded);
                    }
                }
                // Put HC-05 / HC-06 / linvor first in the dropdown
                Collections.sort(list, (a, b) -> {
                    String na = a.getName() != null ? a.getName() : "";
                    String nb = b.getName() != null ? b.getName() : "";
                    boolean ha = na.toUpperCase().contains("HC-0") || na.toLowerCase().contains("linvor");
                    boolean hb = nb.toUpperCase().contains("HC-0") || nb.toLowerCase().contains("linvor");
                    if (ha != hb) return ha ? -1 : 1;
                    return na.compareToIgnoreCase(nb);
                });

                JSONArray arr = new JSONArray();
                for (BluetoothDevice d : list) {
                    JSONObject item = new JSONObject();
                    item.put("name", d.getName() != null ? d.getName() : "Unnamed");
                    item.put("address", d.getAddress());
                    arr.put(item);
                }
                root.put("devices", arr);
            } catch (Exception ignored) {
            }
            return root.toString();
        }

        @SuppressLint("MissingPermission")
        @JavascriptInterface
        public void connect(String address) {
            if (!hasBtConnectPermission()) {
                requestPermission();
                return;
            }
            if (btAdapter == null || !btAdapter.isEnabled()) {
                notifyStatus(false, "", address, "Phone Bluetooth is turned off.");
                return;
            }
            connectExecutor.execute(() -> {
                BluetoothSocket old = activeSocket;
                activeSocket = null;
                activeOutput = null;
                closeSocketQuietly(old);

                BluetoothSocket socket = null;
                String devName = address;
                try {
                    BluetoothDevice device = btAdapter.getRemoteDevice(address);
                    if (device.getName() != null) {
                        devName = device.getName();
                    }
                    socket = device.createRfcommSocketToServiceRecord(SPP_UUID);
                    try {
                        socket.connect();
                    } catch (IOException primaryErr) {
                        closeSocketQuietly(socket);
                        // Fallback channel 1 reflection for quirky HC-05 clones
                        socket = (BluetoothSocket) device.getClass()
                                .getMethod("createRfcommSocket", int.class)
                                .invoke(device, 1);
                        socket.connect();
                    }

                    activeSocket = socket;
                    activeOutput = socket.getOutputStream();
                    notifyStatus(true, devName, address, "");

                    final BluetoothSocket readerSocket = socket;
                    final String finalName = devName;
                    Thread readerThread = new Thread(() -> {
                        try (BufferedReader reader = new BufferedReader(
                                new InputStreamReader(readerSocket.getInputStream(), StandardCharsets.UTF_8)
                        )) {
                            String line;
                            while ((line = reader.readLine()) != null) {
                                String trimmed = line.trim();
                                if (!trimmed.isEmpty()) {
                                    evalJs("window.__onAndroidBtLine && window.__onAndroidBtLine("
                                            + JSONObject.quote(trimmed) + ")");
                                }
                            }
                        } catch (IOException ignored) {
                        } finally {
                            if (activeSocket == readerSocket) {
                                activeSocket = null;
                                activeOutput = null;
                                closeSocketQuietly(readerSocket);
                                notifyStatus(false, finalName, address, "Bluetooth connection closed.");
                            }
                        }
                    }, "BT-Reader");
                    readerThread.setDaemon(true);
                    readerThread.start();
                } catch (Exception err) {
                    closeSocketQuietly(socket);
                    notifyStatus(false, devName, address, "Could not connect to " + devName + ": " + err.getMessage());
                }
            });
        }

        @JavascriptInterface
        public boolean send(String text) {
            final OutputStream out = activeOutput;
            if (out == null || text == null) {
                return false;
            }
            final byte[] bytes = text.getBytes(StandardCharsets.UTF_8);
            writeExecutor.execute(() -> {
                try {
                    out.write(bytes);
                    out.flush();
                } catch (IOException err) {
                    BluetoothSocket s = activeSocket;
                    activeSocket = null;
                    activeOutput = null;
                    closeSocketQuietly(s);
                    notifyStatus(false, "", "", "Send failed: Bluetooth disconnected.");
                }
            });
            return true;
        }

        @JavascriptInterface
        public void disconnect() {
            connectExecutor.execute(() -> {
                BluetoothSocket s = activeSocket;
                activeSocket = null;
                activeOutput = null;
                closeSocketQuietly(s);
                notifyStatus(false, "", "", "");
            });
        }
    }
}
