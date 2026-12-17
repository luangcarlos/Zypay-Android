# O WebView chama apenas callbacks de classes do framework; não há @JavascriptInterface.
# Remove chamadas de log em builds de produção.
-assumenosideeffects class android.util.Log {
    public static int v(...);
    public static int d(...);
    public static int i(...);
}
