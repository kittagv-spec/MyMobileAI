package ai.kitta.mobile;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.ClipData;
import android.content.ContentResolver;
import android.content.Intent;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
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
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.json.JSONArray;
import org.json.JSONObject;

public class MainActivity extends Activity {
    private static final String APP_HOST = "kitta.local";
    private static final String START_URL = "https://" + APP_HOST + "/";
    private static final int FILE_CHOOSER_REQ = 1001;
    private static final int FOLDER_PICKER_REQ = 1002;
    private static final int SAVE_FILE_REQ = 1003;
    private static final String PREFS_NAME = "kitta_mobile_prefs";
    private static final String KEY_WORKSPACE_TREE_URI = "workspace_tree_uri";
    private static final String KEY_KNOWLEDGE_TREE_URI = "knowledge_tree_uri";
    private static final long MAX_FILE_BYTES = 16L * 1024L * 1024L;
    private static final long MAX_KNOWLEDGE_PAYLOAD_BYTES = 24L * 1024L * 1024L;
    private static final long MAX_KNOWLEDGE_BATCH_BYTES = 2L * 1024L * 1024L;
    private static final int MAX_KNOWLEDGE_BATCH_FILES = 5;
    private static final int MAX_FILES_SCAN = 200;
    private static final int MAX_CURSOR_INSPECT = 5000;

    private WebView webView;
    private ValueCallback<Uri[]> filePathCallback;
    private String pendingFolderPurpose = "workspace";
    private String pendingExportContent = null;
    private final Object folderLock = new Object();
    private final ArrayDeque<String> pendingFolderQueue = new ArrayDeque<>();
    private Uri activeWorkspaceTreeUri = null;
    private Uri activeKnowledgeTreeUri = null;
    private final Map<String, Uri> relativePathToUri = new ConcurrentHashMap<>();
    private AlertDialog exitConfirmDialog = null;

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
                intent.putExtra(Intent.EXTRA_LOCAL_ONLY, true);
                Uri initialTreeUri = "knowledge".equals(pendingFolderPurpose)
                        ? activeKnowledgeTreeUri
                        : activeWorkspaceTreeUri;
                if (Build.VERSION.SDK_INT >= 26 && initialTreeUri != null) {
                    try {
                        String docId = DocumentsContract.getTreeDocumentId(initialTreeUri);
                        Uri initUri = DocumentsContract.buildDocumentUriUsingTree(initialTreeUri, docId);
                        intent.putExtra(DocumentsContract.EXTRA_INITIAL_URI, initUri);
                    } catch (Exception ignored) {
                    }
                }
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
        public void restoreSavedFolder() {
            SharedPreferences prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
            String savedWorkspace = prefs.getString(KEY_WORKSPACE_TREE_URI, null);
            if (savedWorkspace != null && !savedWorkspace.isEmpty()) {
                Uri treeUri = Uri.parse(savedWorkspace);
                new Thread(() -> scanAndDeliverFolder(treeUri, "workspace", false, null)).start();
            }
            restoreSavedKnowledgeFolder();
        }

        @JavascriptInterface
        public void restoreSavedKnowledgeFolder() {
            SharedPreferences prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
            String savedKnowledge = prefs.getString(KEY_KNOWLEDGE_TREE_URI, null);
            if (savedKnowledge == null || savedKnowledge.isEmpty()) return;
            Uri treeUri = Uri.parse(savedKnowledge);
            new Thread(() -> scanAndDeliverFolder(treeUri, "knowledge", false, null)).start();
        }

        @JavascriptInterface
        public void openSubfolder(final String docId) {
            final Uri tree = activeWorkspaceTreeUri;
            if (tree == null || docId == null || docId.isEmpty()) {
                emitFolderError("workspace", "Connect a folder first before opening a subfolder.");
                return;
            }
            new Thread(() -> scanAndDeliverFolder(tree, "workspace", false, docId)).start();
        }

        @JavascriptInterface
        public void disconnectFolder() {
            activeWorkspaceTreeUri = null;
            relativePathToUri.clear();
            getSharedPreferences(PREFS_NAME, MODE_PRIVATE)
                    .edit()
                    .remove(KEY_WORKSPACE_TREE_URI)
                    .apply();
            try {
                JSONObject obj = new JSONObject();
                obj.put("purpose", "workspace");
                obj.put("disconnected", true);
                queueAndNotifyFolderResult(obj.toString());
            } catch (Exception ignored) {
            }
        }

        @JavascriptInterface
        public String takePendingFolderResult() {
            synchronized (folderLock) {
                return pendingFolderQueue.pollFirst();
            }
        }

        @JavascriptInterface
        public String readFolderFile(String relativePath) {
            JSONObject out = new JSONObject();
            try {
                if (relativePath == null || relativePath.isEmpty()) {
                    out.put("error", "Missing file path.");
                    return out.toString();
                }
                Uri docUri = relativePathToUri.get(relativePath);
                if (docUri == null) {
                    out.put("error", "File is no longer accessible in the connected folder.");
                    return out.toString();
                }
                try (InputStream in = getContentResolver().openInputStream(docUri)) {
                    if (in == null) {
                        out.put("error", "Unable to open file stream.");
                        return out.toString();
                    }
                    byte[] bytes = readAllBytesCapped(in, (int) MAX_FILE_BYTES);
                    out.put("size", bytes.length);
                    if (isBinaryOfficeDoc(relativePath)) {
                        out.put("encoding", "base64");
                        out.put("content", Base64.encodeToString(bytes, Base64.NO_WRAP));
                    } else {
                        out.put("encoding", "utf8");
                        out.put("content", new String(bytes, StandardCharsets.UTF_8));
                    }
                }
            } catch (Exception e) {
                try {
                    out.put("error", e.getMessage() != null ? e.getMessage() : "Could not read file");
                } catch (Exception ignored) {
                }
            }
            return out.toString();
        }

        @JavascriptInterface
        public String readWorkspaceFile(String relativePath) {
            return readFolderFile(relativePath);
        }

