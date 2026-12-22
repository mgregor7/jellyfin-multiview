import { test, expect } from '@playwright/test';

let media;
test.beforeAll(async ({ browser }) => {
  const page = await browser.newPage();
  await page.goto('http://127.0.0.1:4173');
  const bytes = await page.evaluate(async () => {
    const stream = document.querySelector('video').srcObject;
    const recorder = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp8' });
    const chunks = [];
    recorder.ondataavailable = event => chunks.push(event.data);
    const done = new Promise(resolve => { recorder.onstop = resolve; });
    recorder.start();
    await new Promise(resolve => setTimeout(resolve, 1800));
    recorder.stop(); await done;
    return Array.from(new Uint8Array(await new Blob(chunks).arrayBuffer()));
  });
  media = Buffer.from(bytes);
  await page.close();
});

async function fixture(page, { delay = 0 } = {}) {
  const requests = [];
  await page.route('**/jellyfin/**', async route => {
    const request = route.request(), url = new URL(request.url());
    requests.push({ path: url.pathname, method: request.method(), body: request.postDataJSON(), query: Object.fromEntries(url.searchParams) });
    if (url.pathname.includes('/Images/')) {
      await route.fulfill({ status: 200, contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 9"><rect width="16" height="9" fill="#35627a"/></svg>' });
      return;
    }
    if (url.pathname.includes('/stream.')) {
      await route.fulfill({ status: 200, contentType: 'video/webm', body: media });
      return;
    }
    let body = {};
    if (url.pathname.endsWith('/Items')) {
      body = url.searchParams.has('ParentId') || url.searchParams.has('SearchTerm') ? {
        Items: Array.from({ length: 10 }, (_, i) => ({ Id: `sport-${i}`, Name: `Sport ${i}`, Type: i % 2 ? 'Episode' : 'Video', MediaType: 'Video', ProductionYear: 2026, ImageTags: { Primary: `image-${i}` } })), TotalRecordCount: 10
      } : { Items: [{ Id: 'sports', Name: 'Sports', IsFolder: true, ImageTags: { Primary: 'sports-image' } }], TotalRecordCount: 1 };
    } else if (url.pathname.endsWith('/PlaybackInfo')) {
      if (delay) await new Promise(resolve => setTimeout(resolve, delay));
      body = { PlaySessionId: `session-${requests.length}`, MediaSources: [{ Id: 'source', Container: 'mp4', SupportsDirectPlay: true, LiveStreamId: `live-${requests.length}` }] };
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  });
  await page.goto('http://127.0.0.1:4173');
  await expect(page.getByRole('button', { name: '▦ Multiview' })).toBeVisible();
  await page.evaluate(() => { window.playbackEvents = []; window.initialParent = original.parentNode; window.initialSource = original.srcObject; });
  return requests;
}
async function add(page, index) {
  await page.getByRole('button', { name: '+ Add stream' }).click();
  const sports = page.getByRole('button', { name: '▸ Sports' });
  const stream = page.getByRole('button', { name: `+ Sport ${index}`, exact: true });
  await expect(sports.or(stream)).toBeVisible();
  if (await sports.isVisible()) await sports.click();
  await stream.click();
  await expect(page.locator('.mv-sidebar')).toHaveCount(0);
  await page.locator('.mv-video').evaluateAll(videos => videos.forEach(video => { video.loop = true; }));
}

test('original keeps playing through entry, browsing, geometry changes and exit', async ({ page }) => {
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await fixture(page);
  const before = await page.evaluate(() => original.currentTime);
  await page.getByRole('button', { name: '▦ Multiview' }).click();
  await page.getByRole('button', { name: '+ Add stream' }).click();
  await expect(page.locator('.mv-sidebar')).toBeVisible();
  await page.getByRole('button', { name: 'Close library' }).click();
  const handle = page.getByRole('button', { name: 'Move Current stream: use arrow keys' });
  await handle.focus(); await page.keyboard.press('ArrowRight'); await page.keyboard.press('Shift+ArrowDown');
  const resize = await page.locator('.mv-resize').boundingBox();
  await page.mouse.move(resize.x + 5, resize.y + 5); await page.mouse.down();
  await page.mouse.move(resize.x - 120, resize.y - 70); await page.mouse.up();
  await page.getByRole('button', { name: 'Auto layout' }).click();
  await page.getByRole('button', { name: 'Sports (automatic)', exact: true }).click();
  await page.waitForTimeout(300);
  await page.screenshot({ path: 'artifacts/multiview-single.png' });
  await page.getByRole('button', { name: 'Exit multiview' }).click();
  const state = await page.evaluate(() => ({ sameParent: original.parentNode === initialParent, sameSource: original.srcObject === initialSource, paused: original.paused, time: original.currentTime, events: playbackEvents, style: original.getAttribute('style') }));
  expect(state.sameParent).toBe(true); expect(state.sameSource).toBe(true); expect(state.paused).toBe(false);
  expect(state.time).toBeGreaterThan(before); expect(state.events).toEqual([]);
  expect(state.style).toBe('width:100vw;height:100vh'); expect(errors).toEqual([]);
});

test('library selection adds persistent players, arranges 2/3/4 and releases sessions on exit', async ({ page }) => {
  const requests = await fixture(page);
  await page.getByRole('button', { name: '▦ Multiview' }).click();
  for (let i = 0; i < 3; i++) {
    await add(page, i);
    await expect(page.locator('.mv-tile')).toHaveCount(i + 2);
    await expect.poll(() => requests.filter(r => r.path.endsWith('/PlaybackInfo')).length).toBe(i + 1);
    await page.waitForTimeout(100);
    const rects = await page.locator('.mv-tile').evaluateAll(nodes => nodes.map(n => ({ top: n.offsetTop, left: n.offsetLeft, width: n.offsetWidth, height: n.offsetHeight })));
    if (i === 0) { expect(rects[0].left).toBe(rects[1].left); expect(rects[1].top).toBeGreaterThan(rects[0].top); }
    if (i === 1) { expect(rects[0].top).toBe(rects[1].top); expect(rects[2].height).toBeGreaterThan(rects[0].height); }
    if (i === 2) { expect(rects[0].width).toBe(rects[3].width); expect(rects[2].top).toBe(rects[3].top); }
  }
  await expect.poll(() => requests.filter(r => r.path.endsWith('/Sessions/Playing')).length).toBe(3);
  await page.evaluate(() => { window.addedNodes = [...document.querySelectorAll('.mv-video')]; window.addedSources = addedNodes.map(v => v.src); });
  const framesBefore = await page.locator('.mv-video').evaluateAll(videos => videos.map(v => v.getVideoPlaybackQuality().totalVideoFrames));
  await page.getByRole('button', { name: 'Auto layout' }).click();
  await page.getByRole('button', { name: 'Sports (automatic)', exact: true }).click();
  await page.setViewportSize({ width: 1280, height: 720 });
  expect(await page.evaluate(() => addedNodes.every((v, i) => v === document.querySelectorAll('.mv-video')[i] && v.src === addedSources[i]))).toBe(true);
  await page.waitForTimeout(250);
  const framesAfter = await page.locator('.mv-video').evaluateAll(videos => videos.map(v => v.getVideoPlaybackQuality().totalVideoFrames));
  framesAfter.forEach((value, i) => expect(value).toBeGreaterThan(framesBefore[i]));
  await page.screenshot({ path: 'artifacts/multiview-grid.png' });
  await page.getByRole('button', { name: 'Exit multiview' }).click();
  await expect.poll(() => requests.filter(r => r.path.endsWith('/LiveStreams/Close')).length).toBe(3);
  await expect.poll(() => requests.filter(r => r.method === 'DELETE').length).toBe(3);
  await expect.poll(() => requests.filter(r => r.path.endsWith('/Sessions/Playing/Stopped')).length).toBe(3);
  expect(new Set(requests.filter(r => r.method === 'DELETE').map(r => r.query.DeviceId)).size).toBe(3);
  expect(await page.evaluate(() => playbackEvents)).toEqual([]);
});

test('closing while playback negotiation is in flight cleans up the eventual stream', async ({ page }) => {
  const requests = await fixture(page, { delay: 500 });
  await page.getByRole('button', { name: '▦ Multiview' }).click();
  await add(page, 0);
  await page.getByRole('button', { name: 'Exit multiview' }).click();
  await expect.poll(() => requests.filter(r => r.path.endsWith('/LiveStreams/Close')).length).toBe(1);
  await expect(page.locator('.mv-root')).toHaveCount(0);
});

test('search finds library videos and Escape closes sidebar before multiview', async ({ page }) => {
  await fixture(page);
  await page.getByRole('button', { name: '▦ Multiview' }).click();
  await page.getByRole('button', { name: '+ Add stream' }).click();
  await page.getByRole('searchbox').fill('Sport');
  await expect(page.getByRole('button', { name: '+ Sport 0', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('.mv-sidebar')).toHaveCount(0);
  await expect(page.locator('.mv-root')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(page.locator('.mv-root')).toHaveCount(0);
});

test('library cards show authenticated artwork and Back clears search then moves up a folder', async ({ page }) => {
  const requests = await fixture(page);
  await page.getByRole('button', { name: '▦ Multiview' }).click();
  await page.getByRole('button', { name: '+ Add stream' }).click();
  await expect(page.getByRole('button', { name: 'Back', exact: true })).toBeDisabled();
  await expect(page.locator('.mv-library-image')).toHaveCount(1);
  await page.getByRole('button', { name: '▸ Sports', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Back', exact: true })).toBeEnabled();
  await expect(page.locator('.mv-library-image')).toHaveCount(10);
  const imageSrc = await page.locator('.mv-library-image').first().getAttribute('src');
  expect(imageSrc).toContain('/jellyfin/Items/sport-0/Images/Primary');
  expect(imageSrc).toContain('ApiKey=test-token');
  await page.getByRole('searchbox').fill('Sport');
  await expect(page.getByRole('button', { name: '+ Sport 0', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(page.getByRole('searchbox')).toHaveValue('');
  await expect(page.getByRole('button', { name: '+ Sport 0', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(page.getByRole('button', { name: '▸ Sports', exact: true })).toBeVisible();
  expect(requests.some(request => request.path.includes('/Images/Primary'))).toBe(true);
});

test('audio selection, duplicate rejection and removal preserve other streams', async ({ page }) => {
  const requests = await fixture(page);
  await page.getByRole('button', { name: '▦ Multiview' }).click();
  await add(page, 0);
  await add(page, 1);
  await expect.poll(() => requests.filter(r => r.path.endsWith('/Sessions/Playing')).length).toBe(2);
  const tiles = page.locator('.mv-tile');
  await tiles.nth(1).getByRole('button', { name: 'Listen', exact: true }).click();
  expect(await page.locator('video').evaluateAll(videos => videos.map(v => v.muted))).toEqual([true, false, true]);
  await tiles.nth(2).getByRole('button', { name: 'Listen', exact: true }).click();
  expect(await page.locator('video').evaluateAll(videos => videos.map(v => v.muted))).toEqual([true, true, false]);
  await page.getByRole('button', { name: '+ Add stream' }).click();
  // The browser reopens in the folder containing the most recently added stream.
  await expect(page.getByRole('button', { name: '+ Sport 0', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '+ Sport 0', exact: true }).click();
  await expect(page.locator('.mv-notice')).toHaveText('This stream is already in multiview.');
  await expect(tiles).toHaveCount(3);
  await page.screenshot({ path: 'artifacts/multiview-library.png' });
  await page.getByRole('button', { name: 'Close library' }).click();
  await page.screenshot({ path: 'artifacts/multiview-three.png' });
  await page.getByRole('button', { name: 'Remove Sport 0' }).click();
  await expect.poll(() => requests.filter(r => r.path.endsWith('/Sessions/Playing/Stopped')).length).toBe(1);
  await expect(tiles).toHaveCount(2);
  expect(await page.evaluate(() => original.paused)).toBe(false);
  await page.getByRole('button', { name: 'Exit multiview' }).click();
});

test('failed secondary playback releases resources and leaves the original playing', async ({ page }) => {
  const requests = await fixture(page);
  await page.route('**/jellyfin/Videos/**/stream.*', route => route.fulfill({ status: 503, body: 'Unavailable' }));
  await page.getByRole('button', { name: '▦ Multiview' }).click();
  await add(page, 0);
  await expect.poll(() => requests.filter(r => r.path.endsWith('/LiveStreams/Close')).length).toBe(1);
  await expect(page.locator('.mv-tile').nth(1).locator('.mv-status')).toContainText('Stream failed');
  expect(await page.evaluate(() => ({ paused: original.paused, events: playbackEvents }))).toEqual({ paused: false, events: [] });
  await page.getByRole('button', { name: 'Exit multiview' }).click();
});

test('independent pause/play and bounded seeking leave other players running', async ({ page }) => {
  await fixture(page);
  // Use decoded, seekable video for the original as well as the secondary player.
  await page.evaluate(async bytes => {
    original.srcObject = null;
    const source = new MediaSource();
    original.src = URL.createObjectURL(source);
    original.loop = true;
    await new Promise(resolve => source.addEventListener('sourceopen', resolve, { once: true }));
    const buffer = source.addSourceBuffer('video/webm; codecs="vp8"');
    const appended = new Promise(resolve => buffer.addEventListener('updateend', resolve, { once: true }));
    buffer.appendBuffer(new Uint8Array(bytes));
    await appended;
    source.endOfStream();
    await original.play();
  }, [...media]);
  await page.getByRole('button', { name: '▦ Multiview' }).click();
  await add(page, 0);
  await page.getByRole('button', { name: 'Pause Sport 0', exact: true }).click();
  expect(await page.evaluate(() => original.paused)).toBe(false);
  expect(await page.locator('.mv-video').evaluate(v => v.paused)).toBe(true);
  await page.getByRole('button', { name: 'Play Sport 0', exact: true }).click();
  await page.getByRole('button', { name: 'Pause Current stream', exact: true }).click();
  expect(await page.locator('.mv-video').evaluate(v => v.paused)).toBe(false);
  await page.getByRole('button', { name: 'Rewind Current stream 10 seconds', exact: true }).click();
  expect(await page.evaluate(() => original.currentTime)).toBeLessThan(.1);
  await page.getByRole('button', { name: 'Forward Current stream 10 seconds', exact: true }).click();
  const seek = await page.evaluate(() => ({ time: original.currentTime, end: original.seekable.end(original.seekable.length - 1) }));
  expect(seek.time).toBeLessThanOrEqual(seek.end);
  await page.getByRole('button', { name: 'Play Current stream', exact: true }).click();
  await page.getByRole('slider', { name: 'Volume Sport 0', exact: true }).fill('0.3');
  expect(await page.locator('.mv-video').evaluate(v => v.volume)).toBeCloseTo(.3);
});

test('layout presets, main selection, aspect fit, collapsed toolbar and fullscreen preserve players', async ({ page }) => {
  const requests = await fixture(page);
  await page.getByRole('button', { name: '▦ Multiview' }).click();
  await add(page, 0); await add(page, 1);
  await page.evaluate(() => { window.savedVideos = [...document.querySelectorAll('video')]; });
  for (const name of ['Equal windows', 'Main left · 50 / 50', 'Main top · 50 / 50', 'Side by side', 'Over / under']) {
    await page.getByRole('button', { name: 'Auto layout', exact: true }).click();
    await page.getByRole('button', { name, exact: true }).click();
  }
  await page.getByRole('button', { name: 'Auto layout', exact: true }).click();
  await page.getByRole('button', { name: 'Main left · 50 / 50', exact: true }).click();
  await page.getByRole('button', { name: 'Use Sport 1 as main window', exact: true }).click();
  await page.waitForTimeout(100);
  const rects = await page.locator('.mv-tile').evaluateAll(nodes => nodes.map(n => ({ x: n.offsetLeft, w: n.clientWidth, h: n.clientHeight })));
  expect(rects[2].x).toBeLessThan(rects[0].x);
  rects.forEach(r => expect((r.w - 2) / (r.h - 2)).toBeCloseTo(16 / 9, 1));
  await page.getByRole('button', { name: 'Fullscreen', exact: true }).click();
  await expect.poll(() => page.evaluate(() => document.fullscreenElement?.classList.contains('videoPlayerContainer'))).toBe(true);
  await page.getByRole('button', { name: 'Hide toolbar', exact: true }).click();
  await expect(page.locator('.mv-toolbar')).toBeHidden();
  await page.getByRole('button', { name: 'Show toolbar', exact: true }).click();
  await page.getByRole('button', { name: 'Exit fullscreen', exact: true }).click();
  await expect.poll(() => page.evaluate(() => document.fullscreenElement === null)).toBe(true);
  expect(await page.evaluate(() => savedVideos.every((v, i) => v === document.querySelectorAll('video')[i]))).toBe(true);
  expect(requests.filter(r => r.path.endsWith('/PlaybackInfo')).length).toBe(2);
  expect(await page.evaluate(() => playbackEvents)).toEqual([]);
  await page.screenshot({ path: 'artifacts/multiview-0.2-main.png' });
});

test('first decoded stream keeps advancing beyond initial buffer while controls and layout are idle', async ({ page }) => {
  test.setTimeout(30000);
  await fixture(page);
  await page.evaluate(async () => {
    original.srcObject = null;
    original.src = '/jellyfin/Videos/original/stream.webm';
    original.loop = true;
    await original.play();
    window.playbackEvents = [];
    window.initialParent = original.parentNode;
    window.initialSource = original.src;
  });
  await page.getByRole('button', { name: '▦ Multiview' }).click();
  for (let i = 0; i < 3; i++) await add(page, i);
  await page.getByRole('button', { name: 'Hide toolbar', exact: true }).click();
  await page.waitForTimeout(200);
  const baseline = await page.evaluate(() => ({ frames: original.getVideoPlaybackQuality().totalVideoFrames, paints: JellyfinMultiview.paintCount() }));
  await page.waitForTimeout(10000);
  const state = await page.evaluate(() => ({ frames: original.getVideoPlaybackQuality().totalVideoFrames, paints: JellyfinMultiview.paintCount(), paused: original.paused,
    sameParent: original.parentNode === initialParent, sameSource: original.src === initialSource, events: playbackEvents }));
  expect(state.frames - baseline.frames).toBeGreaterThan(100);
  expect(state.paints - baseline.paints).toBeLessThan(5);
  expect(state.paused).toBe(false); expect(state.sameParent).toBe(true); expect(state.sameSource).toBe(true); expect(state.events).toEqual([]);
  await page.getByRole('button', { name: 'Show toolbar', exact: true }).click();
  await page.getByRole('button', { name: 'Diagnostics', exact: true }).click();
  await expect(page.getByLabel('Playback diagnostics')).toContainText('Current stream: Playing');
});

test('HLS manifests and segments carry the pane device identity without touching original playback', async ({ page }) => {
  await fixture(page);
  const headers = [];
  await page.route('**/jellyfin/Items/*/PlaybackInfo', route => route.fulfill({ json: {
    PlaySessionId: 'hls-session', MediaSources: [{ Id: 'hls-source', SupportsTranscoding: true, TranscodingSubProtocol: 'hls', TranscodingUrl: '/Videos/hls/master.m3u8?api_key=old' }]
  } }));
  await page.route('**/jellyfin/Videos/hls/**', async route => {
    headers.push(route.request().headers().authorization);
    if (route.request().url().includes('master.m3u8')) await route.fulfill({ contentType: 'application/vnd.apple.mpegurl', body: '#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:0\n#EXTINF:2,\nsegment.ts\n#EXT-X-ENDLIST\n' });
    else await route.fulfill({ status: 200, contentType: 'video/mp2t', body: Buffer.alloc(188 * 3) });
  });
  await page.getByRole('button', { name: '▦ Multiview' }).click();
  await add(page, 0);
  await expect.poll(() => headers.length).toBeGreaterThanOrEqual(2);
  expect(headers.every(h => /DeviceId="browser-multiview-/.test(h))).toBe(true);
  expect(await page.evaluate(() => playbackEvents)).toEqual([]);
});

test('pane chrome hides after pointer leaves and reveals on hover or keyboard focus without moving video', async ({ page }) => {
  await fixture(page);
  await page.getByRole('button', { name: '▦ Multiview' }).click();
  await add(page, 0);
  await page.mouse.move(0, 0);
  const tiles = page.locator('.mv-tile');
  const before = await page.locator('video').evaluateAll(v => v.map(n => ({ src: n.src, rect: n.getBoundingClientRect().toJSON() })));
  await expect(tiles.first().locator('.mv-controls')).toHaveCSS('opacity', '0');
  await expect(tiles.nth(1).locator('.mv-tile-heading')).toHaveCSS('opacity', '0');
  await expect(tiles.first()).toHaveCSS('border-top-color', 'rgba(0, 0, 0, 0)');
  for (let i = 0; i < 2; i++) {
    await tiles.nth(i).hover();
    await expect(tiles.nth(i).locator('.mv-controls')).toHaveCSS('opacity', '1');
    await expect(tiles.nth(i).locator('.mv-resize')).toHaveCSS('opacity', '1');
    await page.mouse.move(0, 0);
    await expect(tiles.nth(i).locator('.mv-controls')).toHaveCSS('opacity', '1');
    await expect(tiles.nth(i).locator('.mv-controls')).toHaveCSS('opacity', '0');
  }
  await page.keyboard.press('Tab');
  await tiles.first().locator('.mv-move').focus();
  await expect(tiles.first().locator('.mv-controls')).toHaveCSS('opacity', '1');
  expect(await page.locator('video').evaluateAll(v => v.map(n => ({ src: n.src, rect: n.getBoundingClientRect().toJSON() })))).toEqual(before);
  expect(await page.evaluate(() => playbackEvents)).toEqual([]);
});

test('hover raises overlapping panes persistently including the original video without restarting players', async ({ page }) => {
  const requests = await fixture(page);
  await page.getByRole('button', { name: '▦ Multiview' }).click();
  await add(page, 0);
  await page.waitForTimeout(100);
  await page.evaluate(() => {
    window.layerVideos = [...document.querySelectorAll('video')];
    window.layerSources = layerVideos.map(v => v.src);
    window.layerParent = original.parentNode;
    document.querySelectorAll('.mv-tile').forEach((tile, i) => Object.assign(tile.style, { left: `${20 + 120 * i}px`, top: '20px', width: '450px', height: '350px' }));
  });
  const stage = await page.locator('.mv-stage').boundingBox();
  const topAtOverlap = () => page.evaluate(({ x, y }) => document.elementFromPoint(x + 200, y + 100)?.closest('.mv-tile')?.classList.contains('mv-original-tile'), stage);
  await page.mouse.move(stage.x + 40, stage.y + 100);
  expect(await topAtOverlap()).toBe(true);
  const primaryZ = await page.evaluate(() => Number(getComputedStyle(original).zIndex));
  const secondaryZ = await page.locator('.mv-tile').nth(1).evaluate(n => Number(getComputedStyle(n).zIndex));
  expect(primaryZ).toBeGreaterThan(secondaryZ);
  await page.mouse.move(0, 0);
  expect(await topAtOverlap()).toBe(true);
  await page.mouse.move(stage.x + 560, stage.y + 100);
  expect(await topAtOverlap()).toBe(false);
  await page.mouse.move(0, 0);
  expect(await topAtOverlap()).toBe(false);
  expect(await page.evaluate(() => original.parentNode === layerParent && layerVideos.every((v, i) => v === document.querySelectorAll('video')[i] && v.src === layerSources[i]))).toBe(true);
  expect(await page.evaluate(() => playbackEvents)).toEqual([]);
  expect(requests.filter(r => r.path.endsWith('/PlaybackInfo'))).toHaveLength(1);
});

test('Xbox controller navigates panes, controls playback and scopes navigation to the library', async ({ page }) => {
  await fixture(page);
  await page.getByRole('button', { name: '▦ Multiview' }).click();
  await add(page, 0);
  await page.evaluate(() => {
    window.testPad = { connected: true, buttons: Array.from({ length: 17 }, () => ({ pressed: false })), axes: [0, 0] };
    Object.defineProperty(navigator, 'getGamepads', { configurable: true, value: () => [testPad] });
  });
  const press = async index => {
    await page.evaluate(i => { testPad.buttons[i].pressed = true; }, index);
    await page.waitForTimeout(160);
    await page.evaluate(i => { testPad.buttons[i].pressed = false; }, index);
    await page.waitForTimeout(160);
  };
  await press(5);
  const pane = await page.evaluate(() => document.activeElement.closest('.mv-tile')?.querySelector('.mv-title').textContent);
  expect(pane).toBeTruthy();
  await expect(page.locator('.mv-tile.mv-controller-focus .mv-controls')).toHaveCSS('opacity', '1');
  await press(2);
  const paused = await page.evaluate(() => document.activeElement.closest('.mv-tile').classList.contains('mv-original-tile') ? original.paused : document.activeElement.closest('.mv-tile').querySelector('video').paused);
  expect(paused).toBe(true);
  await press(2);
  const selected = page.locator('.mv-tile.mv-controller-focus');
  await selected.locator('.mv-volume').fill('0.3');
  await selected.locator('.mv-volume').focus();
  await press(15);
  await expect(selected.locator('.mv-volume')).toHaveValue('0.35');
  // Stacked panes initially fill the allocation width; shrink before moving sideways.
  await selected.locator('.mv-resize').focus();
  await press(0);
  await press(14);
  await press(1);
  await selected.locator('.mv-move').focus();
  const left = await selected.evaluate(n => n.offsetLeft);
  await press(0);
  await press(15);
  expect(await selected.evaluate(n => n.offsetLeft)).toBeGreaterThan(left);
  await press(1);
  await expect(page.locator('.mv-root')).toBeVisible();
  await press(3);
  await expect(page.locator('.mv-sidebar')).toBeVisible();
  await press(13);
  expect(await page.evaluate(() => !!document.activeElement.closest('.mv-sidebar'))).toBe(true);
  await press(1);
  await expect(page.locator('.mv-sidebar')).toHaveCount(0);
  await page.evaluate(() => { testPad.axes[0] = 1; });
  await page.waitForTimeout(160);
  await page.evaluate(() => { testPad.axes[0] = 0; });
  expect(await page.evaluate(() => document.activeElement.getAttribute('aria-label'))).toBe('Auto layout');
  await page.waitForTimeout(160);
  await press(0);
  await expect(page.locator('.mv-layout-menu')).toBeVisible();
  await press(1);
  await expect(page.locator('.mv-layout-menu')).toHaveCount(0);
  await expect(page.locator('.mv-root')).toBeVisible();
});

test('launch button follows the native OSD row visibility', async ({ page }) => {
  await fixture(page);
  await page.evaluate(() => {
    const osd = document.createElement('div'); osd.id = 'videoOsdPage';
    osd.innerHTML = '<div class="videoOsdBottom-maincontrols"><div class="buttons"></div></div>';
    document.body.append(osd);
  });
  const launch = page.locator('#videoOsdPage .mv-launch');
  await expect(launch).toBeVisible();
  await page.locator('.videoOsdBottom-maincontrols').evaluate(n => { n.hidden = true; });
  await expect(launch).toBeHidden();
  await page.locator('.videoOsdBottom-maincontrols').evaluate(n => { n.hidden = false; });
  await expect(launch).toBeVisible();
  await launch.click();
  await expect(page.locator('.mv-root')).toBeVisible();
  expect(await page.evaluate(() => playbackEvents)).toEqual([]);
});

for (const trigger of ['remove', 'ended']) {
  test(`initial stream ${trigger} preserves remaining players through host teardown`, async ({ page }) => {
    const requests = await fixture(page);
    await page.route('**/jellyfin/Sessions?*', route => route.fulfill({ json: [{ Id: 'original-session', DeviceId: 'browser' }, { Id: 'other-session', DeviceId: 'other-device' }] }));
    await page.getByRole('button', { name: '▦ Multiview' }).click();
    await add(page, 0); await add(page, 1);
    await expect.poll(() => page.locator('.mv-video').evaluateAll(videos => videos.every(v => !v.paused && v.readyState >= 3 && v.currentTime > .1))).toBe(true);
    await page.evaluate(() => {
      window.retained = [...document.querySelectorAll('.mv-video')];
      window.retainedSources = retained.map(v => v.src);
      window.retainedEvents = [];
      retained.forEach(v => ['pause', 'emptied', 'loadstart'].forEach(event => v.addEventListener(event, () => retainedEvents.push(event))));
      window.beforeRemovalFrames = retained.map(v => v.getVideoPlaybackQuality().totalVideoFrames);
    });
    if (trigger === 'remove') await page.getByRole('button', { name: 'Remove Current stream', exact: true }).click();
    else await page.evaluate(() => original.dispatchEvent(new Event('ended')));
    await expect(page.locator('.mv-original-tile')).toHaveCount(0);
    await expect(page.locator('.mv-standalone .mv-tile')).toHaveCount(2);
    await expect.poll(() => requests.some(r => r.path === '/jellyfin/Sessions/original-session/Playing/Stop')).toBe(true);
    await page.evaluate(() => {
      original.closest('.videoPlayerContainer').remove();
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    await page.waitForTimeout(500);
    expect(await page.evaluate(() => retained.map((v, i) => ({ same: v === document.querySelectorAll('.mv-video')[i], source: v.src === retainedSources[i], paused: v.paused, advanced: v.getVideoPlaybackQuality().totalVideoFrames > beforeRemovalFrames[i], events: retainedEvents })))).toEqual([{ same: true, source: true, paused: false, advanced: true, events: [] }, { same: true, source: true, paused: false, advanced: true, events: [] }]);
    expect(await page.evaluate(() => retainedEvents)).toEqual([]);
    expect(requests.filter(r => r.path.endsWith('/PlaybackInfo'))).toHaveLength(2);
    expect(requests.filter(r => r.path.endsWith('/Playing/Stopped'))).toHaveLength(0);
    await page.getByRole('button', { name: 'Remove Sport 0', exact: true }).click();
    await expect(page.locator('.mv-tile')).toHaveCount(1);
    await page.getByRole('button', { name: 'Remove Sport 1', exact: true }).click();
    await expect(page.locator('.mv-root')).toHaveCount(0);
    await expect(page.locator('.mv-standalone')).toHaveCount(0);
  });
}

test('initial title resolves and restarting its failed player preserves the other pane', async ({ page }) => {
  const requests = await fixture(page);
  await page.route('**/jellyfin/Sessions?*', route => route.fulfill({ json: [{ Id: 'original-session', DeviceId: 'browser', NowPlayingItem: { Id: 'original-item', Name: 'Hockey Tonight' } }] }));
  await page.getByRole('button', { name: '▦ Multiview' }).click();
  await expect(page.locator('.mv-original-tile .mv-title')).toHaveText('Hockey Tonight');
  await add(page, 0);
  await expect.poll(() => page.locator('.mv-video').evaluate(v => !v.paused && v.currentTime > .1)).toBe(true);
  await page.evaluate(() => {
    window.survivor = document.querySelector('.mv-video'); window.survivorSrc = survivor.src;
    window.survivorEvents = [];
    ['pause', 'emptied', 'loadstart'].forEach(e => survivor.addEventListener(e, () => survivorEvents.push(e)));
    Object.defineProperty(original, 'error', { configurable: true, value: { code: 3 } });
    original.dispatchEvent(new Event('error'));
  });
  await page.getByRole('button', { name: 'Restart Hockey Tonight', exact: true }).click();
  await expect.poll(() => requests.filter(r => r.path === '/jellyfin/Items/original-item/PlaybackInfo').length).toBe(1);
  await expect.poll(() => page.locator('.mv-tile').first().locator('video').evaluate(v => !v.paused && v.readyState >= 3)).toBe(true);
  expect(await page.evaluate(() => survivor.isConnected && survivor.src === survivorSrc && !survivor.paused)).toBe(true);
  expect(await page.evaluate(() => survivorEvents)).toEqual([]);
  await expect(page.locator('.mv-tile')).toHaveCount(2);
  await expect(page.locator('.mv-tile').first().locator('.mv-title')).toHaveText('Hockey Tonight');
});

test('failed added stream restarts in place without restarting the original', async ({ page }) => {
  const requests = await fixture(page);
  await page.getByRole('button', { name: '▦ Multiview' }).click();
  await add(page, 0);
  await expect.poll(() => page.locator('.mv-video').evaluate(v => !v.paused && v.currentTime > .1)).toBe(true);
  await page.evaluate(() => {
    window.failedVideo = document.querySelector('.mv-video');
    failedVideo.dispatchEvent(new Event('error'));
  });
  await page.getByRole('button', { name: 'Restart Sport 0', exact: true }).click();
  await expect.poll(() => requests.filter(r => r.path.endsWith('/PlaybackInfo')).length).toBe(2);
  await expect.poll(() => page.locator('.mv-video').evaluate(v => !v.paused && v.readyState >= 3)).toBe(true);
  expect(await page.evaluate(() => failedVideo === document.querySelector('.mv-video'))).toBe(true);
  expect(await page.evaluate(() => playbackEvents)).toEqual([]);
  await expect(page.getByRole('button', { name: 'Restart Sport 0', exact: true })).toBeHidden();
});

test('exit fullscreen clears nested Jellyfin and multiview fullscreen layers', async ({ page }) => {
  await fixture(page);
  await page.getByRole('button', { name: '▦ Multiview' }).click();
  await page.evaluate(() => document.documentElement.requestFullscreen());
  // Each fullscreen request needs a fresh user activation.
  await page.locator('.mv-toolbar strong').click();
  await page.evaluate(() => document.querySelector('.videoPlayerContainer').requestFullscreen());
  await page.getByRole('button', { name: 'Exit fullscreen', exact: true }).click();
  await expect.poll(() => page.evaluate(() => document.fullscreenElement)).toBe(null);
  await expect(page.getByRole('button', { name: 'Fullscreen', exact: true })).toBeVisible();
});

test('marker muting follows the playhead, respects Listen and restores only its own mute', async ({ page }) => {
  await fixture(page);
  const start = 1700000000000;
  await page.route('**/jellyfin/Sessions*', route => route.fulfill({ json: [
    { DeviceId: new URL(route.request().url()).searchParams.get('DeviceId'), NowPlayingItem: { Id: 'original' } }
  ] }));
  await page.route('**/jellyfin/Multiview/Commercials/*', route => route.fulfill({ json: {
    edge: start + 90000, breaks: [{ start, end: start + 30000 }, { start: start + 60000, end: start + 90000 }]
  } }));
  await page.evaluate(t => {
    original.muted = false;
    original.volume = .4;
    window.broadcast = t;
    original.getStartDate = () => new Date(window.broadcast - original.currentTime * 1000);
  }, start + 1000);
  await page.getByRole('button', { name: '▦ Multiview' }).click();
  const toggle = page.getByRole('button', { name: 'Mute ads' });
  const muted = () => page.evaluate(() => original.muted);
  await toggle.click();
  await expect.poll(muted).toBe(true);
  await page.evaluate(t => { window.broadcast = t; }, start + 31000);
  await expect.poll(muted).toBe(false);
  await page.evaluate(t => { window.broadcast = t; }, start + 61000);
  await expect.poll(muted).toBe(true);
  await page.getByRole('button', { name: 'Listen', exact: true }).click();
  await page.waitForTimeout(650);
  expect(await muted()).toBe(false);
  await toggle.click();
  await toggle.click();
  await expect.poll(muted).toBe(true);
  await toggle.click();
  expect(await muted()).toBe(false);
  expect(await page.evaluate(() => original.volume)).toBeCloseTo(.4);
});

test('transcoded video needs explicit sync and loses the mute when the event becomes a replay', async ({ page }) => {
  await fixture(page);
  const start = 1700000000000;
  const data = process.env.MV_CAPTURE
    ? JSON.parse((await import('node:fs')).readFileSync(process.env.MV_CAPTURE, 'utf8')).find(feed => feed.breaks.length)
    : { edge: start + 60000, breaks: [{ start, end: start + 50000 }] };
  let replay = false;
  await page.route('**/jellyfin/Sessions*', route => route.fulfill({ json: [
    { DeviceId: 'browser', NowPlayingItem: { Id: 'original' } }
  ] }));
  await page.route('**/jellyfin/Multiview/Commercials/*', route => route.fulfill(replay ?
    { status: 404 } : { json: data }));
  await page.evaluate(() => { original.muted = false; });
  await page.getByRole('button', { name: '▦ Multiview' }).click();
  await page.getByRole('button', { name: 'Mute ads' }).click();
  const sync = page.getByRole('button', { name: 'Sync break' });
  await expect(sync).toBeVisible();
  expect(await page.evaluate(() => original.muted)).toBe(false);
  await sync.click();
  await expect.poll(() => page.evaluate(() => original.muted)).toBe(true);
  replay = true;
  await expect.poll(() => page.evaluate(() => original.muted), { timeout: 9000 }).toBe(false);
  await expect(sync).toBeHidden();
});

test('auto-switch works independently, returns, respects manual silence and combines with Mute ads', async ({ page }) => {
  await fixture(page);
  await page.route('**/jellyfin/Sessions*', route => route.fulfill({ json: [
    { DeviceId: 'browser', NowPlayingItem: { Id: 'primary' } }
  ] }));
  await page.route('**/jellyfin/Multiview/Commercials/*', route => route.fulfill({ json: {
    edge: 120000, breaks: route.request().url().endsWith('/primary') ? [{ start: 30000, end: 60000 }] : []
  } }));
  await page.evaluate(() => {
    original.muted = false;
    window.clock = 40000;
    original.getStartDate = () => new Date(window.clock - original.currentTime * 1000);
  });
  await page.getByRole('button', { name: '▦ Multiview' }).click();
  await add(page, 0);
  const auto = page.getByRole('button', { name: 'Auto-switch audio' });
  const mute = page.getByRole('button', { name: 'Mute ads' });
  const states = () => page.locator('video').evaluateAll(vs => vs.map(v => v.muted));
  await expect(auto).toHaveAttribute('aria-pressed', 'false');
  await auto.click();
  await expect(mute).toHaveAttribute('aria-pressed', 'false');
  await expect.poll(states).toEqual([true,false]);
  await page.evaluate(() => { window.clock = 65000; });
  await expect.poll(states).toEqual([false,true]);
  await page.evaluate(() => { window.clock = 40000; });
  await expect.poll(states).toEqual([true,false]);
  await mute.click();
  await auto.click();
  await expect.poll(states).toEqual([true,true]);
  await auto.click();
  await expect.poll(states).toEqual([true,false]);
  await page.locator('.mv-tile').nth(1).getByRole('button', {name:'Audio on'}).click();
  await page.evaluate(() => { window.clock = 65000; });
  await page.waitForTimeout(700);
  expect(await states()).toEqual([true,true]);
});
