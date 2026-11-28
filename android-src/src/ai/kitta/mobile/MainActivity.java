package ai.kitta.mobile;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ClipData;
import android.content.ContentResolver;
import android.content.Intent;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.net.Uri;
import android.os.Bundle;
import android.provider.DocumentsContract;
import android.util.Base64;
import android.view.ViewGroup;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.json.JSONArray;
import org.json.JSONObject;

public class MainActivity extends Activity {
    private static final String APP_HOST = "kitta.local";
    private static final String START_URL = "https://" + APP_HOST + "/";
    private static final int FILE_CHOOSER_REQ = 1001;
    private static final int FOLDER_PICKER_REQ = 1002;
    private static final String PREFS_NAME = "kitta_mobile_prefs";
    private static final String KEY_WORKSPACE_TREE_URI = "workspace_tree_uri";
    private static final long MAX_FILE_BYTES = 8L * 1024L * 1024L;
    private static final int MAX_FILES_SCAN = 200;

    private WebView webView;
    private ValueCallback<Uri[]> filePathCallback;
    private String pendingFolderPurpose = "workspace";
    private final Map<String, Uri> relativePathToUri = new HashMap<>();

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        webView = new WebView(this);
        webView.setLayoutParams(new ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT));
        webView.setBackgroundColor(0xFF0B0D11);
        setContentView(webView);

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setAllowFileAccess(true);
        settings.setAllowContentAccess(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setCacheMode(WebSettings.LOAD_DEFAULT);
        settings.setUseWideViewPort(true);
        settings.setLoadWithOverviewMode(true);

        CookieManager.getInstance().setAcceptCookie(true);
        CookieManager.getInstance().setAcceptThirdPartyCookies(webView, true);

        // Native bridge for true Android folder-only picking (ACTION_OPEN_DOCUMENT_TREE)
        webView.addJavascriptInterface(new KittaAndroidBridge(), "KittaAndroid");

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (uri == null || !APP_HOST.equalsIgnoreCase(uri.getHost())) {
                    return null;
                }
                return serveLocalAsset(uri.getPath());
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (uri != null && APP_HOST.equalsIgnoreCase(uri.getHost())) {
                    return false;
                }
                if (uri != null && ("https".equalsIgnoreCase(uri.getScheme())
                        || "http".equalsIgnoreCase(uri.getScheme()))) {
                    try {
                        Intent intent = new Intent(Intent.ACTION_VIEW, uri);
                        startActivity(intent);
                        return true;
                    } catch (Exception ignored) {
                        return false;
                    }
                }
                return false;
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(
                    WebView webView,
                    ValueCallback<Uri[]> callback,
                    FileChooserParams params) {
                if (filePathCallback != null) {
                    filePathCallback.onReceiveValue(null);
                }
                filePathCallback = callback;

                Intent intent = new Intent(Intent.ACTION_GET_CONTENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.setType("*/*");
                intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                try {
                    startActivityForResult(
                            Intent.createChooser(intent, "Select files for Kitta"),
                            FILE_CHOOSER_REQ);
                    return true;
                } catch (Exception e) {
                    filePathCallback = null;
                    return false;
                }
            }
        });

        if (savedInstanceState != null) {
            webView.restoreState(savedInstanceState);
        } else {
            webView.loadUrl(START_URL);
        }
    }

    private class KittaAndroidBridge {
        @JavascriptInterface
        public boolean isNativeApp() {
            return true;
        }

        @JavascriptInterface
        public void pickFolder(final String purpose) {
            runOnUiThread(() -> {
                pendingFolderPurpose = (purpose != null && !purpose.isEmpty()) ? purpose : "workspace";
                Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
                intent.addFlags(
                        Intent.FLAG_GRANT_READ_URI_PERMISSION
                                | Intent.FLAG_GRANT_WRITE_URI_PERMISSION
                                | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION
                                | Intent.FLAG_GRANT_PREFIX_URI_PERMISSION);
                try {
                    startActivityForResult(intent, FOLDER_PICKER_REQ);
                } catch (Exception e) {
                    emitFolderError("Unable to open Android folder picker: " + e.getMessage());
                }
            });
        }

        @JavascriptInterface
        public void restoreSavedFolder() {
            SharedPreferences prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
            String saved = prefs.getString(KEY_WORKSPACE_TREE_URI, null);
            if (saved == null || saved.isEmpty()) return;
            Uri treeUri = Uri.parse(saved);
            new Thread(() -> scanAndDeliverFolder(treeUri, "workspace", false)).start();
        }

        @JavascriptInterface
        public boolean saveFile(String relativePath, String content) {
            Uri docUri = relativePathToUri.get(relativePath);
            if (docUri == null) return false;
            try (OutputStream out = getContentResolver().openOutputStream(docUri, "wt")) {
                if (out == null) return false;
                out.write(content.getBytes(StandardCharsets.UTF_8));
                out.flush();
                return true;
            } catch (Exception e) {
                return false;
            }
        }
    }

    private void emitFolderError(String message) {
        try {
            JSONObject obj = new JSONObject();
            obj.put("purpose", pendingFolderPurpose);
            obj.put("error", message);
            deliverJsonToJs("__kittaOnFolderPicked", obj.toString());
        } catch (Exception ignored) {
        }
    }

    private void deliverJsonToJs(final String fnName, final String jsonPayload) {
        final String js = "window." + fnName + " && window." + fnName + "(" + JSONObject.quote(jsonPayload) + ");";
        runOnUiThread(() -> {
            if (webView != null) {
                webView.evaluateJavascript(js, null);
            }
        });
    }

    private void scanAndDeliverFolder(Uri treeUri, String purpose, boolean persist) {
        try {
            ContentResolver cr = getContentResolver();
            if (persist) {
                try {
                    cr.takePersistableUriPermission(
                            treeUri,
                            Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
                } catch (Exception ignored) {
                    try {
                        cr.takePersistableUriPermission(treeUri, Intent.FLAG_GRANT_READ_URI_PERMISSION);
                    } catch (Exception ignored2) {
                    }
                }
                if ("workspace".equals(purpose)) {
                    getSharedPreferences(PREFS_NAME, MODE_PRIVATE)
                            .edit()
                            .putString(KEY_WORKSPACE_TREE_URI, treeUri.toString())
                            .apply();
                }
            }

            String rootDocId = DocumentsContract.getTreeDocumentId(treeUri);
            String folderName = extractFolderDisplayName(cr, treeUri, rootDocId);

            if ("workspace".equals(purpose)) {
                relativePathToUri.clear();
            }

            JSONArray filesArray = new JSONArray();
            List<String> skipped = new ArrayList<>();
            scanTreeRecursive(cr, treeUri, rootDocId, "", 0, filesArray, skipped, "workspace".equals(purpose));

            JSONObject result = new JSONObject();
            result.put("purpose", purpose);
            result.put("folderName", folderName);
            result.put("treeUri", treeUri.toString());
            result.put("files", filesArray);
            result.put("skipped", new JSONArray(skipped));
            deliverJsonToJs("__kittaOnFolderPicked", result.toString());
        } catch (Exception e) {
            emitFolderError("Could not read folder: " + e.getMessage());
        }
    }

    private String extractFolderDisplayName(ContentResolver cr, Uri treeUri, String rootDocId) {
        try {
            Uri docUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, rootDocId);
            try (Cursor c = cr.query(docUri, new String[]{DocumentsContract.Document.COLUMN_DISPLAY_NAME}, null, null, null)) {
                if (c != null && c.moveToFirst()) {
                    String name = c.getString(0);
                    if (name != null && !name.isEmpty()) return name;
                }
            }
        } catch (Exception ignored) {
        }
        String fallback = rootDocId;
        int idx = fallback.lastIndexOf('/');
        if (idx >= 0 && idx + 1 < fallback.length()) return fallback.substring(idx + 1);
        int colon = fallback.lastIndexOf(':');
        if (colon >= 0 && colon + 1 < fallback.length()) return fallback.substring(colon + 1);
        return "Selected Folder";
    }

    private void scanTreeRecursive(
            ContentResolver cr,
            Uri treeUri,
            String parentDocId,
            String prefix,
            int depth,
            JSONArray outFiles,
            List<String> skipped,
            boolean trackWriteUris) {
        if (depth > 4 || outFiles.length() >= MAX_FILES_SCAN) return;

        Uri childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, parentDocId);
        String[] projection = new String[]{
                DocumentsContract.Document.COLUMN_DOCUMENT_ID,
                DocumentsContract.Document.COLUMN_DISPLAY_NAME,
                DocumentsContract.Document.COLUMN_MIME_TYPE,
                DocumentsContract.Document.COLUMN_SIZE,
                DocumentsContract.Document.COLUMN_LAST_MODIFIED
        };

        try (Cursor c = cr.query(childrenUri, projection, null, null, null)) {
            if (c == null) return;
            while (c.moveToNext() && outFiles.length() < MAX_FILES_SCAN) {
                String docId = c.getString(0);
                String name = c.getString(1);
                String mime = c.getString(2);
                long size = c.isNull(3) ? 0L : c.getLong(3);
                long lastMod = c.isNull(4) ? System.currentTimeMillis() : c.getLong(4);

                if (name == null || name.isEmpty() || name.startsWith(".")) continue;
                String relPath = prefix.isEmpty() ? name : (prefix + "/" + name);

                if (DocumentsContract.Document.MIME_TYPE_DIR.equals(mime)) {
                    if ("node_modules".equals(name) || "dist".equals(name) || "build".equals(name)) continue;
                    scanTreeRecursive(cr, treeUri, docId, relPath, depth + 1, outFiles, skipped, trackWriteUris);
                    continue;
                }

                if (!isSupportedDocument(name)) {
                    continue;
                }
                if (size > MAX_FILE_BYTES) {
                    skipped.add(relPath + ": exceeds 8 MB limit");
                    continue;
                }

                Uri docUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, docId);
                try (InputStream in = cr.openInputStream(docUri)) {
                    if (in == null) continue;
                    byte[] bytes = readAllBytesCapped(in, (int) MAX_FILE_BYTES);
                    JSONObject item = new JSONObject();
                    item.put("path", relPath);
                    item.put("name", name);
                    item.put("size", bytes.length);
                    item.put("lastModified", lastMod);

                    if (isBinaryOfficeDoc(name)) {
                        item.put("encoding", "base64");
                        item.put("content", Base64.encodeToString(bytes, Base64.NO_WRAP));
                    } else {
                        item.put("encoding", "utf8");
                        item.put("content", new String(bytes, StandardCharsets.UTF_8));
                    }
                    outFiles.put(item);
                    if (trackWriteUris) {
                        relativePathToUri.put(relPath, docUri);
                    }
                } catch (Exception e) {
                    skipped.add(relPath + ": " + e.getMessage());
                }
            }
        } catch (Exception e) {
            skipped.add(prefix + ": " + e.getMessage());
        }
    }

    private static byte[] readAllBytesCapped(InputStream in, int maxBytes) throws IOException {
        ByteArrayOutputStream buf = new ByteArrayOutputStream();
        byte[] chunk = new byte[16384];
        int total = 0;
        int n;
        while ((n = in.read(chunk)) != -1) {
            total += n;
            if (total > maxBytes) throw new IOException("File exceeds size limit");
            buf.write(chunk, 0, n);
        }
        return buf.toByteArray();
    }

    private static boolean isBinaryOfficeDoc(String name) {
        String lower = name.toLowerCase();
        return lower.endsWith(".pdf") || lower.endsWith(".docx") || lower.endsWith(".xlsx");
    }

    private static boolean isSupportedDocument(String name) {
        String lower = name.toLowerCase();
        if (isBinaryOfficeDoc(lower)) return true;
        String[] exts = {
                ".txt", ".md", ".markdown", ".log", ".json", ".yaml", ".yml", ".xml",
                ".html", ".htm", ".css", ".scss", ".js", ".mjs", ".jsx", ".ts", ".tsx",
                ".py", ".java", ".kt", ".kts", ".swift", ".c", ".h", ".cpp", ".hpp",
                ".rs", ".go", ".rb", ".php", ".sh", ".bash", ".sql", ".csv", ".tsv",
                ".ini", ".toml", ".gradle", ".properties"
        };
        for (String ext : exts) {
            if (lower.endsWith(ext)) return true;
        }
        return false;
    }

    private WebResourceResponse serveLocalAsset(String rawPath) {
        String cleanPath = (rawPath == null || rawPath.isEmpty() || "/".equals(rawPath))
                ? "index.html"
                : rawPath.replaceFirst("^/+", "");

        if (cleanPath.contains("..")) {
            cleanPath = "index.html";
        }

        String assetPath = "www/" + cleanPath;
        InputStream stream = openAssetOrNull(assetPath);
        if (stream == null && !cleanPath.contains(".")) {
            assetPath = "www/index.html";
            cleanPath = "index.html";
            stream = openAssetOrNull(assetPath);
        }

        if (stream == null) {
            return null;
        }

        String mime = guessMimeType(cleanPath);
        Map<String, String> headers = new HashMap<>();
        headers.put("Access-Control-Allow-Origin", "*");
        headers.put("Cache-Control", cleanPath.endsWith(".html") ? "no-cache" : "public, max-age=31536000");

        return new WebResourceResponse(mime, "UTF-8", 200, "OK", headers, stream);
    }

    private InputStream openAssetOrNull(String path) {
        try {
            return getAssets().open(path);
        } catch (IOException e) {
            return null;
        }
    }

    private String guessMimeType(String path) {
        String p = path.toLowerCase();
        if (p.endsWith(".html") || p.endsWith(".htm")) return "text/html";
        if (p.endsWith(".js") || p.endsWith(".mjs")) return "application/javascript";
        if (p.endsWith(".css")) return "text/css";
        if (p.endsWith(".json") || p.endsWith(".webmanifest")) return "application/manifest+json";
        if (p.endsWith(".svg")) return "image/svg+xml";
        if (p.endsWith(".png")) return "image/png";
        if (p.endsWith(".jpg") || p.endsWith(".jpeg")) return "image/jpeg";
        if (p.endsWith(".webp")) return "image/webp";
        if (p.endsWith(".ico")) return "image/x-icon";
        if (p.endsWith(".woff2")) return "font/woff2";
        if (p.endsWith(".woff")) return "font/woff";
        if (p.endsWith(".wasm")) return "application/wasm";
        return "application/octet-stream";
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == FOLDER_PICKER_REQ) {
            if (resultCode == RESULT_OK && data != null && data.getData() != null) {
                final Uri treeUri = data.getData();
                final String purpose = pendingFolderPurpose;
                new Thread(() -> scanAndDeliverFolder(treeUri, purpose, true)).start();
            }
            return;
        }

        if (requestCode == FILE_CHOOSER_REQ && filePathCallback != null) {
            Uri[] results = null;
            if (resultCode == RESULT_OK && data != null) {
                ClipData clipData = data.getClipData();
                if (clipData != null && clipData.getItemCount() > 0) {
                    results = new Uri[clipData.getItemCount()];
                    for (int i = 0; i < clipData.getItemCount(); i++) {
                        results[i] = clipData.getItemAt(i).getUri();
                    }
                } else if (data.getData() != null) {
                    results = new Uri[]{data.getData()};
                }
            }
            filePathCallback.onReceiveValue(results);
            filePathCallback = null;
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
        } else {
            super.onBackPressed();
        }
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        if (webView != null) {
            webView.saveState(outState);
        }
    }

    @Override
    protected void onDestroy() {
        if (webView != null) {
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }
}