        @JavascriptInterface
        public String scanWorkspaceModelsJson() {
            JSONObject out = new JSONObject();
            JSONArray packages = new JSONArray();
            try {
                Uri tree = activeWorkspaceTreeUri;
                if (tree == null) {
                    String saved = getSharedPreferences(PREFS_NAME, MODE_PRIVATE)
                            .getString(KEY_WORKSPACE_TREE_URI, null);
                    if (saved != null && !saved.isEmpty()) {
                        tree = Uri.parse(saved);
                        activeWorkspaceTreeUri = tree;
                    }
                }
                if (tree == null) {
                    out.put("status", "disconnected");
                    out.put("packages", packages);
                    out.put("message", "No workspace folder connected.");
                    return out.toString();
                }

                ContentResolver cr = getContentResolver();
                String rootDocId = DocumentsContract.getTreeDocumentId(tree);
                Uri rootChildrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(tree, rootDocId);
                String[] proj = new String[]{
                        DocumentsContract.Document.COLUMN_DOCUMENT_ID,
                        DocumentsContract.Document.COLUMN_DISPLAY_NAME,
                        DocumentsContract.Document.COLUMN_MIME_TYPE
                };

                String modelsDocId = null;
                try (Cursor c = cr.query(rootChildrenUri, proj, null, null, null)) {
                    if (c == null) {
                        out.put("status", "error");
                        out.put("packages", packages);
                        out.put("message", "Unable to inspect connected workspace folder (empty cursor).");
                        return out.toString();
                    }
                    int colId = c.getColumnIndex(DocumentsContract.Document.COLUMN_DOCUMENT_ID);
                    int colName = c.getColumnIndex(DocumentsContract.Document.COLUMN_DISPLAY_NAME);
                    int colMime = c.getColumnIndex(DocumentsContract.Document.COLUMN_MIME_TYPE);
                    while (c.moveToNext()) {
                        String docId = colId >= 0 ? c.getString(colId) : null;
                        String name = colName >= 0 ? c.getString(colName) : null;
                        String mime = colMime >= 0 ? c.getString(colMime) : null;
                        if (docId != null && name != null
                                && DocumentsContract.Document.MIME_TYPE_DIR.equals(mime)
                                && "models".equalsIgnoreCase(name)) {
                            modelsDocId = docId;
                            break;
                        }
                    }
                }

                if (modelsDocId == null) {
                    out.put("status", "missing");
                    out.put("packages", packages);
                    out.put("message", "Connected workspace does not contain a models/ folder yet.");
                    return out.toString();
                }

                Uri modelsChildrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(tree, modelsDocId);
                try (Cursor mc = cr.query(modelsChildrenUri, proj, null, null, null)) {
                    if (mc == null) {
                        out.put("status", "error");
                        out.put("packages", packages);
                        out.put("message", "Unable to read models/ directory in connected workspace.");
                        return out.toString();
                    }
                    int colId = mc.getColumnIndex(DocumentsContract.Document.COLUMN_DOCUMENT_ID);
                    int colName = mc.getColumnIndex(DocumentsContract.Document.COLUMN_DISPLAY_NAME);
                    int colMime = mc.getColumnIndex(DocumentsContract.Document.COLUMN_MIME_TYPE);
                    while (mc.moveToNext()) {
                        String subDocId = colId >= 0 ? mc.getString(colId) : null;
                        String subName = colName >= 0 ? mc.getString(colName) : null;
                        String subMime = colMime >= 0 ? mc.getString(colMime) : null;
                        if (subDocId == null || subName == null || subName.startsWith(".")) continue;
                        if (!DocumentsContract.Document.MIME_TYPE_DIR.equals(subMime)) continue;

                        JSONObject pkg = new JSONObject();
                        pkg.put("folderName", subName);
                        int fileCount = 0;
                        String manifestDocId = null;

                        Uri subChildrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(tree, subDocId);
                        try (Cursor sc = cr.query(subChildrenUri, proj, null, null, null)) {
                            if (sc != null) {
                                int sColId = sc.getColumnIndex(DocumentsContract.Document.COLUMN_DOCUMENT_ID);
                                int sColName = sc.getColumnIndex(DocumentsContract.Document.COLUMN_DISPLAY_NAME);
                                int sColMime = sc.getColumnIndex(DocumentsContract.Document.COLUMN_MIME_TYPE);
                                while (sc.moveToNext()) {
                                    String childId = sColId >= 0 ? sc.getString(sColId) : null;
                                    String childName = sColName >= 0 ? sc.getString(sColName) : null;
                                    String childMime = sColMime >= 0 ? sc.getString(sColMime) : null;
                                    if (childName == null || childName.startsWith(".")) continue;
                                    fileCount++;
                                    if (childId != null
                                            && !DocumentsContract.Document.MIME_TYPE_DIR.equals(childMime)
                                            && "kitta-model.json".equalsIgnoreCase(childName)) {
                                        manifestDocId = childId;
                                    }
                                }
                            }
                        } catch (Exception ignored) {
                        }
                        pkg.put("fileCount", fileCount);

                        if (manifestDocId != null) {
                            try (InputStream in = cr.openInputStream(
                                    DocumentsContract.buildDocumentUriUsingTree(tree, manifestDocId))) {
                                if (in != null) {
                                    byte[] rawBytes = readAllBytesCapped(in, 64 * 1024);
                                    JSONObject manifest = new JSONObject(new String(rawBytes, StandardCharsets.UTF_8));
                                    String modelId = manifest.optString("model_id", "").trim();
                                    String source = manifest.optString("source", "local workspace").trim();
                                    if (!modelId.isEmpty()) {
                                        pkg.put("modelId", modelId);
                                        pkg.put("source", source.isEmpty() ? "local workspace" : source);
                                    } else {
                                        pkg.put("error", "kitta-model.json is missing model_id.");
                                    }
                                }
                            } catch (Exception me) {
                                pkg.put("error", me.getMessage() != null ? me.getMessage() : "Unable to read kitta-model.json");
                            }
                        } else {
                            pkg.put("source", "local subfolder (no kitta-model.json)");
                        }
                        packages.put(pkg);
                    }
                }

                out.put("status", packages.length() > 0 ? "populated" : "empty");
                out.put("packages", packages);
                out.put("message", packages.length() > 0
                        ? "Found " + packages.length() + " subfolder" + (packages.length() == 1 ? "" : "s") + " in models/."
                        : "models/ folder exists, but contains no model subfolders yet.");
            } catch (Exception e) {
                try {
                    out.put("status", "error");
                    out.put("packages", packages);
                    out.put("message", "Unable to inspect workspace models/: " + (e.getMessage() != null ? e.getMessage() : e.getClass().getSimpleName()));
                } catch (Exception ignored) {
                }
            }
            return out.toString();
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

        @JavascriptInterface
        public boolean saveExportedFile(final String fileName, final String mimeType, final String content) {
            if (content == null) return false;
            pendingExportContent = content;
            runOnUiThread(() -> {
                Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.setType((mimeType != null && !mimeType.isEmpty()) ? mimeType : "text/markdown");
                intent.putExtra(Intent.EXTRA_TITLE, (fileName != null && !fileName.isEmpty()) ? fileName : "kitta-chat.md");
                try {
                    startActivityForResult(intent, SAVE_FILE_REQ);
                } catch (Exception e) {
                    pendingExportContent = null;
                }
            });
            return true;
        }

        // Native HTTPS search (Yahoo Finance live quotes + Google News RSS + DuckDuckGo + Wikipedia)
        @JavascriptInterface
        public String webSearchJson(String query) {
            JSONObject out = new JSONObject();
            JSONArray results = new JSONArray();
            String answer = "";
            if (query == null || query.trim().isEmpty()) {
                try {
                    out.put("provider", "android-public-web");
                    out.put("answer", "");
                    out.put("results", results);
                } catch (Exception ignored) {
                }
                return out.toString();
            }

            String q = query.trim();
            String wikiLang = detectIndicWikiLang(q);
            boolean isMarket = looksLikeMarketQuery(q);

            // 1. Live market/stock quote lookup when query asks about share/stock/NSE/BSE/crypto price
            if (isMarket) {
                try {
                    String symbol = resolveMarketSymbol(q);
                    if (symbol != null && !symbol.isEmpty()) {
                        String chartRaw = httpGetUtf8(
                                "https://query1.finance.yahoo.com/v8/finance/chart/"
                                        + URLEncoder.encode(symbol, "UTF-8")
                                        + "?range=1d&interval=5m");
                        if (chartRaw != null && !chartRaw.isEmpty()) {
                            JSONObject chart = new JSONObject(chartRaw).optJSONObject("chart");
                            JSONArray resArr = chart != null ? chart.optJSONArray("result") : null;
                            JSONObject first = (resArr != null && resArr.length() > 0) ? resArr.optJSONObject(0) : null;
                            JSONObject meta = first != null ? first.optJSONObject("meta") : null;
                            if (meta != null && meta.has("regularMarketPrice")) {
                                double price = meta.optDouble("regularMarketPrice", 0);
                                double prevClose = meta.optDouble("chartPreviousClose", 0);
                                double pct = meta.optDouble("regularMarketChangePercent", 0);
                                double dayHigh = meta.optDouble("regularMarketDayHigh", 0);
                                double dayLow = meta.optDouble("regularMarketDayLow", 0);
                                String currency = meta.optString("currency", "");
                                String exch = meta.optString("fullExchangeName", meta.optString("exchangeName", ""));
                                String longName = meta.optString("longName", meta.optString("shortName", symbol));
                                String summary = String.format(
                                        Locale.US,
                                        "%s (%s, %s): %.2f %s (%.2f%% vs prev close %.2f; day range %.2f–%.2f)",
                                        longName, symbol, exch, price, currency, pct, prevClose, dayLow, dayHigh);
                                answer = summary;
                                JSONObject quoteItem = new JSONObject();
                                quoteItem.put("title", longName + " (" + symbol + ") Live Quote");
                                quoteItem.put("url", "https://finance.yahoo.com/quote/" + URLEncoder.encode(symbol, "UTF-8"));
                                quoteItem.put("content", summary);
                                results.put(quoteItem);

                                if (symbol.endsWith(".NS")) {
                                    String cleanTicker = symbol.substring(0, symbol.length() - 3);
                                    JSONObject nseItem = new JSONObject();
                                    nseItem.put("title", cleanTicker + " — NSE India Quote");
                                    nseItem.put("url", "https://www.nseindia.com/get-quotes/equity?symbol=" + URLEncoder.encode(cleanTicker, "UTF-8"));
                                    nseItem.put("content", "Official NSE India equity quote page for " + cleanTicker + ".");
                                    results.put(nseItem);
                                }
                            }
                        }
                    }
                } catch (Exception ignored) {
                }
            }

            // 2. Google News RSS for current headlines & market coverage
            try {
                String newsQuery = isMarket ? (q + " stock market") : q;
                String encoded = URLEncoder.encode(newsQuery, "UTF-8");
                String hl = "kn".equals(wikiLang) ? "kn-IN" : "hi".equals(wikiLang) ? "hi-IN" : "en-IN";
                String rssRaw = httpGetUtf8(
                        "https://news.google.com/rss/search?q=" + encoded + "&hl=" + hl + "&gl=IN&ceid=IN:en");
                if (rssRaw != null && !rssRaw.isEmpty()) {
                    Matcher itemMatcher = Pattern.compile("<item>([\\s\\S]*?)</item>").matcher(rssRaw);
                    int count = 0;
                    while (itemMatcher.find() && count < 3 && results.length() < 5) {
                        String block = itemMatcher.group(1);
                        String title = stripHtml(extractXmlTag(block, "title"));
                        String link = extractXmlTag(block, "link").trim();
                        String pubDate = extractXmlTag(block, "pubDate").trim();
                        if (!title.isEmpty() && !link.isEmpty()) {
                            JSONObject item = new JSONObject();
                            item.put("title", title);
                            item.put("url", link);
                            item.put("content", pubDate.isEmpty() ? title : title + " (" + pubDate + ")");
                            results.put(item);
                            if (answer.isEmpty() && count == 0) {
                                answer = title + (pubDate.isEmpty() ? "" : " — " + pubDate);
                            }
                            count++;
                        }
                    }
                }
            } catch (Exception ignored) {
            }

            // 3 & 4. DuckDuckGo & Wikipedia ONLY for non-market general knowledge queries (never Wikipedia for stocks/NSE)
            if (!isMarket) {
                try {
                    String encoded = URLEncoder.encode(q, "UTF-8");
                    String ddgRaw = httpGetUtf8("https://api.duckduckgo.com/?q=" + encoded + "&format=json&no_html=1&skip_disambig=1");
                    if (ddgRaw != null && !ddgRaw.isEmpty()) {
                        JSONObject ddg = new JSONObject(ddgRaw);
                        String ans = ddg.optString("Answer", "").trim();
                        String abs = ddg.optString("AbstractText", "").trim();
                        String absUrl = ddg.optString("AbstractURL", "").trim();
                        String heading = ddg.optString("Heading", "").trim();
                        if (answer.isEmpty() && !ans.isEmpty()) {
                            answer = ans;
                        } else if (!abs.isEmpty()) {
                            if (answer.isEmpty()) answer = abs;
                            if (!absUrl.isEmpty() && results.length() < 5) {
                                JSONObject item = new JSONObject();
                                item.put("title", heading.isEmpty() ? "Reference Summary" : heading);
                                item.put("url", absUrl);
                                item.put("content", abs.length() > 650 ? abs.substring(0, 650) : abs);
                                results.put(item);
                            }
                        }
                        JSONArray related = ddg.optJSONArray("RelatedTopics");
                        if (related != null) {
                            for (int i = 0; i < related.length() && results.length() < 5; i++) {
                                JSONObject topic = related.optJSONObject(i);
                                if (topic == null) continue;
                                String tText = topic.optString("Text", "").trim();
                                String tUrl = topic.optString("FirstURL", "").trim();
                                if (!tText.isEmpty() && !tUrl.isEmpty()) {
                                    JSONObject item = new JSONObject();
                                    int dash = tText.indexOf(" - ");
                                    item.put("title", dash > 0 ? tText.substring(0, Math.min(dash, 90)) : tText.substring(0, Math.min(tText.length(), 90)));
                                    item.put("url", tUrl);
                                    item.put("content", tText.length() > 450 ? tText.substring(0, 450) : tText);
                                    results.put(item);
                                }
                            }
                        }
                    }
                } catch (Exception ignored) {
                }

                try {
                    String encoded = URLEncoder.encode(q, "UTF-8");
                    String wikiRaw = httpGetUtf8("https://" + wikiLang + ".wikipedia.org/w/api.php?action=query&list=search&srsearch=" + encoded + "&srlimit=3&format=json&origin=*");
                    if (wikiRaw != null && !wikiRaw.isEmpty()) {
                        JSONObject wiki = new JSONObject(wikiRaw);
                        JSONObject queryObj = wiki.optJSONObject("query");
                        JSONArray hits = queryObj != null ? queryObj.optJSONArray("search") : null;
                        if (hits != null) {
                            for (int i = 0; i < hits.length() && results.length() < 6; i++) {
                                JSONObject hit = hits.optJSONObject(i);
                                if (hit == null) continue;
                                String title = hit.optString("title", "").trim();
                                String snippet = stripHtml(hit.optString("snippet", ""));
                                if (title.isEmpty()) continue;
                                String url = "https://" + wikiLang + ".wikipedia.org/wiki/" + URLEncoder.encode(title.replace(' ', '_'), "UTF-8");
                                JSONObject item = new JSONObject();
                                item.put("title", title + " — Wikipedia (" + wikiLang.toUpperCase() + ")");
                                item.put("url", url);
                                item.put("content", snippet);
                                results.put(item);
                                if (answer.isEmpty() && i == 0) {
                                    answer = title + ": " + snippet;
                                }
                            }
                        }
                    }
                } catch (Exception ignored) {
                }
            }

            try {
                out.put("provider", "android-public-web");
                out.put("answer", answer);
                out.put("results", results);
            } catch (Exception ignored) {
            }
            return out.toString();
        }
    }

