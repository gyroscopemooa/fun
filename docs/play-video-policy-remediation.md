# Google Play video policy remediation

The Android edition no longer offers YouTube video or Shorts downloading.
Every release with the app user agent receives the same limited catalog: the
server removes the home, search, and related-tool cards and refuses direct and
localized routes. The native shell independently refuses the routes, and the
video API rejects YouTube requests, direct video links to YouTube media hosts,
and web-created job results in the app. There is no link from the Android app
to these web-only download tools and no review-only switch.

Desktop and standalone mobile browsers retain the existing video-tool catalog.
Other video tools and ordinary image/video-file conversion are not removed
from the app by this change. This does not certify other providers' terms or
the standalone web service's compliance with YouTube terms; independently
review all provider permissions and remove unsupported features as needed.

Deploy the Cloudflare Pages site and the video Worker/container from main.
Verify home/search/related cards and direct routes with Android app UA and
normal mobile/desktop UAs. Verify the API rejects a simulated app YouTube
request without creating a job. Build and sign version code 7 (or increment
above the highest version already uploaded), test the installed app, then
submit it again in Play Console. Do not resubmit before production is verified.
