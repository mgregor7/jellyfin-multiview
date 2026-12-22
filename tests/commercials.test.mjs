import test from 'node:test';
import assert from 'node:assert/strict';
import { activeBreak, BreakAudio, playbackTime, routeAudio } from '../web/src/commercials.js';

test('match playback clock, including delayed playback and seek boundaries', () => {
  const data = { edge: 15000, breaks: [{ start: 4000, end: 10000 }] };
  for (const t of [NaN, 3999, 10000, 15001]) assert.equal(activeBreak(data, t), null);
  const tile = { video: { currentTime: 1 } };
  assert.ok(Number.isNaN(playbackTime(tile)));
  tile.player = { hls: { playingDate: new Date(4000) } };
  assert.equal(activeBreak(data, playbackTime(tile)), 4000);
  tile.anchor = 8000;
  assert.equal(playbackTime(tile), 9000);
  tile.video.currentTime = 3;
  assert.equal(activeBreak(data, playbackTime(tile)), null);
});

test('manual mute, switching panes and overriding an ad retain ownership', () => {
  const audio = new BreakAudio(), video = { muted: true, volume: .4 };
  audio.apply(video, 1); audio.apply(video, null);
  assert.equal(video.muted, true);
  video.muted = false;
  audio.apply(video, 1);
  assert.equal(video.muted, true);
  audio.manual(false);
  audio.apply(video, null);
  assert.equal(video.muted, true);
  video.muted = false;
  audio.manual(true, 1);
  audio.apply(video, 1);
  assert.equal(video.muted, false);
  audio.apply(video, 2);
  assert.equal(video.muted, true);
  audio.apply(video, null);
  assert.deepEqual(video, { muted: false, volume: .4 });
});

function pane(muted = true, marked = true) {
  return {
    video: { muted, volume: .6, readyState: 4, currentTime: 1 },
    anchor: 1000, markerExpiry: Infinity, markerData: { edge: 10000, breaks: marked ? [{start:3000,end:4000}] : [] },
    breakAudio: new BreakAudio(), breakBadge: {}, breakStart: null
  };
}

test('prefer synced games, then starred panes, rotate, silence and return without volume changes', () => {
  const home = pane(false), unknown = pane(true, false), a = pane(), b = pane();
  const tiles = [home, unknown, a, b];
  let alt;
  function check(main, expected) {
    alt = routeAudio(tiles, main, alt, true);
    assert.deepEqual(tiles.map(t => !t.video.muted), tiles.map(t => t === expected));
    assert.ok(tiles.every(t => t.video.volume === .6));
  }
  home.breakStart = 1;
  check(unknown, a);
  check(b, b);
  b.breakStart = 2;
  check(b, a);
  a.breakStart = 3;
  check(b, unknown);
  unknown.markerExpiry = 0;
  check(b, null);
  b.breakStart = null;
  check(b, b);
  home.breakStart = null;
  check(b, home);
});

test('skip paused, stalled, ended, unsynced or unsupported panes and honor a manual override', () => {
  const home = pane(false), alt = pane();
  home.breakStart = 1;
  for (const props of [{paused:true},{readyState:2},{ended:true},{volume:0},{error:{}},{seeking:true}]) {
    const bad = pane();
    Object.assign(bad.video, props);
    assert.equal(routeAudio([home,bad], bad, null, true), null);
  }
  const unsupported = pane(), unsynced = pane();
  unsupported.markerData = null;
  unsynced.anchor = null;
  assert.equal(routeAudio([home,unsupported,unsynced], unsupported, null, true), null);
  assert.equal(routeAudio([home,alt], home, null, true), alt);
  home.video.muted = false;
  assert.equal(routeAudio([home,alt], home, alt, true), null);
  assert.equal(alt.video.muted, true);
  assert.equal(home.video.muted, false);
});
