// Injected into the isolated world of the active top frame. No outside bindings.
export async function saveVideo() {
  const videos = [...document.querySelectorAll('video')].filter(v =>
    v.currentSrc && !v.ended && v.getClientRects().length);
  const playing = videos.filter(v => !v.paused);
  const targets = playing.length ? playing : videos;
  if (!targets.length) return '페이지에서 먼저 영상을 재생하세요. 외부 삽입 플레이어는 지원하지 않습니다.';
  if (targets.length !== 1) return '저장할 영상 하나만 재생하고 나머지는 일시정지하세요.';
  const [video] = targets;
  const url = new URL(video.currentSrc);
  if (video.mediaKeys || video.srcObject || video.controlsList?.contains('nodownload') ||
      location.protocol !== 'https:' || !['https:', 'blob:'].includes(url.protocol) ||
      url.username || url.password || /\.(m3u8|mpd)$/i.test(url.pathname)) {
    return '저장이 제한된 영상 또는 지원하지 않는 스트리밍 방식입니다.';
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 300000);
  const limit = 300 * 1024 * 1024;
  const tooLarge = '300MB를 초과하는 영상은 저장할 수 없습니다.';
  try {
    const response = await fetch(url.href, {
      credentials: 'same-origin', redirect: 'error', cache: 'no-store',
      signal: controller.signal
    });
    if (response.status !== 200 || !response.body) return '원본 파일을 열 수 없습니다. 로그인 상태와 저장 권한을 확인하세요.';
    const mime = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
    const ext = new Map([['video/mp4','mp4'], ['video/webm','webm'],
      ['video/quicktime','mov'], ['video/x-m4v','m4v']]).get(mime);
    if (!ext) return '일반 영상 파일이 아닙니다. 로그인 상태와 영상 형식을 확인하세요.';
    if (Number(response.headers.get('content-length')) > limit) return tooLarge;
    const reader = response.body.getReader();
    const chunks = [];
    let size = 0;
    while (true) {
      const {value, done} = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) return tooLarge;
      chunks.push(value);
    }
    if (!size || video.mediaKeys || video.currentSrc !== url.href) return '영상이 변경되었거나 비어 있습니다. 다시 시도하세요.';
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob(chunks, {type: mime}));
    link.download = 'manytool-' + Date.now() + '.' + ext;
    setTimeout(() => URL.revokeObjectURL(link.href), 60000);
    link.click();
    return '저장을 요청했습니다. 브라우저 다운로드 목록을 확인하세요.';
  } catch {
    return controller.signal.aborted ? '시간이 초과되었습니다. 다시 시도하세요.' :
      '사이트가 파일 읽기를 제한하거나 분할 스트리밍을 사용합니다. 원본 사이트의 저장 기능을 확인하세요.';
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}
