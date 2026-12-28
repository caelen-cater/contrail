#!/bin/sh
# Says what Apple's site and the server need, from Signing.xcconfig.
set -eu
cd "$(dirname "$0")/.."
read_it() { sed -n "s/^$1 *= *//p" Signing.xcconfig | tr -d ' '; }
team=$(read_it DEVELOPMENT_TEAM) id=$(read_it CONTRAIL_ID) site=$(read_it CONTRAIL_SITE)
[ -n "$team" ] || echo 'DEVELOPMENT_TEAM in apps/apple/Signing.xcconfig is empty. Without it nothing can be signed.' >&2
cat <<SAY
Names at https://developer.apple.com/account/resources/identifiers. Xcode makes them the first time it signs.

  $id             iPhone, iPad, Mac and Apple TV    Associated Domains, Keychain Sharing
  $id.broadcast   sends the screen before iOS 27     Keychain Sharing
  $id.share       "Send to Contrail"                 Keychain Sharing

For the server, so that links open in the app (APPLE_APP_SITE_ASSOCIATION in relay/cloudflare/wrangler.toml):

  {"applinks":{"details":[{"appIDs":["${team:-TEAM}.$id"],"components":[{"/":"/c/*","comment":"The code of a display"}]}]}}

Apple fetches it from https://$site/.well-known/apple-app-site-association when the app is installed.
SAY
