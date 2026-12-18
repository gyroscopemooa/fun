// Google Play edition: these capabilities are unavailable to every Android app
// user (including older releases). Normal desktop/mobile browsers are unaffected.
export const playVideoWebOnly = Object.freeze(['youtube-downloader', 'youtube-shorts-downloader']);
export const isPlayApp = (userAgent = '') => /ManytoolAndroid/i.test(userAgent);
export function isPlayVideoWebOnlyPath(path) {
  try {
    const pathname = decodeURIComponent(new URL(path, 'https://manytool.net').pathname).toLowerCase();
    return pathname.split('/').some(segment => playVideoWebOnly.includes(segment.replace(/\.html$/, '')));
  } catch { return false; }
}
export function isYouTubeHost(host) {
  const domain = host.toLowerCase().replace(/\.+$/, '');
  return ['youtube.com', 'youtu.be', 'googlevideo.com', 'youtube-nocookie.com', 'ytimg.com'].some(suffix =>
    domain === suffix || domain.endsWith('.' + suffix));
}
export function isPlayVideoPayloadForbidden(payload) {
  if (['youtube','youtube-shorts'].includes(payload.platform.toLowerCase())) return true;
  try { return isYouTubeHost(new URL(payload.url).hostname); } catch { return false; }
}
