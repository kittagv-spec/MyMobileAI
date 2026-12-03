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
import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import org.json.JSONArray;
import org.json.JSONObject;

public class MainActivity extends Activity {
    private static final String APP_HOST = "kitta.local";
    private static final String START_URL = "https://" + APP_HOST + "/";
    private static final int FILE_CHOOSER_REQ = 1001;
    private static final int FOLDER_PICKER_REQ = 1002;
    private static final int NATIVE_MODEL_PICKER_REQ = 1003;
    private static final String PREFS_NAME = "kitta_mobile_prefs";
    private static final String KEY_WORKSPACE_TREE_URI = "workspace_tree_uri";
    private static final String KEY_KNOWLEDGE_TREE_URI = "knowledge_tree_uri";
    private static final long MAX_FILE_BYTES = 16L * 1024L * 1024L;
    private static final int MAX_FILES_SCAN = 200;
    private static final int MAX_SCAN_DEPTH = 0;
    // Total scanned-content budget for a single folder pass. Knowledge results
    // are delivered to the WebView in ~2 MB batches, so this guards native
    // memory rather than a single evaluateJavascript payload.
    private static final long MAX_DELIVERY_BYTES = 64L * 1024L * 1024L;
    private static final long KNOWLEDGE_BATCH_BYTES = 2L * 1024L * 1024L;
    private static final int KNOWLEDGE_BATCH_FILES = 5;
    // Standard mobile browser UA â€” Yahoo Finance and DuckDuckGo's HTML endpoint
    // reject the default HttpURLConnection agent.
    private static final String BROWSER_USER_AGENT =
            "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 "
                    + "(KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";


    // Idempotent initialization of Kitta's app-private storage.
    // No external storage permission or folder picker is required.
    private void initializeKittaStorage() {
        File base = new File(getFilesDir(), "Kitta");
        File workspace = new File(base, "Workspace");
        File knowledge = new File(base, "Knowledge");
        File config = new File(base, "Config");
        File models = new File(base, "Models");
        File cacheModels = new File(getCacheDir(), "Kitta/Models");

        File[] required = {
            base, workspace, knowledge, config, models, cacheModels
        };

        for (File directory : required) {
            if (!directory.exists()) {
                if (!directory.mkdirs() && !directory.exists()) {
                    throw new IllegalStateException(
                        "Cannot initialize storage: " + directory.getAbsolutePath()
                    );
                }
            }
        }

        SharedPreferences prefs = getSharedPreferences(
            PREFS_NAME, MODE_PRIVATE
        );
        if (!prefs.getBoolean("kitta_storage_initialized", false)) {
            prefs.edit()
                .putBoolean("kitta_storage_initialized", true)
                .apply();
        }
    }
    private native boolean nativeLoadModel(String modelPath, int contextLimit);
    private native void nativeUnloadModel();
    private native boolean nativeGenerate(String requestId, String prompt, int maxTokens);
    private native void nativeInterrupt();

    private static boolean NATIVE_LIBRARY_AVAILABLE = false;
    static {
        try { System.loadLibrary("kitta_native"); NATIVE_LIBRARY_AVAILABLE = true; } catch (UnsatisfiedLinkError ignored) { NATIVE_LIBRARY_AVAILABLE = false; }
    }

    public void onNativeToken(String requestId, String token) {
        emitNativeCallback("__kittaOnNativeToken", requestId, token);
    }
    public void onNativeDone(String requestId) {
        emitNativeCallback("__kittaOnNativeDone", requestId, "");
    }
    public void onNativeError(String requestId, String message) {
        emitNativeCallback("__kittaOnNativeError", requestId, message);
    }
    private void emitNativeCallback(String function, String requestId, String value) {
        if (webView == null) return;
        String id = JSONObject.quote(requestId == null ? "" : requestId);
        String text = JSONObject.quote(value == null ? "" : value);
        String js = function + "(" + id + ("__kittaOnNativeDone".equals(function) ? ")" : "," + text + ")");
        runOnUiThread(() -> { if (webView != null) webView.evaluateJavascript(js, null); });
    }
    private void emitNativeModelLoading(String modelName) {
        if (webView == null) return;
        String name = JSONObject.quote(modelName);
        runOnUiThread(() -> { if (webView != null) webView.evaluateJavascript("window.__kittaNativeModelLoading&&window.__kittaNativeModelLoading(" + name + ")", null); });
    }
    private void emitNativeModelLoaded(String modelName) {
        if (webView == null) return;
        String name = JSONObject.quote(modelName);
        runOnUiThread(() -> { if (webView != null) webView.evaluateJavascript("window.__kittaNativeModelLoaded&&window.__kittaNativeModelLoaded(" + name + ")", null); });
    }
    private void emitNativeModelError(String message) {
        if (webView == null) return;
        String text = JSONObject.quote(message == null ? "Native model load failed." : message);
        runOnUiThread(() -> { if (webView != null) webView.evaluateJavascript("window.__kittaNativeModelError&&window.__kittaNativeModelError(" + text + ")", null); });
    }
    private void startNativeModelPicker() {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("*/*");
        try { startActivityForResult(intent, NATIVE_MODEL_PICKER_REQ); }
        catch (Exception e) { emitNativeModelError("Unable to open model picker: " + e.getMessage()); }
    }
    private void loadSelectedNativeModel(Uri uri) {
        new Thread(() -> {
            try {
                String name = "model.gguf";
                Cursor c = getContentResolver().query(uri, null, null, null, null);
                if (c != null) { try { if (c.moveToFirst()) { int idx = c.getColumnIndex(android.provider.OpenableColumns.DISPLAY_NAME); if (idx >= 0) name = c.getString(idx); } } finally { c.close(); } }
                if (!name.toLowerCase(Locale.ROOT).endsWith(".gguf")) { emitNativeModelError("Select a .gguf model file."); return; }
                name = name.replaceAll("[^A-Za-z0-9._-]", "_");
                emitNativeModelLoading(name);
                long expectedSize = -1L;
                try (Cursor sc = getContentResolver().query(uri, new String[]{android.provider.OpenableColumns.SIZE}, null, null, null)) {
                    if (sc != null && sc.moveToFirst() && !sc.isNull(0)) expectedSize = sc.getLong(0);
                } catch (Exception ignored) {}
                File target = new File(new File(getFilesDir(), "Kitta/Models"), name);
                if (!target.exists() || target.length() == 0 || (expectedSize > 0 && target.length() != expectedSize)) {
                    try (InputStream in = getContentResolver().openInputStream(uri); OutputStream out = new java.io.FileOutputStream(target)) {
                        if (in == null) throw new IOException("Cannot open selected file.");
                        byte[] buffer = new byte[1024 * 1024]; int count; while ((count = in.read(buffer)) != -1) out.write(buffer, 0, count);
                    }
                }
                boolean loaded = nativeLoadModel(target.getAbsolutePath(), 4096);
                if (!loaded) { emitNativeModelError("llama.cpp could not load the selected GGUF model."); return; }
                emitNativeModelLoaded(name);
            } catch (Exception e) { emitNativeModelError("Native model load failed: " + e.getMessage()); }
        }).start();
    }
    private String buildNativePrompt(JSONObject request) throws Exception {
        JSONArray messages = request.optJSONArray("messages");
        StringBuilder prompt = new StringBuilder();
        if (messages != null) for (int i = 0; i < messages.length(); i++) {
            JSONObject msg = messages.optJSONObject(i); if (msg == null) continue;
            String role = msg.optString("role", "user");
            Object content = msg.opt("content");
            prompt.append(role).append(": ").append(content == null ? "" : content.toString()).append("\n");
        }
        prompt.append("assistant: ");
        return prompt.toString();
    }

