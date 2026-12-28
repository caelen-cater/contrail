#!/bin/sh
# Makes the short clips that `contrail-send check` shows: a second counter, a trail that
# crosses the picture once a second, and a beep each time it starts. Needs ffmpeg with
# libx264, libvpx and libopus, none of which end up in the clips or in the program.
set -eu
cd "$(dirname "$0")"
font=../../../design/fonts/mona-sans.woff2
ink=0x0c1826
trail=0x14b8a6
picture="color=$ink:s=1280x720:r=30[back];color=$trail:s=360x10:r=30[trail];
  [back]drawtext=fontfile=$font:text='%{eif\\:1+floor(t)\\:d}':fontsize=300:fontcolor=white:x=(w-text_w)/2:y=170[count];
  [count][trail]overlay=x='(W+w)*mod(t\,1)-w':y=560:eval=frame,format=yuv420p[v]"
sound="aevalsrc='0.2*sin(880*2*PI*t)*lt(mod(t\,1)\,0.08)|0.2*sin(880*2*PI*t)*lt(mod(t\,1)\,0.08)':s=48000[a]"
make() { ffmpeg -v error -y -filter_complex "$picture;$sound" "$@"; }

h264="-c:v libx264 -profile:v baseline -level 3.1 -preset veryslow -crf 26 -g 60 -keyint_min 60 -sc_threshold 0"
make -map '[v]' -map '[a]' -t 10 $h264 -c:a aac -b:a 64k -movflags +faststart film.mp4
make -map '[v]' -t 4 $h264 -x264-params aud=1:repeat-headers=1 -f h264 screen.h264 -map '[a]' -t 4 -c:a libopus -b:a 64k -frame_duration 20 screen.opus
make -map '[v]' -t 4 -c:v libvpx -b:v 400k -g 60 -keyint_min 60 -auto-alt-ref 0 -deadline best -f ivf screen.ivf -map '[a]' -t 4 -f null -
ls -l
