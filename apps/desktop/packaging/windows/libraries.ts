/**
 * Everything of others that goes into the installer for Windows: which plugins of GStreamer, what for, and under
 * which licence each library is. `stage.ts` puts nothing in that is not listed here, so a new one needs a line first.
 *
 * GPL and AGPL may not be here. The LGPL is all right for a library that stays a file of its own, which people can
 * replace, and whose licence and source are named. That is why none of these is linked into our programs.
 */

/** Plugins by the name of their file: `gst<name>.dll`. */
export const plugins: Record<string, string> = {
  coreelements: 'queues, files, and what every pipeline is made of',
  app: 'pictures in and out of our own code',
  typefindfunctions: 'finds out what a file is',
  playback: 'plays links and files',
  autodetect: 'finds the speakers',
  videotestsrc: 'three pictures to try an encoder with, and the pattern of the tests',
  videoconvertscale: 'colours and sizes',
  videorate: 'the small picture in our own window',
  videofilter: 'turns photographs the right way up',
  videocrop: 'a part of the screen',
  audioconvert: 'sound',
  audioresample: 'sound',
  volume: 'volume, and silence during a pause',
  imagefreeze: 'pictures that stay',
  // The screen, the window and the speakers of Windows.
  d3d11: 'captures the screen, decodes with the graphics chip, and draws the video',
  wasapi2: 'what the computer plays, and the speakers',
  // Encoders and decoders.
  mediafoundation: "encodes with what Windows has, which is the maker's own",
  nvcodec: 'encodes and decodes on NVIDIA',
  qsv: 'encodes on Intel',
  amfcodec: 'encodes on AMD',
  openh264: 'encodes H.264 where no chip does',
  libav: 'decodes H.264, AAC and what else films are made with',
  vpx: 'VP8 and VP9',
  dav1d: 'AV1',
  opus: 'sound of a shared screen',
  vorbis: 'sound',
  flac: 'sound',
  mpg123: 'sound',
  jpeg: 'pictures',
  png: 'pictures',
  gif: 'pictures that move',
  // A shared screen, on its way.
  webrtc: 'the connection between two devices',
  nice: 'finds the way between them',
  dtls: 'agrees on the keys',
  srtp: 'encrypts',
  sctp: 'the channel for files',
  rtp: 'packs and unpacks',
  rtpmanager: 'puts packets in order, and asks for lost ones',
  // Films from links and files.
  soup: 'reads from websites',
  adaptivedemux2: 'streams in pieces, HLS and DASH',
  isomp4: 'MP4 and MOV',
  matroska: 'MKV and WebM',
  mpegtsdemux: 'MPEG-TS',
  ogg: 'Ogg',
  wavparse: 'WAV',
  id3demux: 'titles in MP3',
  icydemux: 'internet radio',
  audioparsers: 'cuts streams into pieces that decoders take',
  videoparsersbad: 'cuts streams into pieces that decoders take',
}

interface Project {
  licence: string
  source: string
  /** Its libraries, without the endings that count versions. */
  libraries: RegExp
  /** Where the text of its licence is among those of GStreamer's installer, which has none for a few. */
  texts?: string
}

