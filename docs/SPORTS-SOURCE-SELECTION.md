# One live item per feed

Use Sports Scraper 0.4.36 with LIVE_STREAM_TRANSPORT=select and Multiview
0.2.10 on Jellyfin 12.1. Set MULTIVIEW_SCRAPER_ORIGIN in Jellyfin to the
public HTTPS origin configured in the scraper. Both servers and the playback
devices must be able to reach that origin. Keep the feed URLs private.

The scraper writes one signed HLS STRM per live feed. The plugin recognizes
the exact signed route on the configured origin and reuses the HLS track
information for its stream-copy MP4 alternative. For Jellyfin Roku, prefer the signed HLS
source so the player requests MPEG-TS from the shared scraper producer.
Jellyfin iOS also prefers the signed HLS source so Jellyfin can remux compatible tracks.
For other clients, if Jellyfin approves MP4
Direct Play, the playback response contains MP4. Otherwise the HLS source
is preferred. Clients without a playback profile may keep the original HLS
route. Retrying with Direct Play disabled requests HLS. No automatic
midstream failover is implemented. Separate feeds and replays are preserved.

## Regression procedure

Use an isolated mixed library. Do not add test streams to the production
catalog. Check all of the following with the same media.

1. Compare two conventionally grouped STRM items with opposite version
   ordering. Check the source containers in the playback response. On
   Jellyfin 12.1 the secondary version stayed unprobed as STRM.
2. Use a single select-mode entry. POST to Items/{id}/PlaybackInfo with
   the client DeviceProfile. Repeat with MediaSourceId equal to the item
   ID, as sent by Jellyfin Web. Both should select the same transport.
3. Repeat with EnableDirectPlay disabled. Verify that only HLS is selected.
   A disabled video copy option, missing profile or incompatible codecs
   must never be treated as proof of MP4 compatibility.
4. Confirm a normal STRM and ordinary media library items remain unchanged.
5. Sample currentTime and totalVideoFrames in visible browser players.
   Check simultaneous playback separately from single-device tests.

## Lab observations

The supplied Mux adaptive test asset was VOD. A moving ten-segment
playlist served it in real time. The highest rendition tested was 1080p.
In the initial trial, the physical Roku rejected continuous MP4 and the
fragmented MP4 HLS playlist. The native iOS client transcoded after an MP4
failure. With the shared producer and device selection enabled, the physical
Roku played MPEG-TS directly, Jellyfin Web played continuous MP4 directly,
and iOS remuxed both tracks without encoding. During simultaneous playback,
the proxy recorded nine distinct upstream segment URLs in nine segment
requests over 90 seconds. This short test does not cover a full live event.

## Rollback

Restore LIVE_STREAM_TRANSPORT=both and republish to expose separate choices.
If the plugin is unavailable in select mode the signed HLS entry remains.
