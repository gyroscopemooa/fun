package net.manytool.app;

/** Production keeps purchase entry points closed until Play billing is ready. */
public final class AppFeatures {
    public static final boolean PLAY_CREDITS_ENTRY_ENABLED = BuildConfig.PLAY_BILLING_TEST;
    public static final boolean ALLOW_LOCAL_CREDIT_API = false;
    public static final boolean SHOW_CREDIT_PREVIEW = false;
    private AppFeatures() {}
}
