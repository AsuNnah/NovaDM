'use strict';
// What to download for a video, sound or file the page played: a DASH manifest, an HLS stream (one playlist, or
// picture and sound in separate playlists), or a plain file. Moved out of main.js (TD-010); main.js adds the tab.
const { specFromUrl } = require('../add-flow');
const { headersFor } = require('../net');

/**
 * item: the detected media (registry); view: its listed form (names per variant); variantUrl: the quality picked
 * (the first one when none). convertTs: the "convert .ts to .mp4" setting.
 */
function downloadSpec(item, view, variantUrl, { convertTs = true } = {}) {
  if (/^magnet:/i.test(item.url)) return specFromUrl(item.url, { pageUrl: item.pageUrl }); // from a site extension
  const chosen = (item.variants || []).find((v) => v.url === variantUrl) || (item.variants || [])[0];
  const name = (view && (chosen ? (view.variants || []).find((v) => v.url === chosen.url) : view)?.name) || view?.name;
  const res = chosen && chosen.resolution;
  const dims = { width: res ? res.width : 0, height: res ? res.height : 0 };
  if (item.kind === 'dash') {
    return {
      kind: 'dash', name, playlistUrl: item.url, headers: item.headers, pageUrl: item.pageUrl,
      size: (chosen && chosen.sizeEstimate) || item.sizeEstimate, category: 'video',
      meta: { duration: item.duration || 0, ...dims, videoId: chosen ? chosen.repId : '' },
    };
  }
  if (item.kind === 'hls' && chosen && chosen.audioSeparate) {
    // Picture and sound are separate playlists: the master is needed to find both.
    return {
      kind: 'hls', separateAudio: true, name, playlistUrl: item.url, headers: item.headers, pageUrl: item.pageUrl,
      size: chosen.sizeEstimate || item.sizeEstimate, category: 'video', convertTs: true,
      meta: { duration: chosen.duration || item.duration || 0, ...dims },
    };
  }
  if (item.kind === 'hls') {
    return { // the playlist names the chosen address, which may be on another site
      kind: 'hls', name, playlistUrl: chosen ? chosen.url : item.url, mirrors: item.mirrors,
      headers: chosen ? headersFor(item.headers || {}, item.url, chosen.url) : item.headers, pageUrl: item.pageUrl, size: (chosen && chosen.sizeEstimate) || item.sizeEstimate,
      convertTs, category: 'video',
      meta: { duration: (chosen && chosen.duration) || item.duration || 0, ...dims },
    };
  }
  return {
    kind: 'http', name, url: item.url, sources: [item.url], mirrors: item.mirrors,
    headers: item.headers, pageUrl: item.pageUrl, size: item.size,
    mime: item.mime, category: item.kind === 'audio' ? 'music' : item.kind === 'subtitle' ? 'documents' : item.kind === 'file' ? undefined : 'video',
  };
}

module.exports = { downloadSpec };
