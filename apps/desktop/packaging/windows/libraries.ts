import { VERSION } from './wheels.ts'

/**
 * Everything of others that Contrail uses on Windows: which plugins of GStreamer, what for, and under which licence
 * each library is. `stage.ts` takes nothing that is not listed here, so a new one needs a line first.
 *
 * GPL and AGPL may not be here. Nothing under the LGPL goes into our installer either: that fetches GStreamer from its
 * own project while it installs, and each library stays a file of its own that people can replace.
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
  version: string
  licence: string
  /** The archive that it was built from. */
  source: string
  /** Its libraries, without the endings that count versions. */
  libraries: RegExp
  /** Where the text of its licence is among those of GStreamer's installer, which has none for a few. */
  texts?: string
}

const gst = (name: string) => ({ version: VERSION, source: `https://gstreamer.freedesktop.org/src/${name}/${name}-${VERSION}.tar.xz` })
const gnome = (name: string, version: string) => ({ version, source: `https://download.gnome.org/sources/${name}/${version.split('.').slice(0, 2).join('.')}/${name}-${version}.tar.xz` })
const xiph = (folder: string, name: string, version: string, ending = 'xz') => ({ version, source: `https://downloads.xiph.org/releases/${folder}/${name}-${version}.tar.${ending}` })
/** What GStreamer's own build changes in some of them is next to its recipes. */
export const RECIPES = `https://gitlab.freedesktop.org/gstreamer/cerbero/-/tree/${VERSION}/recipes`

