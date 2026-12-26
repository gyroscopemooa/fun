import { saveVideo } from './save.mjs';

const button = document.querySelector('button');
const status = document.querySelector('[role=status]');
button.onclick = async () => {
  button.disabled = true;
  status.textContent = '영상을 준비하고 있습니다. 이 창을 열어두세요.';
  try {
    const [tab] = await chrome.tabs.query({active: true, currentWindow: true});
    if (!tab?.url?.startsWith('https://')) throw Error();
    const [frame] = await chrome.scripting.executeScript({
      target: {tabId: tab.id}, func: saveVideo
    });
    if (!frame?.result) throw Error();
    status.textContent = frame.result;
  } catch {
    status.textContent = '일반 HTTPS 페이지에서 영상을 재생하고 다시 시도하세요.';
  } finally {
    button.disabled = false;
  }
};
