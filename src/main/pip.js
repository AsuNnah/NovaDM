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

// Asked first, without a click: no click for a frame without a video (an ad frame could use it for a pop-up).
const PROBE = `document.pictureInPictureElement ? 'pip' : [...document.querySelectorAll('video')].some((v) => v.readyState > 0 && v.videoWidth > 0) ? 'video' : ''`;

/** -> 'open' | 'closed' | 'refused' (the site turned it off) | 'none' (no video with a picture yet). frame: the one
 * right-clicked, if any. Already open somewhere: it closes. */
async function togglePictureInPicture(wc, frame = null) {
  const main = wc.mainFrame;
  const frames = [main, ...main.framesInSubtree.filter((f) => f !== main)];
  const seen = await Promise.all(frames.map((f) => f.executeJavaScript(PROBE).catch(() => '')));
  const open = frames[seen.indexOf('pip')];
  const target = open || frame || frames[seen.indexOf('video')];
  if (!target) return 'none';
  const r = await target.executeJavaScript(IN_PAGE, true).catch(() => 'none');
  return ['open', 'closed', 'refused'].includes(r) ? r : 'none';
}

module.exports = { togglePictureInPicture };