    private static boolean looksLikeMarketQuery(String q) {
        return Pattern.compile("(?i)\\b(share price|stock price|stock|stocks|share|shares|nifty|banknifty|sensex|nse|bse|equity|equities|market cap|ticker|ipo|dividend|etf|mutual fund|nav|forex|bitcoin|btc|eth|crypto|price of|quote|trading at)\\b")
                .matcher(q)
                .find();
    }

    private static String extractMarketEntity(String q) {
        return q.replaceAll("(?i)\\b(what|is|are|the|current|today|todays|today's|live|latest|share|shares|stock|stocks|price|prices|value|rate|quote|trading|at|of|in|on|for|from|check|find|show|get|give|tell|me|please|now|currently|indian|india|company|ltd|limited|nse|bse|also|how|much|about)\\b", " ")
                .replaceAll("[?.,!:;]+", " ")
                .replaceAll("\\s+", " ")
                .trim();
    }

    private static String resolveMarketSymbol(String q) throws IOException {
        if (Pattern.compile("(?i)\\bbank\\s*nifty\\b").matcher(q).find()) return "^NSEBANK";
        if (Pattern.compile("(?i)\\bnifty(\\s*50)?\\b").matcher(q).find()) return "^NSEI";
        if (Pattern.compile("(?i)\\bsensex\\b").matcher(q).find()) return "^BSESN";

        String entity = extractMarketEntity(q);
        if (entity.isEmpty()) return null;

        String lower = q.toLowerCase(Locale.US);
        boolean preferNse = Pattern.compile("\\b(nse|nifty|nsi|india|indian|inr|rs)\\b").matcher(lower).find();
        boolean preferBse = Pattern.compile("\\b(bse|sensex)\\b").matcher(lower).find();

        String searchRaw = httpGetUtf8(
                "https://query1.finance.yahoo.com/v1/finance/search?q="
                        + URLEncoder.encode(entity, "UTF-8")
                        + "&quotesCount=10&newsCount=0");
        if (searchRaw != null && !searchRaw.isEmpty()) {
            try {
                JSONObject sJson = new JSONObject(searchRaw);
                JSONArray quotes = sJson.optJSONArray("quotes");
                if (quotes != null && quotes.length() > 0) {
                    if (preferNse) {
                        for (int i = 0; i < quotes.length(); i++) {
                            JSONObject item = quotes.optJSONObject(i);
                            if (item == null) continue;
                            String sym = item.optString("symbol", "");
                            String exch = item.optString("exchange", "");
                            if (sym.endsWith(".NS") || "NSI".equals(exch)) return sym;
                        }
                    }
                    if (preferBse) {
                        for (int i = 0; i < quotes.length(); i++) {
                            JSONObject item = quotes.optJSONObject(i);
                            if (item == null) continue;
                            String sym = item.optString("symbol", "");
                            String exch = item.optString("exchange", "");
                            if (sym.endsWith(".BO") || "BSE".equals(exch)) return sym;
                        }
                    }
                    JSONObject first = quotes.optJSONObject(0);
                    if (first != null) {
                        String sym = first.optString("symbol", "");
                        if (!sym.isEmpty()) return sym;
                    }
                }
            } catch (Exception ignored) {
            }
        }
        if (preferNse && entity.matches("^[A-Za-z0-9&-]{2,15}$")) {
            return entity.toUpperCase(Locale.US) + ".NS";
        }
        return null;
    }

