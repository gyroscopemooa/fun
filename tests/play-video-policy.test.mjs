import test from 'node:test';
import assert from 'node:assert/strict';
import { isPlayApp, isPlayVideoWebOnlyPath, isPlayVideoPayloadForbidden } from '../shared/play-video-policy.js';
import { onRequest } from '../functions/_middleware.js';

const ua = 'Mozilla/5.0 (Linux; Android 16; wv) ManytoolAndroidDev/0.1';
const mobile = 'Mozilla/5.0 (Linux; Android 16) Chrome/140.0 Mobile Safari/537.36';
test('native app identity does not match desktop or mobile web browsers', () => {
  assert.equal(isPlayApp(ua), true);
  assert.equal(isPlayApp(mobile), false);
  assert.equal(isPlayApp('Mozilla/5.0 Chrome/140.0'), false);
});
test('all direct and localized YouTube routes restricted; other tools retained', () => {
  for (const path of ['/youtube-downloader/', '/en/youtube-shorts-downloader?q=abc', '/ja/%79outube-downloader.html', '/youtube-downloader/index.html']) {
    assert.equal(isPlayVideoWebOnlyPath(path), true, path);
  }
  for (const path of ['/', '/youtube-thumbnail/', '/video-download-tools/', '/instagram-video-downloader/']) {
    assert.equal(isPlayVideoWebOnlyPath(path), false, path);
  }
});
test('app rejects YouTube jobs and direct media domains, not other authorized sources', () => {
  for (const [platform,url] of [
    ['youtube','https://example.com/video.mp4'],
    ['youtube-shorts','https://example.com/video.mp4'],
    ['direct','https://x.googlevideo.com/video.mp4'],
    ['direct','https://youtu.be./video.mp4'],
    ['tiktok','https://www.youtube.com/watch?v=abcdef']
  ]) assert.equal(isPlayVideoPayloadForbidden({platform,url}), true);
  assert.equal(isPlayVideoPayloadForbidden({platform:'direct',url:'https://youtube.com.example.org/own.mp4'}), false);
  assert.equal(isPlayVideoPayloadForbidden({platform:'instagram',url:'https://www.instagram.com/p/abc/'}), false);
});
test('app direct route is denied before static asset lookup; mobile web is unchanged', async () => {
  for (const path of ['/youtube-downloader/', '/en/youtube-shorts-downloader/']) {
    const blocked = await onRequest({request:new Request('https://manytool.net'+path,{headers:{'User-Agent':ua}}),next(){throw Error('must not serve app route');}});
    assert.equal(blocked.status,403);
    assert.match(blocked.headers.get('Cache-Control'),/no-store/);
    const web = await onRequest({request:new Request('https://manytool.net'+path,{headers:{'User-Agent':mobile}}),next:()=>new Response('original',{headers:{'Content-Type':'text/html'}})});
    assert.equal(web.status,200);
    assert.equal(await web.text(),'original');
  }
});
