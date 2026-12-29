#!/bin/sh
# Puts the sky into an app while Xcode builds it: the finished pictures, and the page with the engine that draws the living one.
# They are kept once in the repository, for every display. CONTRAIL_SKY says which parts the app wants:
#
#   wide    the finished pictures of a display, from the receiver for Linux
#   tall    the same for one that stands upright
#   quiet   the skies of the page that sends, for screens that are not the home screen of a display
#   page    the page, the scene that every display has, and the engine in sky/src
set -eu
root=$SRCROOT/../.. to=$TARGET_BUILD_DIR/$UNLOCALIZED_RESOURCES_FOLDER_PATH/sky
home=$root/apps/receiver-linux/ui/screens/sky
rm -rf "$to"
mkdir -p "$to/stills"
cp "$home/stills/list.js" "$to/stills"
for part in $CONTRAIL_SKY; do
  case $part in
    wide) for file in "$home"/stills/*.webp; do case $file in *-tall.webp) ;; *) cp "$file" "$to/stills" ;; esac; done ;;
    tall) cp "$home"/stills/*-tall.webp "$to/stills" ;;
    quiet) mkdir "$to/quiet" && cp "$root"/apps/web/skies/*.webp "$to/quiet" ;;
    page)
      cp "$root"/apps/android/shared/src/main/assets/sky/* "$to"
      cp -R "$home/scene" "$to/scene"
      cp -R "$root/sky/src" "$to/engine"
      find "$to/scene" "$to/engine" -type f ! -name '*.js' -delete ;;
    *) echo "error: $part is no part of the sky" >&2; exit 1 ;;
  esac
done