    private static String extractXmlTag(String xml, String tag) {
        Matcher m = Pattern.compile("<" + tag + "[^>]*>([\\s\\S]*?)</" + tag + ">").matcher(xml);
        if (m.find()) {
            return m.group(1).replace("<![CDATA[", "").replace("]]>", "").trim();
        }
        return "";
    }

    private static String detectIndicWikiLang(String text) {
        for (int i = 0; i < text.length(); i++) {
            char ch = text.charAt(i);
            if (ch >= '\u0C80' && ch <= '\u0CFF') return "kn";
            if (ch >= '\u0900' && ch <= '\u097F') return "hi";
        }
        return "en";
    }

    private static String stripHtml(String s) {
        if (s == null) return "";
        return s.replaceAll("<[^>]+>", " ")
                .replace("&quot;", "\"")
                .replace("&amp;", "&")
                .replace("&lt;", "<")
                .replace("&gt;", ">")
                .replace("&#39;", "'")
                .replaceAll("\\s+", " ")
                .trim();
    }

    private static String httpGetUtf8(String urlStr) throws IOException {
        HttpURLConnection conn = (HttpURLConnection) new URL(urlStr).openConnection();
        conn.setRequestMethod("GET");
        conn.setConnectTimeout(10000);
        conn.setReadTimeout(10000);
        conn.setRequestProperty("User-Agent", "Kitta-Mobile-AI/5.1");
        int status = conn.getResponseCode();
        if (status < 200 || status >= 300) {
            conn.disconnect();
            return null;
        }
        try (InputStream in = conn.getInputStream()) {
            byte[] bytes = readAllBytesCapped(in, 2 * 1024 * 1024);
            return new String(bytes, StandardCharsets.UTF_8);
        } finally {
            conn.disconnect();
        }
    }