/** By the names that GStreamer's own build has for them, in the versions that its recipes have. */
export const projects: Record<string, Project> = {
  'gstreamer-1.0': { ...gst('gstreamer'), licence: 'LGPL-2.1-or-later', libraries: /^gst(reamer|base|net)-1\.0$/ },
  'gst-plugins-base-1.0': { ...gst('gst-plugins-base'), licence: 'LGPL-2.1-or-later', libraries: /^gst(app|audio|gl|pbutils|riff|rtp|sdp|tag|video)-1\.0$/ },
  'gst-plugins-bad-1.0': { ...gst('gst-plugins-bad'), licence: 'LGPL-2.1-or-later, with parts under BSD-3-Clause (usrsctp) and MIT (the headers of NVIDIA, AMD and Intel)', libraries: /^gst(adaptivedemux|codecparsers|codecs|cuda|d3d11|d3d12|d3dshader|dxva|mpegts|sctp|uridownloader|webrtc|webrtcnice|winrt)-1\.0$/ },
  'gst-plugins-good-1.0': { ...gst('gst-plugins-good'), licence: 'LGPL-2.1-or-later', libraries: /^$/, texts: 'gst-plugins-base-1.0' },
  'gst-libav-1.0': { ...gst('gst-libav'), licence: 'LGPL-2.1-or-later', libraries: /^$/, texts: 'gst-plugins-base-1.0' },
  'gst-plugins-rs': { version: `0.15.4 (gstreamer-${VERSION})`, source: `https://gitlab.freedesktop.org/gstreamer/gst-plugins-rs/-/archive/gstreamer-${VERSION}/gst-plugins-rs-gstreamer-${VERSION}.tar.bz2`, licence: 'MIT or Apache-2.0', libraries: /^$/, texts: 'openssl' },
  ffmpeg: { version: '7.1', source: 'https://ffmpeg.org/releases/ffmpeg-7.1.tar.xz', licence: 'LGPL-2.1-or-later', libraries: /^(avcodec|avfilter|avformat|avutil|swresample|swscale)$/ },
  glib: { ...gnome('glib', '2.82.4'), licence: 'LGPL-2.1-or-later', libraries: /^(gio|glib|gmodule|gobject)-2\.0$/ },
  'glib-networking': { ...gnome('glib-networking', '2.90.0'), licence: 'LGPL-2.1-or-later, with an exception for OpenSSL', libraries: /^gioopenssl$/, texts: 'glib' },
  'proxy-libintl': { version: '0.5', source: 'https://github.com/frida/proxy-libintl/archive/refs/tags/0.5.tar.gz', licence: 'LGPL-2.0-or-later', libraries: /^intl$/ },
  libsoup: { ...gnome('libsoup', '3.6.6'), licence: 'LGPL-2.0-or-later', libraries: /^soup-3\.0$/ },
  libnice: { version: '0.1.24', source: 'https://libnice.freedesktop.org/releases/libnice-0.1.24.tar.gz', licence: 'LGPL-2.1-or-later or MPL-1.1', libraries: /^nice$/ },
  mpg123: { version: '1.32.7', source: 'https://www.mpg123.de/download/mpg123-1.32.7.tar.bz2', licence: 'LGPL-2.1-or-later', libraries: /^libmpg123$/ },
  openssl: { version: '3.5.0', source: 'https://github.com/openssl/openssl/releases/download/openssl-3.5.0/openssl-3.5.0.tar.gz', licence: 'Apache-2.0', libraries: /^lib(crypto|ssl)-3$/ },
  openh264: { version: '2.6.0', source: 'https://github.com/cisco/openh264/archive/v2.6.0.tar.gz', licence: 'BSD-2-Clause', libraries: /^openh264$/ },
  libvpx: { version: '1.14.1', source: 'https://github.com/webmproject/libvpx/archive/v1.14.1.tar.gz', licence: 'BSD-3-Clause', libraries: /^$/ },
  dav1d: { version: '1.4.1', source: 'https://download.videolan.org/pub/videolan/dav1d/1.4.1/dav1d-1.4.1.tar.xz', licence: 'BSD-2-Clause', libraries: /^dav1d$/ },
  opus: { ...xiph('opus', 'opus', '1.5.2', 'gz'), licence: 'BSD-3-Clause', libraries: /^opus$/ },
  libogg: { ...xiph('ogg', 'libogg', '1.3.5'), licence: 'BSD-3-Clause', libraries: /^ogg$/ },
  libvorbis: { ...xiph('vorbis', 'libvorbis', '1.3.7'), licence: 'BSD-3-Clause', libraries: /^vorbis(enc)?$/ },
  flac: { ...xiph('flac', 'flac', '1.4.3'), licence: 'BSD-3-Clause', libraries: /^flac$/ },
  libsrtp: { version: '2.8.0', source: 'https://github.com/cisco/libsrtp/archive/v2.8.0.tar.gz', licence: 'BSD-3-Clause', libraries: /^srtp2$/ },
  orc: { version: '0.4.42', source: 'https://gstreamer.freedesktop.org/src/orc/orc-0.4.42.tar.xz', licence: 'BSD-3-Clause', libraries: /^orc-0\.4$/ },
  pcre2: { version: '10.42', source: 'https://github.com/PhilipHazel/pcre2/releases/download/pcre2-10.42/pcre2-10.42.tar.bz2', licence: 'BSD-3-Clause', libraries: /^pcre2-8$/ },
  libffi: { version: '3.2.9999.5', source: 'https://gitlab.freedesktop.org/gstreamer/meson-ports/libffi/-/archive/meson-3.2.9999.5/libffi-meson-3.2.9999.5.tar.bz2', licence: 'MIT', libraries: /^ffi$/ },
  libxml2: { ...gnome('libxml2', '2.14.5'), licence: 'MIT', libraries: /^xml2$/ },
  libpsl: { version: '0.21.5', source: 'https://github.com/rockdaboot/libpsl/releases/download/0.21.5/libpsl-0.21.5.tar.gz', licence: 'MIT', libraries: /^psl$/ },
  nghttp2: { version: '1.61.0', source: 'https://github.com/nghttp2/nghttp2/releases/download/v1.61.0/nghttp2-1.61.0.tar.gz', licence: 'MIT', libraries: /^nghttp2$/ },
  sqlite3: { version: '3.49.1', source: 'https://sqlite.org/2025/sqlite-amalgamation-3490100.zip', licence: 'in the public domain', libraries: /^sqlite3$/ },
  zlib: { version: '1.3.1', source: 'https://zlib.net/fossils/zlib-1.3.1.tar.gz', licence: 'Zlib', libraries: /^z$/ },
  bzip2: { version: '1.0.8', source: 'https://sourceware.org/pub/bzip2/bzip2-1.0.8.tar.gz', licence: 'bzip2-1.0.6', libraries: /^bz2$/ },
  libpng: { version: '1.6.56', source: 'https://download.sourceforge.net/libpng/libpng-1.6.56.tar.xz', licence: 'libpng', libraries: /^png16$/ },
  'libjpeg-turbo': { version: '3.1.0', source: 'https://github.com/libjpeg-turbo/libjpeg-turbo/releases/download/3.1.0/libjpeg-turbo-3.1.0.tar.gz', licence: 'IJG and BSD-3-Clause', libraries: /^jpeg8$/ },
}

/** Microsoft's own, for whatever is built with its compiler. Its licence lets everyone pass them on with a program. */
export const runtime = ['msvcp140.dll', 'vcruntime140.dll', 'vcruntime140_1.dll']

/** What every Windows 10 and 11 has. */
export const windows = /^(api-ms-win-.*|advapi32|avrt|bcrypt|bcryptprimitives|cfgmgr32|combase|comctl32|comdlg32|crypt32|cryptbase|d2d1|d3d11|d3d12|dnsapi|dwmapi|dxgi|gdi32|hid|imm32|iphlpapi|kernel32|mf|mfplat|mfreadwrite|mmdevapi|msimg32|ncrypt|ntdll|ole32|oleaut32|opengl32|powrprof|propsys|psapi|rpcrt4|secur32|setupapi|shcore|shell32|shlwapi|ucrtbase|user32|userenv|usp10|uxtheme|version|winhttp|wininet|winmm|ws2_32|wtsapi32)\.dll$/
