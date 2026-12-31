// Source of videojs.js: the parts of Video.js 10 (@videojs/html, Apache-2.0)
// the cells use, and nothing else. The app never builds anything: the output
// is committed. To update it, in an empty folder outside the repository:
//
//   npm init -y && npm install @videojs/html@<version> esbuild
//   cp <repo>/static/vendor/videojs.entry.js entry.js
//   LANGS=$(ls node_modules/@videojs/core/dist/default/i18n/locales | grep '\.js$' | grep -v '^en\.js$' \
//     | sed 's#^#--external:../../i18n/locales/#')
//   npx esbuild entry.js --bundle --minify --format=iife --global-name=VJS \
//     --legal-comments=none $LANGS --banner:js="/* Video.js <version> (@videojs/html) | Apache-2.0 | built from videojs.entry.js */" \
//     --outfile=<repo>/static/vendor/videojs.js
//
// ($LANGS leaves out fifty languages. English must stay, the library needs
// it to start; the Italian one is imported below and picked from
// <html lang="it">.)
import { createPlayer, mediaContext,
         playbackFeature, volumeFeature, timeFeature, bufferFeature } from "@videojs/html";
import "@videojs/html/i18n/locales/it/register";
import "@videojs/html/ui/play-button";
import "@videojs/html/ui/seek-button";
import "@videojs/html/ui/mute-button";
import "@videojs/html/ui/volume-slider";
import "@videojs/html/ui/time-slider";
import "@videojs/html/ui/slider-track";
import "@videojs/html/ui/slider-buffer";
import "@videojs/html/ui/slider-fill";
import "@videojs/html/ui/slider-thumb";
import "@videojs/html/ui/slider-value";
import "@videojs/html/ui/time";
import "@videojs/html/ui/buffering-indicator";
import { ContextEvent } from "@videojs/element/context";

const { PlayerElement } = createPlayer({
  features: [playbackFeature, volumeFeature, timeFeature, bufferFeature],
});
customElements.define("video-player", PlayerElement);

// Make `player` drive `video`, which need not be inside it: a cell has two
// <video> elements and swaps them at every clip. Needs the player in the
// page. Returns the function that lets go of the video.
export function attach(player, video) {
  let release = null;
  player.firstElementChild.dispatchEvent(new ContextEvent(mediaContext, player.firstElementChild,
    value => { release ??= value.registerMedia(video); }, false));
  return () => release?.();
}