    private static final class ScanStats {
        int discoveredFiles = 0;
        int processedFiles = 0;
        int skippedSubfolders = 0;
        int ignoredNonDocs = 0;
        int skippedByLimit = 0;
        int skippedBySize = 0;
        int skippedByPayloadCap = 0;
        long payloadBytes = 0L;
        boolean fileLimitReached = false;
        boolean depthLimitReached = false;
        boolean payloadLimitReached = false;
    }

    private void emitFolderError(String purpose, String message) {
        try {
            JSONObject obj = new JSONObject();
            obj.put("purpose", (purpose != null && !purpose.isEmpty()) ? purpose : pendingFolderPurpose);
            obj.put("error", message);
            queueAndNotifyFolderResult(obj.toString());
        } catch (Exception ignored) {
        }
    }

    private void emitFolderCancelled(String purpose) {
        try {
            JSONObject obj = new JSONObject();
            obj.put("purpose", purpose);
            obj.put("cancelled", true);
            queueAndNotifyFolderResult(obj.toString());
        } catch (Exception ignored) {
        }
    }

    // Queue payload in Java FIFO queue and fire a tiny JS signal so large folders never hit evaluateJavascript limits
    private void queueAndNotifyFolderResult(final String jsonPayload) {
        synchronized (folderLock) {
            pendingFolderQueue.addLast(jsonPayload);
        }
        runOnUiThread(() -> {
            if (webView != null) {
                webView.onResume();
                webView.evaluateJavascript(
                        "window.__kittaOnFolderReady && window.__kittaOnFolderReady();",
                        null);
            }
        });
    }

    private void clearSavedFolderForPurpose(String purpose) {
        if ("knowledge".equals(purpose)) {
            activeKnowledgeTreeUri = null;
            getSharedPreferences(PREFS_NAME, MODE_PRIVATE)
                    .edit()
                    .remove(KEY_KNOWLEDGE_TREE_URI)
                    .apply();
        } else {
            activeWorkspaceTreeUri = null;
            getSharedPreferences(PREFS_NAME, MODE_PRIVATE)
                    .edit()
                    .remove(KEY_WORKSPACE_TREE_URI)
                    .apply();
        }
    }

    private void scanAndDeliverFolder(Uri treeUri, String purpose, boolean persist, String customDocId) {
        final String effectivePurpose = (purpose != null && !purpose.isEmpty()) ? purpose : "workspace";
        final boolean isWorkspace = "workspace".equals(effectivePurpose);
        final boolean isKnowledge = "knowledge".equals(effectivePurpose);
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
                if (isWorkspace) {
                    getSharedPreferences(PREFS_NAME, MODE_PRIVATE)
                            .edit()
                            .putString(KEY_WORKSPACE_TREE_URI, treeUri.toString())
                            .apply();
                } else if (isKnowledge) {
                    getSharedPreferences(PREFS_NAME, MODE_PRIVATE)
                            .edit()
                            .putString(KEY_KNOWLEDGE_TREE_URI, treeUri.toString())
                            .apply();
                }
            }

            String rootDocId = DocumentsContract.getTreeDocumentId(treeUri);
            String targetDocId = (customDocId != null && !customDocId.isEmpty()) ? customDocId : rootDocId;
            String folderName = extractFolderDisplayName(cr, treeUri, targetDocId);

            if (isWorkspace) {
                activeWorkspaceTreeUri = treeUri;
                relativePathToUri.clear();
            } else if (isKnowledge) {
                activeKnowledgeTreeUri = treeUri;
            }

            JSONArray filesArray = new JSONArray();
            JSONArray subfoldersArray = new JSONArray();
            List<String> skipped = new ArrayList<>();
            ScanStats stats = scanSelectedFolderOnly(
                    cr, treeUri, targetDocId, filesArray, subfoldersArray, skipped, isWorkspace, persist);

