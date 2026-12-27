'use strict';
// Picture-in-picture (1.11.0): the tab's main video in Chromium's own small window that stays on top. One at a time
// (Chromium's rule); asked again, it closes. The main frame first, then embedded players (frames), as a person would look.

// Runs in the page, as a click (user gesture): the largest playing video, else the largest one that has a picture.
const IN_PAGE = `(async () => {
  if (document.pictureInPictureElement) { await document.exitPictureInPicture(); return 'closed'; }
  const area = (v) => v.clientWidth * v.clientHeight;
  const vids = [...document.querySelectorAll('video')].filter((v) => v.readyState > 0 && v.videoWidth > 0)
    .sort((a, b) => (Number(!b.paused) - Number(!a.paused)) || area(b) - area(a));
  if (!vids.length) return 'none';
  if (vids[0].disablePictureInPicture || !document.pictureInPictureEnabled) return 'refused';
  try { await vids[0].requestPictureInPicture(); return 'open'; } catch { return 'refused'; }
})()`;

/** -> 'open' | 'closed' | 'refused' (the site turned it off) | 'none' (no video with a picture yet). */
async function togglePictureInPicture(wc) {
  const main = wc.mainFrame;
  let answer = 'none';
  for (const frame of [main, ...main.framesInSubtree.filter((f) => f !== main)]) {
    const r = await frame.executeJavaScript(IN_PAGE, true).catch(() => 'none');
    if (r === 'closed' || r === 'open') return r;
    if (r === 'refused') answer = r;
  }
  return answer;
}

module.exports = { togglePictureInPicture };
