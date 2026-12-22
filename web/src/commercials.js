// Keep manual audio selection independent of temporary commercial muting.
export class BreakAudio {
  apply(video, start) {
    if (this.owned && !video.muted) {
      this.override = this.owned;
      this.owned = null;
    }
    if (this.owned && this.owned !== start) {
      video.muted = false;
      this.owned = null;
    }
    if (start && start !== this.override && !video.muted) {
      video.muted = true;
      this.owned = start;
    }
  }
  manual(selected, start) {
    this.owned = null;
    this.override = selected ? start : null;
  }
}

export function playbackTime(tile) {
  const { video } = tile;
  if (video.ended || video.seeking || tile.restarting) return NaN;
  if (Number.isFinite(tile.anchor)) return tile.anchor + video.currentTime * 1000;
  const hlsDate = tile.player?.hls?.playingDate?.getTime();
  if (Number.isFinite(hlsDate)) return hlsDate;
  return video.getStartDate?.()?.getTime() + video.currentTime * 1000;
}

export function activeBreak(data, time) {
  if (!Number.isFinite(time) || !Number.isFinite(data?.edge) || time > data.edge) return null;
  return data.breaks.find(b => Number.isFinite(b.start) && Number.isFinite(b.end) &&
    b.end - b.start <= 300000 && b.start <= time && time < b.end)?.start ?? null;
}

export function resetMarkers(tile) {
  tile.markerRequest?.abort();
  tile.markerRequest = null;
  tile.markerData = null;
  tile.anchor = null;
  tile.nextMarkerPoll = 0;
  tile.breakAudio.apply(tile.video, null);
  tile.breakAudio.manual(false);
  tile.breakStart = null;
  tile.breakBadge.hidden = tile.syncBreak.hidden = true;
}

async function poll(tile, api, now) {
  const abort = new AbortController();
  tile.markerRequest = abort;
  tile.nextMarkerPoll = now + 5000;
  const timeout = setTimeout(() => abort.abort(), 8000);
  try {
    const data = await api.request('Multiview/Commercials/' + encodeURIComponent(tile.item.Id), { signal: abort.signal });
    if (abort.signal.aborted || !Array.isArray(data?.breaks)) return;
    tile.markerData = data;
    tile.markerExpiry = performance.now() + 15000;
  } catch (error) {
    if (!abort.signal.aborted && error.message?.includes('(404)')) {
      tile.markerData = null;
      tile.anchor = null;
      tile.nextMarkerPoll = now + 60000;
    }
  } finally {
    clearTimeout(timeout);
    if (tile.markerRequest === abort) tile.markerRequest = null;
  }
}

export function updateMarkers(tile, api) {
  if (!tile.item?.Id || tile.restarting) return;
  const now = performance.now();
  if (!tile.markerRequest && now >= (tile.nextMarkerPoll || 0)) void poll(tile, api, now);
  const data = now < tile.markerExpiry ? tile.markerData : null;
  const time = playbackTime(tile);
  tile.breakStart = activeBreak(data, time);

  const latest = data?.breaks.at(-1);
  tile.syncStart = latest && data.edge >= latest.start && data.edge - latest.start < 300000
    ? latest.start : null;
  tile.syncBreak.hidden = !tile.syncStart || Number.isFinite(time);
  tile.breakBadge.hidden = !tile.breakStart;

}

// Only the manually selected pane owns a temporary mute. A borrowed
// pane must never acquire its own pending return when it enters a break.
export function routeAudio(tiles, main, alternate, enabled) {
  const source = tiles.find(t => t.breakAudio.owned) ||
    tiles.find(t => t !== alternate && !t.video.muted);
  let next = null;
  const now = performance.now();
  if (enabled && !(source?.breakAudio.owned && !source.video.muted) && source?.breakStart && source.breakAudio.override !== source.breakStart &&
      !source.video.paused && !source.video.ended && source.video.volume > 0) {
    let best = -1;
    for (const tile of tiles) {
      const { video, markerData: data } = tile;
      if (tile === source || tile.breakStart || tile.restarting || video.paused || video.ended ||
          video.error || video.seeking || video.readyState < 3 || !video.volume ||
          !(now < tile.markerExpiry) || !Number.isFinite(data?.edge)) continue;
      // A markerless live feed is a last resort. Never guess the position
      // of a feed with known breaks and a missing broadcast clock.
      const marked = data.breaks.length > 0;
      const time = playbackTime(tile);
      if (marked && (!Number.isFinite(time) || time > data.edge)) continue;
      const rank = (marked ? 4 : 0) + (tile === main ? 2 : 0) + (tile === alternate ? 1 : 0);
      if (rank > best) { best = rank; next = tile; }
    }
  }
  if (alternate && alternate !== next) alternate.video.muted = true;
  if (source) source.breakAudio.apply(source.video, source.breakStart);
  if (next && source?.breakAudio.owned) next.video.muted = false;
  else next = null;
  for (const tile of tiles) {
    if (tile.breakStart) tile.breakBadge.textContent = tile.breakAudio.owned ? 'Ad · muted' : 'Ad';
  }
  return next;
}