            if (!persist && customDocId == null && filesArray.length() == 0 && subfoldersArray.length() == 0 && !skipped.isEmpty()) {
                // Stale saved permission on cold start: clear ONLY this purpose's saved URI quietly
                clearSavedFolderForPurpose(effectivePurpose);
                return;
            }

            if (stats.fileLimitReached) {
                skipped.add("Scan limit reached (" + MAX_FILES_SCAN + " files): "
                        + stats.skippedByLimit + " additional file(s) not processed.");
            }
            if (isKnowledge && stats.depthLimitReached) {
                skipped.add("Single-folder scan scope: " + stats.skippedSubfolders
                        + " subfolder(s) were not descended automatically.");
            }
            if (stats.payloadLimitReached) {
                skipped.add("Memory payload limit reached (" + (MAX_KNOWLEDGE_PAYLOAD_BYTES / (1024L * 1024L))
                        + " MB): " + stats.skippedByPayloadCap + " large file(s) skipped.");
            }

            if (isKnowledge) {
                // Deliver Knowledge folder files in memory-safe paginated batches (<=5 files or <=2 MB per IPC payload)
                String batchId = "kb-" + System.currentTimeMillis();
                List<JSONArray> batches = new ArrayList<>();
                JSONArray currentBatch = new JSONArray();
                long currentBatchBytes = 0L;
                for (int i = 0; i < filesArray.length(); i++) {
                    JSONObject item = filesArray.optJSONObject(i);
                    if (item == null) continue;
                    String content = item.optString("content", "");
                    long itemBytes = content.length() + 256L;
                    if (currentBatch.length() > 0
                            && (currentBatch.length() >= MAX_KNOWLEDGE_BATCH_FILES
                                    || currentBatchBytes + itemBytes > MAX_KNOWLEDGE_BATCH_BYTES)) {
                        batches.add(currentBatch);
                        currentBatch = new JSONArray();
                        currentBatchBytes = 0L;
                    }
                    currentBatch.put(item);
                    currentBatchBytes += itemBytes;
                }
                if (currentBatch.length() > 0 || batches.isEmpty()) {
                    batches.add(currentBatch);
                }

                int totalBatches = batches.size();
                for (int b = 0; b < totalBatches; b++) {
                    boolean isFinal = (b == totalBatches - 1);
                    JSONObject batchResult = new JSONObject();
                    batchResult.put("purpose", effectivePurpose);
                    batchResult.put("restored", !persist && customDocId == null);
                    batchResult.put("folderName", folderName);
                    batchResult.put("treeUri", treeUri.toString());
                    batchResult.put("docId", targetDocId);
                    batchResult.put("isSubfolder", !targetDocId.equals(rootDocId));
                    batchResult.put("rootDocId", rootDocId);
                    batchResult.put("batchId", batchId);
                    batchResult.put("batchIndex", b);
                    batchResult.put("totalBatches", totalBatches);
                    batchResult.put("isFinal", isFinal);
                    batchResult.put("totalFilesInScan", filesArray.length());
                    batchResult.put("files", batches.get(b));
                    batchResult.put("subfolders", subfoldersArray);
                    batchResult.put("skipped", isFinal ? new JSONArray(skipped) : new JSONArray());
                    batchResult.put("skippedSubfolders", stats.skippedSubfolders);
                    batchResult.put("ignoredNonDocs", stats.ignoredNonDocs);
                    batchResult.put("discoveredFiles", stats.discoveredFiles);
                    batchResult.put("processedFiles", stats.processedFiles);
                    batchResult.put("skippedFiles", skipped.size());
                    batchResult.put("skippedByLimit", stats.skippedByLimit);
                    batchResult.put("skippedBySize", stats.skippedBySize);
                    batchResult.put("skippedByPayloadCap", stats.skippedByPayloadCap);
                    batchResult.put("fileLimitReached", stats.fileLimitReached);
                    batchResult.put("depthLimitReached", stats.depthLimitReached);
                    batchResult.put("payloadLimitReached", stats.payloadLimitReached);
                    batchResult.put("maxFilesLimit", MAX_FILES_SCAN);
                    queueAndNotifyFolderResult(batchResult.toString());
                }
                return;
            }

