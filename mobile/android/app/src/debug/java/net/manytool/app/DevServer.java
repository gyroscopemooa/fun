package net.manytool.app;

import java.net.URI;

/**
 * Debug builds load the host development server through the Android emulator bridge.
 * Release builds always stay on the public origin.
 */
public final class DevServer {
    public static final String ORIGIN = BuildConfig.DEBUG_PRODUCTION_LOGIN ? null : "http://10.0.2.2:4310";
    public static boolean isDevUrl(String value) {
        if (ORIGIN == null) return false;
        try {
            URI u = URI.create(value);
            return "http".equalsIgnoreCase(u.getScheme()) && "10.0.2.2".equals(u.getHost()) && u.getPort() == 4310 && u.getRawUserInfo() == null;
        } catch (RuntimeException e) { return false; }
    }
    public static boolean isDevOrigin(String value) { return isDevUrl(value); }
    private DevServer() {}
}
