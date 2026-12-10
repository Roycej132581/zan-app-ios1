# V6.4 native remote configuration

The app reads optional `nativeConfig` from the existing HTTPS `https://update.qqniu.cn/v5.json` feed independently of the version/build comparison. Fetches occur on app startup/foreground and manual Check Update (subject to the existing update flow). No new IPA is required for later edits to supported fields after installing this build. This change does not publish or modify the active feed.

Example object to merge into the existing JSON (preserve current build, version, notes, downloadURL, announcement, purchaseURL, and support fields):

```json
{"nativeConfig":{"cardOrder":["purchase","support","business","announcement","network"],"hiddenCards":[],"accentColor":"#3478F6","defaultBackgroundURL":null,"homeSubtitle":"你的专属云端成长助手","customWallpaperEnabled":true}}
```

- Unknown card names are ignored and duplicate names are removed. Omitted cards append in default order. Hidden cards are removed only from the native home; core navigation and settings remain available.
- Existing support.enabled still applies. The existing announcement, purchaseURL and support objects continue to control their corresponding content.
- Accent accepts #RRGGBB, otherwise defaults to blue. Remote default wallpaper accepts HTTPS images on update.qqniu.cn only; a locally selected photo takes precedence. Failure to load falls back to the gradient. Local photos are not uploaded. Reset removes the local photo and restores the configured default.
- customWallpaperEnabled controls the picker entry when there is no local wallpaper; if a local wallpaper exists the entry remains available for reset. Face ID, device password, core business tab, and update checks cannot be switched off by this configuration.
- Last valid config is cached; absent/malformed config retains it; nativeConfig:null clears it. No executable code is downloaded by these new settings.
- Test on-device: reorder/hide cards, change accent/subtitle, set/reset wallpaper, offline cache, malformed config, old client compatibility, and account/session flows before release.