            JSONObject result = new JSONObject();
            result.put("purpose", effectivePurpose);
            result.put("restored", !persist && customDocId == null);
            result.put("folderName", folderName);
            result.put("treeUri", treeUri.toString());
            result.put("docId", targetDocId);
            result.put("isSubfolder", !targetDocId.equals(rootDocId));
            result.put("rootDocId", rootDocId);
            result.put("files", filesArray);
            result.put("subfolders", subfoldersArray);
            result.put("skipped", new JSONArray(skipped));
            result.put("skippedSubfolders", stats.skippedSubfolders);
            result.put("ignoredNonDocs", stats.ignoredNonDocs);
            result.put("discoveredFiles", stats.discoveredFiles);
            result.put("processedFiles", stats.processedFiles);
            result.put("skippedFiles", skipped.size());
            result.put("skippedByLimit", stats.skippedByLimit);
            result.put("skippedBySize", stats.skippedBySize);
            result.put("skippedByPayloadCap", stats.skippedByPayloadCap);
            result.put("fileLimitReached", stats.fileLimitReached);
            result.put("depthLimitReached", stats.depthLimitReached);
            result.put("payloadLimitReached", stats.payloadLimitReached);
            result.put("maxFilesLimit", MAX_FILES_SCAN);
            queueAndNotifyFolderResult(result.toString());
        } catch (Exception e) {
            if (persist || customDocId != null) {
                emitFolderError(effectivePurpose, "Could not read folder: " + e.getMessage());
            } else {
                clearSavedFolderForPurpose(effectivePurpose);
            }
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
        String fallback = rootDocId != null ? rootDocId : "";
        int idx = fallback.lastIndexOf('/');
        if (idx >= 0 && idx + 1 < fallback.length()) return fallback.substring(idx + 1);
        int colon = fallback.lastIndexOf(':');
        if (colon >= 0 && colon + 1 < fallback.length()) return fallback.substring(colon + 1);
        return "Selected Folder";
    }

    // Reads ONLY direct files inside the selected folder; never enters subfolders recursively.
    private ScanStats scanSelectedFolderOnly(
            ContentResolver cr,
            Uri treeUri,
            String targetDocId,
            JSONArray outFiles,
            JSONArray outSubfolders,
            List<String> skipped,
            boolean isWorkspace,
            boolean failOnQueryError) {
        ScanStats stats = new ScanStats();
        Uri childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, targetDocId);
        String[] projection = new String[]{
                DocumentsContract.Document.COLUMN_DOCUMENT_ID,
                DocumentsContract.Document.COLUMN_DISPLAY_NAME,
                DocumentsContract.Document.COLUMN_MIME_TYPE,
                DocumentsContract.Document.COLUMN_SIZE,
                DocumentsContract.Document.COLUMN_LAST_MODIFIED
        };
        int preloadedBytes = 0;
        int inspected = 0;
        final int MAX_INLINE_WORKSPACE_FILE = 64 * 1024;
        final int MAX_INLINE_TOTAL = 512 * 1024;

        try (Cursor c = cr.query(childrenUri, projection, null, null, null)) {
            if (c == null) {
                if (failOnQueryError) {
                    skipped.add("Android returned an empty cursor for this folder.");
                }
                return stats;
            }
            int colDocId = c.getColumnIndex(DocumentsContract.Document.COLUMN_DOCUMENT_ID);
            int colName = c.getColumnIndex(DocumentsContract.Document.COLUMN_DISPLAY_NAME);
            int colMime = c.getColumnIndex(DocumentsContract.Document.COLUMN_MIME_TYPE);
            int colSize = c.getColumnIndex(DocumentsContract.Document.COLUMN_SIZE);
            int colLastMod = c.getColumnIndex(DocumentsContract.Document.COLUMN_LAST_MODIFIED);

            while (c.moveToNext() && inspected < MAX_CURSOR_INSPECT) {
                inspected++;
                String docId = colDocId >= 0 ? c.getString(colDocId) : null;
                String name = colName >= 0 ? c.getString(colName) : null;
                String mime = colMime >= 0 ? c.getString(colMime) : null;
                long size = (colSize >= 0 && !c.isNull(colSize)) ? c.getLong(colSize) : 0L;
                long lastMod = (colLastMod >= 0 && !c.isNull(colLastMod)) ? c.getLong(colLastMod) : System.currentTimeMillis();

                if (docId == null || name == null || name.isEmpty() || name.startsWith(".")) continue;

                // Record direct child folder names in workspace mode without scanning their contents
                if (DocumentsContract.Document.MIME_TYPE_DIR.equals(mime)) {
                    stats.skippedSubfolders++;
                    stats.depthLimitReached = true;
                    if (isWorkspace && outSubfolders.length() < 80) {
                        JSONObject sub = new JSONObject();
                        sub.put("name", name);
                        sub.put("docId", docId);
                        outSubfolders.put(sub);
                    }
                    continue;
                }

                stats.discoveredFiles++;
                boolean supportedDoc = isSupportedDocument(name) || isPlainTextMime(mime);

                // Count remaining direct files once MAX_FILES_SCAN is reached without reading bytes
                if (outFiles.length() >= MAX_FILES_SCAN) {
                    if (isWorkspace || supportedDoc) {
                        stats.fileLimitReached = true;
                        stats.skippedByLimit++;
                    } else {
                        stats.ignoredNonDocs++;
                    }
                    continue;
                }

                Uri docUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, docId);

                if (isWorkspace) {
                    relativePathToUri.put(name, docUri);
                    JSONObject item = new JSONObject();
                    item.put("path", name);
                    item.put("name", name);
                    item.put("size", size);
                    item.put("lastModified", lastMod);
                    item.put("supported", supportedDoc && size <= MAX_FILE_BYTES);

                    if (!supportedDoc || size > MAX_FILE_BYTES) {
                        if (size > MAX_FILE_BYTES) {
                            stats.skippedBySize++;
                        }
                        item.put("lazy", false);
                        item.put("encoding", "utf8");
                        item.put("content", "");
                        outFiles.put(item);
                        continue;
                    }

                    // Preload small plain-text files for instant search/preview; lazy-load large/office files on tap
                    if (!isBinaryOfficeDoc(name) && size > 0 && size <= MAX_INLINE_WORKSPACE_FILE
                            && (preloadedBytes + size) <= MAX_INLINE_TOTAL) {
                        try (InputStream in = cr.openInputStream(docUri)) {
                            if (in != null) {
                                byte[] bytes = readAllBytesCapped(in, MAX_INLINE_WORKSPACE_FILE);
                                preloadedBytes += bytes.length;
                                item.put("lazy", false);
                                item.put("size", bytes.length);
                                item.put("encoding", "utf8");
                                item.put("content", new String(bytes, StandardCharsets.UTF_8));
                                outFiles.put(item);
                                continue;
                            }
                        } catch (Exception ignored) {
                        }
                    }

                    item.put("lazy", true);
                    item.put("encoding", "utf8");
                    item.put("content", "");
                    outFiles.put(item);
                    continue;
                }

                // Knowledge indexing mode: classify unsupported non-documents with actionable reasons, index supported documents
                if (!supportedDoc) {
                    stats.ignoredNonDocs++;
                    if (stats.ignoredNonDocs <= 25) {
                        skipped.add(name + ": unsupported format");
                    }
                    continue;
                }
                if (size > MAX_FILE_BYTES) {
                    stats.skippedBySize++;
                    skipped.add(name + ": exceeds 16 MB limit");
                    continue;
                }

                long estimatedPayload = isBinaryOfficeDoc(name) ? ((size * 4L) / 3L) + 256L : size + 256L;
                if (stats.payloadBytes + estimatedPayload > MAX_KNOWLEDGE_PAYLOAD_BYTES) {
                    stats.payloadLimitReached = true;
                    stats.skippedByPayloadCap++;
                    skipped.add(name + ": skipped to stay within 24 MB safe payload limit");
                    continue;
                }

                try (InputStream in = cr.openInputStream(docUri)) {
                    if (in == null) continue;
                    byte[] bytes = readAllBytesCapped(in, (int) MAX_FILE_BYTES);
                    String encodedContent;
                    String encoding;
                    if (isBinaryOfficeDoc(name)) {
                        encoding = "base64";
                        encodedContent = Base64.encodeToString(bytes, Base64.NO_WRAP);
                    } else {
                        encoding = "utf8";
                        encodedContent = new String(bytes, StandardCharsets.UTF_8);
                    }
                    if (stats.payloadBytes + encodedContent.length() > MAX_KNOWLEDGE_PAYLOAD_BYTES) {
                        stats.payloadLimitReached = true;
                        stats.skippedByPayloadCap++;
                        skipped.add(name + ": skipped to stay within 24 MB safe payload limit");
                        continue;
                    }
                    stats.payloadBytes += encodedContent.length();

                    JSONObject item = new JSONObject();
                    item.put("path", name);
                    item.put("name", name);
                    item.put("size", bytes.length);
                    item.put("lastModified", lastMod);
                    item.put("supported", true);
                    item.put("encoding", encoding);
                    item.put("content", encodedContent);
                    outFiles.put(item);
                } catch (Exception e) {
                    if (e.getMessage() != null && e.getMessage().contains("size limit")) {
                        stats.skippedBySize++;
                    }
                    skipped.add(name + ": " + e.getMessage());
                }
            }
        } catch (Exception e) {
            skipped.add("Folder read error: " + e.getMessage());
        }
        stats.processedFiles = outFiles.length();
        return stats;
    }

    private static boolean isPlainTextMime(String mime) {
        if (mime == null) return false;
        String m = mime.toLowerCase();
        return m.startsWith("text/")
                || "application/json".equals(m)
                || "application/xml".equals(m)
                || "application/javascript".equals(m);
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
        return lower.endsWith(".pdf")
                || lower.endsWith(".docx")
                || lower.endsWith(".xlsx")
                || lower.endsWith(".pptx");
    }

    private static boolean isSupportedDocument(String name) {
        String lower = name.toLowerCase();
        if (isBinaryOfficeDoc(lower)) return true;
        String[] exts = {
                ".txt", ".md", ".markdown", ".log", ".json", ".yaml", ".yml", ".xml",
                ".html", ".htm", ".svg", ".css", ".scss", ".js", ".mjs", ".jsx", ".ts", ".tsx",
                ".py", ".java", ".kt", ".kts", ".swift", ".c", ".h", ".cpp", ".hpp", ".cs",
                ".rs", ".go", ".rb", ".php", ".sh", ".bash", ".bat", ".ps1", ".sql", ".csv", ".tsv",
                ".ini", ".toml", ".conf", ".cfg", ".env", ".gradle", ".properties",
                ".rtf", ".tex", ".rst", ".dart", ".lua", ".r", ".vue", ".svelte", ".scala", ".pl"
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

        if (cleanPath.startsWith("api/")) {
            byte[] body = "{\"error\":\"Offline native APK mode\"}".getBytes(StandardCharsets.UTF_8);
            return new WebResourceResponse(
                    "application/json",
                    "UTF-8",
                    404,
                    "Not Found",
                    Collections.singletonMap("Cache-Control", "no-store"),
                    new ByteArrayInputStream(body));
        }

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
        String encoding = isTextAssetMime(mime) ? "UTF-8" : null;
        Map<String, String> headers = new HashMap<>();
        headers.put("Access-Control-Allow-Origin", "https://" + APP_HOST);
        headers.put("X-Content-Type-Options", "nosniff");
        boolean noCache = cleanPath.endsWith(".html")
                || cleanPath.endsWith(".webmanifest")
                || "sw.js".equals(cleanPath)
                || "registerSW.js".equals(cleanPath);
        headers.put("Cache-Control", noCache ? "no-cache" : "public, max-age=31536000, immutable");

        return new WebResourceResponse(mime, encoding, 200, "OK", headers, stream);
    }

    private static boolean isTextAssetMime(String mime) {
        return mime.startsWith("text/")
                || "application/javascript".equals(mime)
                || "application/json".equals(mime)
                || "application/manifest+json".equals(mime)
                || "image/svg+xml".equals(mime);
    }

    private InputStream openAssetOrNull(String path) {
        try {
            return getAssets().open(path);
        } catch (IOException e) {
            return null;
        }
    }

    private String guessMimeType(String path) {
        String p = path.toLowerCase(Locale.ROOT);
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
        if (requestCode == SAVE_FILE_REQ) {
            String toWrite = pendingExportContent;
            pendingExportContent = null;
            if (resultCode == RESULT_OK && data != null && data.getData() != null && toWrite != null) {
                Uri destUri = data.getData();
                new Thread(() -> {
                    try (OutputStream out = getContentResolver().openOutputStream(destUri, "wt")) {
                        if (out != null) {
                            out.write(toWrite.getBytes(StandardCharsets.UTF_8));
                            out.flush();
                        }
                    } catch (Exception ignored) {
                    }
                }).start();
            }
            return;
        }

        if (requestCode == FOLDER_PICKER_REQ) {
            final String purpose = pendingFolderPurpose;
            if (resultCode == RESULT_OK && data != null && data.getData() != null) {
                final Uri treeUri = data.getData();
                new Thread(() -> scanAndDeliverFolder(treeUri, purpose, true, null)).start();
            } else {
                emitFolderCancelled(purpose);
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
    protected void onResume() {
        super.onResume();
        if (webView != null) {
            webView.onResume();
            synchronized (folderLock) {
                if (!pendingFolderQueue.isEmpty()) {
                    webView.evaluateJavascript(
                            "window.__kittaOnFolderReady && window.__kittaOnFolderReady();",
                            null);
                }
            }
        }
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
            return;
        }
        if (exitConfirmDialog != null && exitConfirmDialog.isShowing()) {
            return;
        }
        exitConfirmDialog = new AlertDialog.Builder(this)
                .setTitle("Close Kitta Mobile AI?")
                .setMessage("Are you sure you want to exit the app?")
                .setPositiveButton("Close app", (dialog, which) -> {
                    dialog.dismiss();
                    finish();
                })
                .setNegativeButton("Cancel", (dialog, which) -> dialog.dismiss())
                .setOnDismissListener(dialog -> exitConfirmDialog = null)
                .create();
        exitConfirmDialog.show();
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
        if (exitConfirmDialog != null) {
            exitConfirmDialog.dismiss();
            exitConfirmDialog = null;
        }
        if (webView != null) {
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }
}
