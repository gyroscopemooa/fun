package net.manytool.app;

/** Debug builds use the Node API running on the development host. */
public final class CreditServer {
    public static final String ORIGIN = BuildConfig.DEBUG_PRODUCTION_LOGIN
        ? "https://api.manytool.net" : "http://10.0.2.2:8787";
    private CreditServer() {}
}