    private WebView webView;
    private ValueCallback<Uri[]> filePathCallback;
    private String pendingFolderPurpose = "workspace";
    private final Map<String, Uri> relativePathToUri = new ConcurrentHashMap<>();

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        initializeKittaStorage();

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

        // Saved folder URIs are restored via the JS bridge call
        // KittaAndroid.restoreSavedFolder() once the web bundle is ready â€”
        // scanning here would race the page load and drop the payload.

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
                    emitFolderError(pendingFolderPurpose, "Unable to open Android folder picker: " + e.getMessage());
                }
            });
        }

        @JavascriptInterface
        public boolean isNativeInferenceAvailable() { return NATIVE_LIBRARY_AVAILABLE; }
        @JavascriptInterface
        public void selectNativeModel() { runOnUiThread(() -> startNativeModelPicker()); }
        @JavascriptInterface
        public void loadNativeModelFromWorkspace(String relativePath, int contextLimit) {
            Uri uri = relativePathToUri.get(relativePath);
            if (uri == null) { emitNativeModelError("Workspace model file not found: " + relativePath); return; }
            loadSelectedNativeModel(uri);
        }
        @JavascriptInterface
        public void unloadNativeModel() { nativeInterrupt(); new Thread(() -> nativeUnloadModel()).start(); }
        @JavascriptInterface
        public void interruptNativeGeneration() { nativeInterrupt(); }
        @JavascriptInterface
        public boolean generateNative(String requestJson) {
            try {
                JSONObject request = new JSONObject(requestJson);
                String requestId = request.optString("requestId", "");
                String prompt = buildNativePrompt(request);
                int maxTokens = Math.min(2048, Math.max(1, request.optInt("maxTokens", 512)));
                new Thread(() -> {
                    boolean started = nativeGenerate(requestId, prompt, maxTokens);
                    if (!started) onNativeError(requestId, "Native generation could not start.");
                }).start();
                return true;
            } catch (Exception e) { return false; }
        }

        @JavascriptInterface
        public void restoreSavedFolder() {
            SharedPreferences prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE);

            // Restore the writable workspace folder and the read-only Knowledge source.
            String workspace = prefs.getString(KEY_WORKSPACE_TREE_URI, null);
            if (workspace != null && !workspace.isEmpty()) {
                Uri treeUri = Uri.parse(workspace);
                new Thread(() -> scanAndDeliverFolder(treeUri, "workspace", false)).start();
            }

            String knowledge = prefs.getString(KEY_KNOWLEDGE_TREE_URI, null);
            if (knowledge != null && !knowledge.isEmpty()) {
                Uri treeUri = Uri.parse(knowledge);
                new Thread(() -> scanAndDeliverFolder(treeUri, "knowledge", false)).start();
            }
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

        /**
         * Synchronous native web search for the standalone APK, where no
         * /api/web-search server exists and browser fetch() is CORS-blocked.
         * Runs on the WebView JavaBridge thread; HTTPS-only endpoints with
         * connect/read timeouts bound the call. Returns a JSON string:
         *   {provider, answer, results:[{title,url,snippet}]}
         * or {error: string} â€” the JS layer validates and propagates failures.
         */
        @JavascriptInterface
        public String webSearchJson(String query, int maxResults) {
            JSONObject out = new JSONObject();
            JSONArray results = new JSONArray();
            StringBuilder answer = new StringBuilder();
            try {
                if (query == null) {
                    out.put("error", "Missing search query.");
                    return out.toString();
                }
                String q = query.trim();
                if (q.isEmpty() || q.length() > 500) {
                    out.put("error", "Search query must be between 1 and 500 characters.");
                    return out.toString();
                }
                int limit = maxResults <= 0 ? 5 : Math.min(maxResults, 8);

                // 1. Live NSE/BSE quote FIRST â€” return exclusively when found so
                //    stock queries never get diluted with unrelated web results.
                try {
                    JSONObject stock = lookupStockQuote(q);
                    if (stock != null) {
                        results.put(stock);
                        out.put("provider", "native-yahoo-finance");
                        out.put("answer",
                                stock.optString("title") + ": " + stock.optString("snippet"));
                        out.put("results", results);
                        return out.toString();
                    }
                } catch (Exception ignored) {
                    // Stock lookup is best-effort; continue to general web.
                }

                String encQuery = URLEncoder.encode(q, "UTF-8");

                // 2. Primary general web search: DuckDuckGo HTML endpoint returns
                //    real web pages (not the Wikipedia-centric Instant Answer API).
                try {
                    String html = httpGetText(
                            "https://html.duckduckgo.com/html/?q=" + encQuery);
                    parseDuckDuckGoHtmlResults(html, results, limit);
                    if (results.length() > 0) {
                        out.put("provider", "native-duckduckgo-web");
                        out.put("results", results);
                        out.put("answer", "");
                        return out.toString();
                    }
                } catch (Exception ignored) {
                    // Fall through to Instant Answer / Wikipedia only if the
                    // HTML endpoint fails.
                }

                // 3. Secondary fallback: DuckDuckGo Instant Answer API.
                try {
                    JSONObject ddg = new JSONObject(httpGetJson(
                            "https://api.duckduckgo.com/?q=" + encQuery
                                    + "&format=json&no_html=1&skip_disambig=1"));
                    String ddgAnswer = ddg.optString("Answer").trim();
                    String abstractText = ddg.optString("AbstractText").trim();
                    if (!ddgAnswer.isEmpty()) {
                        answer.append(ddgAnswer);
                    } else if (!abstractText.isEmpty()) {
                        answer.append(abstractText);
                        String absUrl = ddg.optString("AbstractURL").trim();
                        if (absUrl.startsWith("https://")) {
                            results.put(new JSONObject()
                                    .put("title", ddg.optString("Heading").trim().isEmpty()
                                            ? "Reference Summary" : ddg.optString("Heading").trim())
                                    .put("url", absUrl)
                                    .put("snippet", abstractText));
                        }
                    }
                    JSONArray topics = ddg.optJSONArray("RelatedTopics");
                    if (topics != null) {
                        List<JSONObject> flat = new ArrayList<>();
                        for (int i = 0; i < topics.length(); i++) {
                            JSONObject t = topics.optJSONObject(i);
                            if (t == null) continue;
                            JSONArray sub = t.optJSONArray("Topics");
                            if (sub != null) {
                                for (int j = 0; j < sub.length(); j++) {
                                    JSONObject s2 = sub.optJSONObject(j);
                                    if (s2 != null) flat.add(s2);
                                }
                            } else {
                                flat.add(t);
                            }
                        }
                        int added = 0;
                        for (JSONObject t : flat) {
                            if (added >= 2 || results.length() >= limit) break;
                            String text = t.optString("Text").trim();
                            String firstUrl = t.optString("FirstURL").trim();
                            if (!text.isEmpty() && firstUrl.startsWith("https://")) {
                                results.put(new JSONObject()
                                        .put("title", text.split(" - ")[0])
                                        .put("url", firstUrl)
                                        .put("snippet", text));
                                added++;
                            }
                        }
                    }
                    if (results.length() > 0) {
                        out.put("provider", "native-duckduckgo-ia");
                        out.put("answer", answer.toString());
                        out.put("results", results);
                        return out.toString();
                    }
                } catch (Exception ignored) {
                    // Per-source failure is non-fatal; try the next source.
                }

                // 4. Last-resort fallback: Wikipedia (background reference only â€”
                //    never the preferred source for live/financial queries).
                boolean hasKannada = q.matches(".*[\\u0C80-\\u0CFF].*");
                boolean hasDevanagari = q.matches(".*[\\u0900-\\u097F].*");
                String wikiLang = hasKannada ? "kn" : hasDevanagari ? "hi" : "en";
                try {
                    JSONObject wiki = new JSONObject(httpGetJson(
                            "https://" + wikiLang + ".wikipedia.org/w/api.php?action=query"
                                    + "&list=search&srsearch=" + encQuery
                                    + "&srlimit=" + limit + "&format=json&origin=*"));
                    JSONObject queryObj = wiki.optJSONObject("query");
                    JSONArray search = queryObj != null ? queryObj.optJSONArray("search") : null;
                    if (search != null) {
                        for (int i = 0; i < search.length() && results.length() < limit; i++) {
                            JSONObject hit = search.optJSONObject(i);
                            if (hit == null) continue;
                            String title = hit.optString("title").trim();
                            if (title.isEmpty()) continue;
                            String snippet = stripHtmlTags(hit.optString("snippet"));
                            String url = "https://" + wikiLang + ".wikipedia.org/wiki/"
                                    + Uri.encode(title.replace(' ', '_'));
                            results.put(new JSONObject()
                                    .put("title", title + " â€” Wikipedia ("
                                            + wikiLang.toUpperCase(Locale.ROOT) + ")")
                                    .put("url", url)
                                    .put("snippet", snippet));
                        }
                        if (answer.length() == 0 && search.length() > 0) {
                            JSONObject first = search.optJSONObject(0);
                            if (first != null) {
                                answer.append(first.optString("title").trim()).append(": ")
                                        .append(stripHtmlTags(first.optString("snippet")));
                            }
                        }
                    }
                } catch (Exception ignored) {
                    // Per-source failure is non-fatal.
                }

                if (answer.length() == 0 && results.length() == 0) {
                    out.put("error", "Native web search returned no results.");
                    return out.toString();
                }
                out.put("provider", "native-public-web");
                out.put("answer", answer.toString());
                out.put("results", results);
            } catch (Exception e) {
                try {
                    out.put("error", "Native web search failed: " + e.getMessage());
                } catch (Exception ignored) {
                }
            }
            return out.toString();
        }
    }

    /**
     * Detects Indian equity/index queries and fetches a live quote from Yahoo
     * Finance's public chart API (query1 then query2 host). Returns a
     * normalized result JSONObject or null when the query is not a stock
     * query or every host fails.
     */
    private JSONObject lookupStockQuote(String query) {
        String lower = query.toLowerCase(Locale.ROOT);
        boolean isMarketQuery =
                lower.contains("share price") || lower.contains("stock price") || lower.contains("price of")
                        || lower.contains("nse") || lower.contains("bse")
                        || lower.contains("nifty") || lower.contains("sensex")
                        || lower.contains("quote") || lower.contains("market cap");
        if (!isMarketQuery) return null;

        String symbol = resolveIndianTicker(query);
        if (symbol == null) return null;

        String[] hosts = {"query1.finance.yahoo.com", "query2.finance.yahoo.com"};
        for (String host : hosts) {
            try {
                String url = "https://" + host + "/v8/finance/chart/"
                        + Uri.encode(symbol) + "?range=1d&interval=1d";
                JSONObject root = new JSONObject(httpGetText(url));
                JSONObject meta = root.getJSONObject("chart")
                        .getJSONArray("result")
                        .getJSONObject(0)
                        .getJSONObject("meta");

                double price = meta.optDouble("regularMarketPrice", Double.NaN);
                double prevClose = meta.optDouble("chartPreviousClose",
                        meta.optDouble("previousClose", Double.NaN));
                String currency = meta.optString("currency", "INR");
                String exchange = meta.optString("exchangeName", "NSE");
                long marketTime = meta.optLong("regularMarketTime", 0L);
                if (Double.isNaN(price)) continue;

                String changeStr = "";
                if (!Double.isNaN(prevClose) && prevClose > 0) {
                    double diff = price - prevClose;
                    double pct = (diff / prevClose) * 100.0;
                    changeStr = String.format(Locale.US,
                            " (Change: %+.2f / %+.2f%% vs prev close %.2f %s)",
                            diff, pct, prevClose, currency);
                }
                String timeStr = marketTime > 0
                        ? new java.text.SimpleDateFormat("yyyy-MM-dd HH:mm z", Locale.US)
                                .format(new java.util.Date(marketTime * 1000L))
                        : "latest session";

                JSONObject item = new JSONObject();
                item.put("title", symbol + " (" + exchange + ") Live Market Quote");
                item.put("url", "https://finance.yahoo.com/quote/" + symbol);
                item.put("snippet", String.format(Locale.US,
                        "%s (%s) current/last traded share price is %.2f %s%s as of %s.",
                        symbol, exchange, price, currency, changeStr, timeStr));
                return item;
            } catch (Exception ignored) {
                // Try the next Yahoo host.
            }
        }
        return null;
    }

    private String resolveIndianTicker(String query) {
        String lower = query.toLowerCase(Locale.ROOT);
        if (lower.contains("nifty")) return "%5ENSEI";
        if (lower.contains("sensex")) return "%5EBSESN";
        if (lower.contains("infosys") || lower.matches(".*\\binfy\\b.*")) return "INFY.NS";
        if (lower.contains("reliance")) return "RELIANCE.NS";
        if (lower.contains("hdfc")) return "HDFCBANK.NS";
        if (lower.contains("icici")) return "ICICIBANK.NS";
        if (lower.contains("wipro")) return "WIPRO.NS";
        if (lower.contains("sbi") || lower.contains("state bank")) return "SBIN.NS";
        if (lower.contains("tata motors")) return "TATAMOTORS.NS";
        if (lower.contains("bharti") || lower.contains("airtel")) return "BHARTIARTL.NS";
        if (lower.matches(".*\\btcs\\b.*") || lower.contains("tata consultancy")) return "TCS.NS";
        if (lower.matches(".*\\bbdl\\b.*") || lower.contains("bharat dynamics")) return "BDL.NS";
        if (lower.contains("titan")) return "TITAN.NS";
        if (lower.contains("maruti")) return "MARUTI.NS";
        if (lower.contains("bajaj finance")) return "BAJFINANCE.NS";
        if (lower.contains("axis bank")) return "AXISBANK.NS";
        if (lower.contains("kotak")) return "KOTAKBANK.NS";
        if (lower.contains("ultratech")) return "ULTRACEMCO.NS";
        if (lower.contains("dr reddy")) return "DRREDDY.NS";
        if (lower.contains("sun pharma")) return "SUNPHARMA.NS";
        if (lower.contains("tech mahindra") || lower.contains("techm")) return "TECHM.NS";
        if (lower.contains("asian paints")) return "ASIANPAINT.NS";
        if (lower.contains("nestle")) return "NESTLEIND.NS";
        if (lower.contains("britannia")) return "BRITANNIA.NS";
        if (lower.contains("tata steel")) return "TATASTEEL.NS";
        if (lower.contains("ntpc")) return "NTPC.NS";
        if (lower.contains("ongc")) return "ONGC.NS";
        if (lower.contains("itc")) return "ITC.NS";
        if (lower.contains("cipla")) return "CIPLA.NS";
        if (lower.contains("hcltech") || lower.contains("hcl tech")) return "HCLTECH.NS";

        // Match explicit uppercase ticker symbol like ITC, LT, HCLTECH, SUNPHARMA
        java.util.regex.Matcher m = java.util.regex.Pattern
                .compile("\\b([A-Z]{2,12})(?:\\.NS|\\.BO)?\\b").matcher(query);
        java.util.Set<String> stop = new java.util.HashSet<>(java.util.Arrays.asList(
                "NSE", "BSE", "INR", "USD", "WHAT", "TODAY", "SHARE", "PRICE", "STOCK",
                "OF", "FROM", "THE", "IS", "IN", "AND", "FOR", "CURRENT", "LATEST"));
        while (m.find()) {
            String cand = m.group(1);
            if (!stop.contains(cand)) {
                return cand + ".NS";
            }
        }
        return null;
    }

    /** Parses DuckDuckGo HTML result pages (html.duckduckgo.com/html/) into
     *  normalized {title,url,snippet} items, unwrapping uddg redirects. */
    private void parseDuckDuckGoHtmlResults(String html, JSONArray out, int limit)
            throws Exception {
        if (html == null || html.isEmpty()) return;
        java.util.regex.Pattern linkPattern = java.util.regex.Pattern.compile(
                "<a[^>]*class=\"[^\"]*result__a[^\"]*\"[^>]*href=\"([^\"]+)\"[^>]*>(.*?)</a>",
                java.util.regex.Pattern.CASE_INSENSITIVE | java.util.regex.Pattern.DOTALL);
        java.util.regex.Pattern snippetPattern = java.util.regex.Pattern.compile(
                "<(?:a|div)[^>]*class=\"[^\"]*result__snippet[^\"]*\"[^>]*>(.*?)</(?:a|div)>",
                java.util.regex.Pattern.CASE_INSENSITIVE | java.util.regex.Pattern.DOTALL);
        java.util.regex.Matcher lm = linkPattern.matcher(html);
        java.util.regex.Matcher sm = snippetPattern.matcher(html);
        while (lm.find() && out.length() < limit) {
            String rawHref = decodeHtmlEntities(lm.group(1));
            String title = stripHtmlTags(lm.group(2)).trim();
            String snippet = sm.find() ? stripHtmlTags(sm.group(1)).trim() : "";

            // Unwrap DuckDuckGo uddg redirect URL if present.
            String cleanUrl = rawHref;
            int uddgIdx = rawHref.indexOf("uddg=");
            if (uddgIdx >= 0) {
                String encoded = rawHref.substring(uddgIdx + 5);
                int ampIdx = encoded.indexOf('&');
                if (ampIdx >= 0) encoded = encoded.substring(0, ampIdx);
                cleanUrl = java.net.URLDecoder.decode(encoded, "UTF-8");
            } else if (cleanUrl.startsWith("//")) {
                cleanUrl = "https:" + cleanUrl;
            }

            if (!title.isEmpty()
                    && (cleanUrl.startsWith("http://") || cleanUrl.startsWith("https://"))) {
                JSONObject item = new JSONObject();
                item.put("title", title);
                item.put("url", cleanUrl);
                item.put("snippet", snippet.isEmpty() ? title : snippet);
                out.put(item);
            }
        }
    }

    private String decodeHtmlEntities(String s) {
        if (s == null) return "";
        return s.replace("&amp;", "&")
                .replace("&quot;", "\"")
                .replace("&#39;", "'")
                .replace("&apos;", "'")
                .replace("&lt;", "<")
                .replace("&gt;", ">")
                .replace("&nbsp;", " ");
    }
    /** HTTPS-only GET for HTML/text endpoints using a browser User-Agent. */
    private String httpGetText(String urlStr) throws Exception {
        if (urlStr == null || !urlStr.startsWith("https://")) {
            throw new IOException("Only HTTPS endpoints are permitted");
        }
        HttpURLConnection conn = (HttpURLConnection) new URL(urlStr).openConnection();
        conn.setRequestMethod("GET");
        conn.setConnectTimeout(10000);
        conn.setReadTimeout(10000);
        conn.setInstanceFollowRedirects(true);
        conn.setRequestProperty("User-Agent", BROWSER_USER_AGENT);
        conn.setRequestProperty("Accept",
                "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8");
        conn.setRequestProperty("Accept-Language", "en-IN,en;q=0.9");
        int code = conn.getResponseCode();
        InputStream is = (code >= 200 && code < 300)
                ? conn.getInputStream() : conn.getErrorStream();
        if (is == null) {
            conn.disconnect();
            return "";
        }
        try (BufferedReader br = new BufferedReader(
                new InputStreamReader(is, StandardCharsets.UTF_8))) {
            StringBuilder sb = new StringBuilder();
            String line;
            while ((line = br.readLine()) != null) {
                sb.append(line).append('\n');
                if (sb.length() > 2 * 1024 * 1024) break; // cap at ~2 MB
            }
            if (code < 200 || code >= 300) {
                throw new IOException("HTTP " + code + " for " + urlStr);
            }
            return sb.toString();
        } finally {
            conn.disconnect();
        }
    }

    /** HTTPS-only GET returning a capped JSON/text body. */
    private String httpGetJson(String url) throws IOException {
        if (url == null || !url.startsWith("https://")) {
            throw new IOException("Only HTTPS endpoints are permitted");
        }
        HttpURLConnection conn = (HttpURLConnection) new URL(url).openConnection();
        conn.setConnectTimeout(8000);
        conn.setReadTimeout(8000);
        conn.setRequestMethod("GET");
        conn.setRequestProperty("Accept", "application/json");
        conn.setRequestProperty("User-Agent", "Kitta-Mobile-AI/5.1");
        try {
            int code = conn.getResponseCode();
            if (code != HttpURLConnection.HTTP_OK) {
                throw new IOException("HTTP " + code);
            }
            try (InputStream in = conn.getInputStream()) {
                ByteArrayOutputStream buf = new ByteArrayOutputStream();
                byte[] chunk = new byte[8192];
                int total = 0;
                int n;
                while ((n = in.read(chunk)) != -1) {
                    total += n;
                    if (total > 512 * 1024) {
                        throw new IOException("Response too large");
                    }
                    buf.write(chunk, 0, n);
                }
                return new String(buf.toByteArray(), StandardCharsets.UTF_8);
            }
        } finally {
            conn.disconnect();
        }
    }

    private String stripHtmlTags(String input) {
        if (input == null) return "";
        return decodeHtmlEntities(input.replaceAll("<[^>]+>", " "))
                .replaceAll("\\s+", " ")
                .trim();
    }

    private void emitFolderError(String purpose, String message) {
        try {
            JSONObject obj = new JSONObject();
            obj.put("purpose", purpose);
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

    /** Aggregates scan completeness stats so the UI can distinguish a full
     *  index from a truncated one (file-count, depth, and payload limits). */
    private static class ScanStats {
        int discovered = 0;
        int skipped = 0;
        int unsupported = 0;
        int modelAssets = 0;
        final List<String> unsupportedSample = new ArrayList<>();
        boolean fileLimitReached = false;
        boolean depthLimitReached = false;
        boolean payloadLimitReached = false;
        long payloadBytes = 0;

        boolean isComplete() {
            return !fileLimitReached && !depthLimitReached && !payloadLimitReached;
        }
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
                String prefKey = "knowledge".equals(purpose)
                        ? KEY_KNOWLEDGE_TREE_URI
                        : KEY_WORKSPACE_TREE_URI;
                getSharedPreferences(PREFS_NAME, MODE_PRIVATE)
                        .edit()
                        .putString(prefKey, treeUri.toString())
                        .apply();
            }

            String rootDocId = DocumentsContract.getTreeDocumentId(treeUri);
            String folderName = extractFolderDisplayName(cr, treeUri, rootDocId);

            if ("workspace".equals(purpose)) {
                relativePathToUri.clear();
            }

            JSONArray filesArray = new JSONArray();
            JSONArray subfoldersArray = new JSONArray();
            List<String> skipped = new ArrayList<>();
            ScanStats stats = new ScanStats();
            Map<String, JSONObject> modelFolders = new HashMap<>();
            scanTreeRecursive(cr, treeUri, rootDocId, "", 0, filesArray, subfoldersArray, skipped, stats,
                    "workspace".equals(purpose), modelFolders);

            JSONObject result = new JSONObject();
            result.put("purpose", purpose);
            result.put("folderName", folderName);
            result.put("subfolders", subfoldersArray);
            result.put("treeUri", treeUri.toString());
            result.put("skipped", new JSONArray(skipped));
            result.put("scanComplete", stats.isComplete());
            result.put("fileLimitReached", stats.fileLimitReached);
            result.put("depthLimitReached", stats.depthLimitReached);
            result.put("payloadLimitReached", stats.payloadLimitReached);
            result.put("discoveredCount", stats.discovered);
            result.put("skippedCount", stats.skipped);
            result.put("unsupportedCount", stats.unsupported);
            result.put("unsupportedSample", new JSONArray(stats.unsupportedSample));
            result.put("modelAssetCount", stats.modelAssets);
            JSONArray mfArray = new JSONArray();
            for (JSONObject mf : modelFolders.values()) mfArray.put(mf);
            result.put("modelFolders", mfArray);

            if ("knowledge".equals(purpose)) {
                // Stream file payloads to the WebView in small batches so large
                // knowledge folders are never truncated by a single
                // evaluateJavascript size limit. The final metadata payload
                // below carries batched:true so the WebView joins the batches.
                emitKnowledgeBatches(filesArray);
                result.put("files", new JSONArray());
                result.put("batched", true);
            } else {
                // Workspace files are delivered as lazy metadata entries; the
                // WebView reads contents on demand via readWorkspaceFile().
                result.put("files", filesArray);
            }
            deliverJsonToJs("__kittaOnFolderPicked", result.toString());
        } catch (Exception e) {
            emitFolderError(purpose, "Could not read folder: " + e.getMessage());
        }
    }

    /** Splits a scanned file array into ~2 MB / 5-file batches and streams each
     *  to window.__kittaOnKnowledgeBatch so knowledge indexing never depends on
     *  a single large evaluateJavascript payload. */
    private void emitKnowledgeBatches(JSONArray filesArray) {
        JSONArray batch = new JSONArray();
        long batchBytes = 2; // '[' + ']'
        try {
            for (int i = 0; i < filesArray.length(); i++) {
                Object entry = filesArray.get(i);
                String entryJson = entry.toString();
                long entryBytes = entryJson.length() + 1;
                if (batch.length() > 0
                        && (batch.length() >= KNOWLEDGE_BATCH_FILES
                            || batchBytes + entryBytes > KNOWLEDGE_BATCH_BYTES)) {
                    deliverKnowledgeBatch(batch);
                    batch = new JSONArray();
                    batchBytes = 2;
                }
                batch.put(entry);
                batchBytes += entryBytes;
            }
            if (batch.length() > 0) {
                deliverKnowledgeBatch(batch);
            }
        } catch (Exception ignored) {
        }
    }

    private void deliverKnowledgeBatch(JSONArray batch) {
        final String js = "window.__kittaOnKnowledgeBatch && window.__kittaOnKnowledgeBatch("
                + batch.toString() + ");";
        runOnUiThread(() -> {
            if (webView != null) {
                webView.evaluateJavascript(js, null);
            }
        });
    }

    /** On-demand read for lazily-listed workspace files. Returns JSON:
     *  {path,size,content,encoding} or {error}. */
    @JavascriptInterface
    public String readWorkspaceFile(String relativePath) {
        try {
            if (relativePath == null || relativePath.isEmpty()
                    || relativePath.length() > 1024 || relativePath.contains("..")) {
                return "{\"error\":\"Invalid file path\"}";
            }
            Uri docUri = relativePathToUri.get(relativePath);
            if (docUri == null) {
                return "{\"error\":\"File is not part of the connected workspace\"}";
            }
            ContentResolver cr = getContentResolver();
            try (InputStream in = cr.openInputStream(docUri)) {
                if (in == null) return "{\"error\":\"Could not open file\"}";
                byte[] bytes = readAllBytesCapped(in, (int) MAX_FILE_BYTES);
                JSONObject out = new JSONObject();
                out.put("path", relativePath);
                out.put("size", bytes.length);
                if (isBinaryOfficeDoc(relativePath)) {
                    out.put("encoding", "base64");
                    out.put("content", Base64.encodeToString(bytes, Base64.NO_WRAP));
                } else {
                    out.put("encoding", "utf8");
                    out.put("content", new String(bytes, StandardCharsets.UTF_8));
                }
                return out.toString();
            }
        } catch (Exception e) {
            return "{\"error\":" + JSONObject.quote(String.valueOf(e.getMessage())) + "}";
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
            JSONArray outSubfolders,
            List<String> skipped,
            ScanStats stats,
            boolean trackWriteUris,
            Map<String, JSONObject> modelFolders) {
        if (depth > 0) {
            return;
        }
        if (outFiles.length() >= MAX_FILES_SCAN) {
            stats.fileLimitReached = true;
            return;
        }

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
            while (c.moveToNext()) {
                if (outFiles.length() >= MAX_FILES_SCAN) {
                    stats.fileLimitReached = true;
                    break;
                }
                String docId = c.getString(0);
                String name = c.getString(1);
                String mime = c.getString(2);
                long size = c.isNull(3) ? 0L : c.getLong(3);
                long lastMod = c.isNull(4) ? System.currentTimeMillis() : c.getLong(4);

                if (name == null || name.isEmpty() || name.startsWith(".")) continue;
                String relPath = prefix.isEmpty() ? name : (prefix + "/" + name);

                if (DocumentsContract.Document.MIME_TYPE_DIR.equals(mime)) {
                    if ("node_modules".equals(name) || "dist".equals(name) || "build".equals(name)) continue;
                    try {
                        JSONObject subObj = new JSONObject();
                        subObj.put("name", name);
                        subObj.put("path", name);
                        outSubfolders.put(subObj);
                    } catch (Exception ignored) {}
                    continue;
                }

                // Model weight shards under models/ belong to the model
                // workflow, not the document parser â€” never count them as
                // unsupported files or feed them to LiteParse.
                if (trackWriteUris && relPath.startsWith("models/")) {
                    String[] segs = relPath.split("/");
                    if (segs.length >= 3) {
                        String sub = segs[1];
                        JSONObject mf = modelFolders.get(sub);
                        if (mf == null) {
                            mf = new JSONObject();
                            mf.put("folderName", sub);
                            mf.put("weightCount", 0);
                            mf.put("hasMlcConfig", false);
                            mf.put("hasManifest", false);
                            mf.put("ggufFiles", new JSONArray());
                            mf.put("files", new JSONArray());
                            modelFolders.put(sub, mf);
                        }
                        String ln = name.toLowerCase(Locale.ROOT);
                        mf.getJSONArray("files").put(name);
                        if ("mlc-chat-config.json".equals(ln) || "ndarray-cache.json".equals(ln)) mf.put("hasMlcConfig", true);
                        if ("kitta-model.json".equals(ln) || "model.json".equals(ln)) mf.put("hasManifest", true);
                        if (ln.endsWith(".gguf")) {
                            mf.getJSONArray("ggufFiles").put(name);
                            relativePathToUri.put(relPath, DocumentsContract.buildDocumentUriUsingTree(treeUri, docId));
                        }
                        if (isModelAssetFile(name)) {
                            stats.modelAssets++;
                            mf.put("weightCount", mf.getInt("weightCount") + 1);
                            continue;
                        }
                    } else if (name.toLowerCase(Locale.ROOT).endsWith(".gguf")) {
                        stats.modelAssets++;
                        relativePathToUri.put(relPath, DocumentsContract.buildDocumentUriUsingTree(treeUri, docId));
                        JSONObject item = new JSONObject();
                        item.put("path", relPath);
                        item.put("name", name);
                        item.put("size", size);
                        item.put("lastModified", lastMod);
                        item.put("lazy", true);
                        outFiles.put(item);
                        continue;
                    }
                }

                if (!isSupportedDocument(name)) {
                    // Classify rather than silently skip â€” the UI reports these
                    // separately from read failures.
                    stats.unsupported++;
                    if (stats.unsupportedSample.size() < 10) {
                        stats.unsupportedSample.add(relPath);
                    }
                    continue;
                }
                stats.discovered++;
                if (size > MAX_FILE_BYTES) {
                    stats.skipped++;
                    skipped.add(relPath + ": exceeds 16 MB limit");
                    continue;
                }

                Uri docUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, docId);

                // Workspace (lazy) mode: emit lightweight metadata only and keep
                // the document URI for on-demand reads via readWorkspaceFile().
                // This lets every workspace file load with zero payload truncation.
                if (trackWriteUris) {
                    JSONObject item = new JSONObject();
                    item.put("path", relPath);
                    item.put("name", name);
                    item.put("size", size);
                    item.put("lastModified", lastMod);
                    item.put("lazy", true);
                    outFiles.put(item);
                    relativePathToUri.put(relPath, docUri);
                    continue;
                }

                try (InputStream in = cr.openInputStream(docUri)) {
                    if (in == null) {
                        stats.skipped++;
                        continue;
                    }
                    byte[] bytes = readAllBytesCapped(in, (int) MAX_FILE_BYTES);

                    // Stop accumulating once the delivery payload would exceed
                    // the safe evaluateJavascript budget.
                    boolean binary = isBinaryOfficeDoc(name);
                    long estimatedBytes = binary
                            ? (bytes.length * 4L) / 3L + 256
                            : bytes.length * 2L + 256;
                    if (stats.payloadBytes + estimatedBytes > MAX_DELIVERY_BYTES) {
                        stats.payloadLimitReached = true;
                        stats.skipped++;
                        skipped.add(relPath + ": delivery payload limit reached");
                        continue;
                    }
                    stats.payloadBytes += estimatedBytes;

                    JSONObject item = new JSONObject();
                    item.put("path", relPath);
                    item.put("name", name);
                    item.put("size", bytes.length);
                    item.put("lastModified", lastMod);

                    if (binary) {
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
                } catch (SecurityException se) {
                    stats.skipped++;
                    skipped.add(relPath + ": Android Scoped Storage blocked folder-tree read ? use Knowledge -> 'Add files' to import directly.");
                } catch (Exception e) {
                    stats.skipped++;
                    skipped.add(relPath + ": " + e.getMessage());
                }
            }
        } catch (Exception e) {
            stats.skipped++;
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
        return lower.endsWith(".pdf") || lower.endsWith(".docx")
                || lower.endsWith(".xlsx") || lower.endsWith(".pptx");
    }

    private static boolean isModelAssetFile(String name) {
        String lower = name.toLowerCase(Locale.ROOT);
        return lower.endsWith(".bin") || lower.endsWith(".wasm")
                || lower.endsWith(".onnx") || lower.endsWith(".task")
                || lower.endsWith(".gguf") || lower.endsWith(".tflite")
                || lower.endsWith(".mlpackage") || lower.endsWith(".mlmodel");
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

        // The standalone APK has no backend â€” answer /api/* with a JSON 404 so
        // fetch() callers get a parseable error instead of index.html (HTTP 200).
        if (cleanPath.startsWith("api/")) {
            byte[] body = "{\"error\":\"Offline native APK mode\"}"
                    .getBytes(StandardCharsets.UTF_8);
            return new WebResourceResponse(
                    "application/json",
                    "UTF-8",
                    404,
                    "Not Found",
                    Collections.singletonMap("Cache-Control", "no-store"),
                    new java.io.ByteArrayInputStream(body));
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
        // HTML and the service worker must never be cached long-term or
        // updates would never reach installed apps.
        boolean noCache = cleanPath.endsWith(".html")
                || cleanPath.endsWith(".htm")
                || cleanPath.equals("sw.js");
        headers.put("Cache-Control", noCache ? "no-cache" : "public, max-age=31536000");

        // Binary assets (images, fonts, wasm, â€¦) must not declare a charset.
        String encoding = isTextMimeType(mime) ? "UTF-8" : null;
        return new WebResourceResponse(mime, encoding, 200, "OK", headers, stream);
    }

    private static boolean isTextMimeType(String mime) {
        return mime != null && (mime.startsWith("text/")
                || mime.equals("application/javascript")
                || mime.equals("application/json")
                || mime.equals("application/manifest+json")
                || mime.equals("image/svg+xml"));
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
        if (p.endsWith(".webmanifest")) return "application/manifest+json";
        if (p.endsWith(".json")) return "application/json";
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
        if (requestCode == NATIVE_MODEL_PICKER_REQ) {
            if (resultCode == RESULT_OK && data != null && data.getData() != null) loadSelectedNativeModel(data.getData());
            return;
        }

        if (requestCode == FOLDER_PICKER_REQ) {
            if (resultCode == RESULT_OK && data != null && data.getData() != null) {
                final Uri treeUri = data.getData();
                final String purpose = pendingFolderPurpose;
                // Persist URI permissions + scan off the UI thread; results are
                // delivered to JS via __kittaOnFolderPicked with the correct purpose.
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
        if (webView != null && webView.canGoBack()) { webView.goBack(); return; }
        new android.app.AlertDialog.Builder(this)
            .setTitle("Exit Kitta Mobile AI?")
            .setMessage("Stop generation and close the app?")
            .setNegativeButton("Cancel", (dialog, which) -> dialog.dismiss())
            .setPositiveButton("Exit", (dialog, which) -> {
                new Thread(() -> { try { nativeInterrupt(); nativeUnloadModel(); } catch (Throwable ignored) { } runOnUiThread(() -> finish()); }).start();
            }).show();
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