/** By the names that GStreamer's own build has for them. */
export const projects: Record<string, Project> = {
  'gstreamer-1.0': { licence: 'LGPL-2.1-or-later', source: 'https://gstreamer.freedesktop.org/src/gstreamer/', libraries: /^gst(reamer|base|net)-1\.0$/ },
  'gst-plugins-base-1.0': { licence: 'LGPL-2.1-or-later', source: 'https://gstreamer.freedesktop.org/src/gst-plugins-base/', libraries: /^gst(app|audio|gl|pbutils|riff|rtp|sdp|tag|video)-1\.0$/ },
  'gst-plugins-bad-1.0': { licence: 'LGPL-2.1-or-later, with parts under BSD-3-Clause (usrsctp) and MIT (the headers of NVIDIA, AMD and Intel)', source: 'https://gstreamer.freedesktop.org/src/gst-plugins-bad/', libraries: /^gst(adaptivedemux|codecparsers|codecs|cuda|d3d11|d3d12|d3dshader|dxva|mpegts|sctp|uridownloader|webrtc|webrtcnice|winrt)-1\.0$/ },
  'gst-plugins-good-1.0': { licence: 'LGPL-2.1-or-later', source: 'https://gstreamer.freedesktop.org/src/gst-plugins-good/', libraries: /^$/, texts: 'gst-plugins-base-1.0' },
  'gst-libav-1.0': { licence: 'LGPL-2.1-or-later', source: 'https://gstreamer.freedesktop.org/src/gst-libav/', libraries: /^$/, texts: 'gst-plugins-base-1.0' },
  'gst-plugins-rs': { licence: 'MIT or Apache-2.0', source: 'https://gstreamer.freedesktop.org/src/gst-plugins-rs/', libraries: /^$/, texts: 'openssl' },
  ffmpeg: { licence: 'LGPL-2.1-or-later', source: 'https://ffmpeg.org/releases/', libraries: /^(avcodec|avfilter|avformat|avutil|swresample|swscale)$/ },
  glib: { licence: 'LGPL-2.1-or-later', source: 'https://download.gnome.org/sources/glib/', libraries: /^(gio|glib|gmodule|gobject)-2\.0$/ },
  'glib-networking': { licence: 'LGPL-2.1-or-later, with an exception for OpenSSL', source: 'https://download.gnome.org/sources/glib-networking/', libraries: /^gioopenssl$/, texts: 'glib' },
  'proxy-libintl': { licence: 'LGPL-2.0-or-later', source: 'https://github.com/frida/proxy-libintl', libraries: /^intl$/ },
  libsoup: { licence: 'LGPL-2.0-or-later', source: 'https://download.gnome.org/sources/libsoup/', libraries: /^soup-3\.0$/ },
  libnice: { licence: 'LGPL-2.1-or-later or MPL-1.1', source: 'https://libnice.freedesktop.org/releases/', libraries: /^nice$/ },
  mpg123: { licence: 'LGPL-2.1-or-later', source: 'https://www.mpg123.de/download/', libraries: /^libmpg123$/ },
  openssl: { licence: 'Apache-2.0', source: 'https://www.openssl.org/source/', libraries: /^lib(crypto|ssl)-3$/ },
  openh264: { licence: 'BSD-2-Clause', source: 'https://github.com/cisco/openh264', libraries: /^openh264$/ },
  libvpx: { licence: 'BSD-3-Clause', source: 'https://chromium.googlesource.com/webm/libvpx', libraries: /^$/ },
  dav1d: { licence: 'BSD-2-Clause', source: 'https://code.videolan.org/videolan/dav1d', libraries: /^dav1d$/ },
  opus: { licence: 'BSD-3-Clause', source: 'https://opus-codec.org/downloads/', libraries: /^opus$/ },
  libogg: { licence: 'BSD-3-Clause', source: 'https://xiph.org/downloads/', libraries: /^ogg$/ },
  libvorbis: { licence: 'BSD-3-Clause', source: 'https://xiph.org/downloads/', libraries: /^vorbis(enc)?$/ },
  flac: { licence: 'BSD-3-Clause', source: 'https://xiph.org/downloads/', libraries: /^flac$/ },
  libsrtp: { licence: 'BSD-3-Clause', source: 'https://github.com/cisco/libsrtp', libraries: /^srtp2$/ },
  orc: { licence: 'BSD-3-Clause', source: 'https://gstreamer.freedesktop.org/src/orc/', libraries: /^orc-0\.4$/ },
  pcre2: { licence: 'BSD-3-Clause', source: 'https://github.com/PCRE2Project/pcre2', libraries: /^pcre2-8$/ },
  libffi: { licence: 'MIT', source: 'https://github.com/libffi/libffi', libraries: /^ffi$/ },
  libxml2: { licence: 'MIT', source: 'https://download.gnome.org/sources/libxml2/', libraries: /^xml2$/ },
  libpsl: { licence: 'MIT', source: 'https://github.com/rockdaboot/libpsl', libraries: /^psl$/ },
  nghttp2: { licence: 'MIT', source: 'https://github.com/nghttp2/nghttp2', libraries: /^nghttp2$/ },
  sqlite3: { licence: 'in the public domain', source: 'https://www.sqlite.org/download.html', libraries: /^sqlite3$/ },
  zlib: { licence: 'Zlib', source: 'https://zlib.net/', libraries: /^z$/ },
  bzip2: { licence: 'bzip2-1.0.6', source: 'https://sourceware.org/bzip2/', libraries: /^bz2$/ },
  libpng: { licence: 'libpng', source: 'http://www.libpng.org/pub/png/libpng.html', libraries: /^png16$/ },
  'libjpeg-turbo': { licence: 'IJG and BSD-3-Clause', source: 'https://github.com/libjpeg-turbo/libjpeg-turbo', libraries: /^jpeg8$/ },
}

/** Microsoft's own, for whatever is built with its compiler. Its licence lets everyone pass them on with a program. */
export const runtime = ['msvcp140.dll', 'vcruntime140.dll', 'vcruntime140_1.dll']

/** What every Windows 10 and 11 has. */
export const windows = /^(api-ms-win-.*|advapi32|avrt|bcrypt|bcryptprimitives|cfgmgr32|combase|comctl32|comdlg32|crypt32|cryptbase|d2d1|d3d11|d3d12|dnsapi|dwmapi|dxgi|gdi32|hid|imm32|iphlpapi|kernel32|mf|mfplat|mfreadwrite|mmdevapi|msimg32|ncrypt|ntdll|ole32|oleaut32|opengl32|powrprof|propsys|psapi|rpcrt4|secur32|setupapi|shcore|shell32|shlwapi|ucrtbase|user32|userenv|usp10|uxtheme|version|winhttp|wininet|winmm|ws2_32|wtsapi32)\.dll$/
