Multiview 0.2.10 for Jellyfin Server/Web 12.1

Sports Scraper 0.4.36 in `select` mode publishes one live item per feed. Set
`MULTIVIEW_SCRAPER_ORIGIN` to the scraper's public origin. Jellyfin Roku and
Jellyfin iOS prefer the signed HLS playlist. Roku gets MPEG-TS segments
and Jellyfin can remux compatible tracks for iOS. Other clients receive
continuous MP4 if Jellyfin confirms
Direct Play for the H.264 and AAC tracks. The original HLS source remains
the default when Direct Play is unavailable. This does not switch an
already running player between formats.

Multiview 0.2.9 for Jellyfin Server/Web 12.1

Enable **Auto-switch audio** to hear another live game during a marked break. Multiview returns to the selected game when its break ends. Star a pane to give it priority among equally reliable feeds. **Mute ads** remains available independently. Both controls use Sports Scraper 0.4.32 and start off.
