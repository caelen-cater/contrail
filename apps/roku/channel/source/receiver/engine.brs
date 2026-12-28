' The receiver: one display and all its senders (PROTOCOL.md, sections 5, 6 and 8 to 11).
'
' Nothing in this folder touches a socket, a clock or a screen. Whoever drives it (ReceiverTask on a Roku,
' test/receiver.mjs in Node) says what happened, with the time in milliseconds, and then does what is in rx.out:
'
'   { what: "open", socket, url }                    open a WebSocket, then rxOpened or rxClosed
'   { what: "send", socket, bytes } or { .., text }  write a frame
'   { what: "close", socket, code }                  close it. The engine wants to hear no more about it
'   { what: "post", id, url, token, body }           an HTTP request, then rxPosted
'   { what: "store", text }                          keep this in place of the last one, before what follows
'   { what: "relay" | "offer" | "prompt" | "promptClosed" | "player" | "status" | "devices", ... }  news
'
' options: identity, name, app, caps, policy, relay (an address or invalid), addresses, volume, typedCodes.
' policy: approval ("onscreen", "open" or "allowlist"), rotateCode, remember.

function rxNew(options as object, kept as dynamic, now as longinteger, wall as longinteger) as object
    rx = {
        identity: options.identity, id: options.identity.id, name: options.name, app: options.app, caps: options.caps,
        policy: options.policy, relay: options.relay, addresses: options.addresses, volume: options.volume,
        now: now, wallOffset: wall - now, out: [],

        link: rxLinkNew(), relayState: "none",
        direct: [], nextDirect: 1,

        typedCodes: options.typedCodes, secret: randomBytes(16), serial: 1, offerMade: now,
        code: invalid, codeSerial: 1, codeReplaced: invalid, registered: invalid,
        wantNewCode: false, codeInFlight: invalid, codeAt: invalid, codeBackoff: 1000&,

        budget: rxBudgetFull(), paired: [], guests: [], dirty: false,
        exchanges: [], handshakes: [], channels: [], hinted: {}, ephemerals: [],

        queue: [], prompt: invalid, quietUntil: 0&, nextPrompt: 1, validFrom: 0,

        session: invalid, nextLoad: 1,
        rev: 1, published: invalid, publishedAt: now, shown: ""
    }
    rxRestore(rx, kept, wall)
    rx.published = rxStatus(rx)
    rxStartRelay(rx)
    rxAfter(rx)
    return rx
end function

sub rxStartRelay(rx as object)
    if rx.relay = invalid
        rxRelayIs(rx, "none")
        rxMakeLocalCode(rx)
    else
        rx.link.state = "waiting"
        rx.link.at = rx.now
        rxRelayIs(rx, "connecting")
        rxLinkTick(rx)
    end if
end sub

' ------------------------------------------------------------------ what people on this side want

' Answers the prompt with this id. "always" pairs, "once" makes a guest, "no" turns down.
sub rxAnswer(rx as object, now as longinteger, id as integer, answer as string)
    rx.now = now
    if rx.prompt <> invalid
        if rx.prompt.id = id
            if answer = "no" then rxTurnDown(rx, "declined") else rxAccept(rx, rx.prompt.device, answer = "always")
        end if
    end if
    rxAfter(rx)
end sub

' Senders that wait are let in or refused if the new rules say so.
sub rxSetPolicy(rx as object, now as longinteger, policy as object)
    rx.now = now
    rx.policy = policy
    if policy.approval <> "onscreen"
        for each device in rxWaitingDevices(rx)
            if policy.approval = "open" then rxAccept(rx, device, false) else rxDeny(rx, device, "policy")
        end for
    end if
    rxAfter(rx)
end sub

sub rxSetName(rx as object, now as longinteger, name as string)
    rx.now = now
    rx.name = name
    rxAfter(rx)
end sub

sub rxSetRelay(rx as object, now as longinteger, relay as dynamic)
    rx.now = now
    rxLinkDisconnect(rx)
    rxRelayLost(rx)
    rx.relay = relay
    rx.registered = invalid
    rx.codeInFlight = invalid
    rx.dirty = true
    rxStartRelay(rx)
    rxReplaceOffer(rx)
    rxAfter(rx)
end sub

sub rxSetAddresses(rx as object, now as longinteger, addresses as object)
    rx.now = now
    rx.addresses = addresses
    rxAfter(rx)
end sub

' A new code and link now. Whoever used the old ones and has not asked for anything yet needs them.
sub rxRotate(rx as object, now as longinteger)
    rx.now = now
    rxReplaceOffer(rx)
    rx.validFrom = rx.serial
    for each channel in rx.channels
        if channel.silentUntil <> invalid then channel.silentUntil = now
    end for
    rxExpireSilent(rx)
    rxAfter(rx)
end sub

' Someone on this side ends the cast.
sub rxEndSession(rx as object, now as longinteger)
    rx.now = now
    if rx.session <> invalid
        owner = rx.session.owner
        rxEnd(rx, "receiver", false)
        rxEndGrant(rx, owner)
    end if
    rxAfter(rx)
end sub

sub rxForgetDevice(rx as object, now as longinteger, id as string)
    rx.now = now
    if rx.session <> invalid
        if rx.session.owner = id then rxEnd(rx, "receiver", false)
    end if
    rxForget(rx, id)
    rxAfter(rx)
end sub

' Typed codes are allowed again after too many wrong ones.
sub rxResetGuesses(rx as object, now as longinteger)
    rx.now = now
    rx.budget = rxBudgetFull()
    rx.dirty = true
    rxAfter(rx)
end sub

' The channel is closing.
sub rxShutDown(rx as object, now as longinteger)
    rx.now = now
    for each channel in rx.channels
        rxSay(rx, channel, "bye", { reason: "shutdown" })
    end for
    rx.channels = []
    for each direct in rx.direct
        rx.out.push({ what: "close", socket: direct.socket, code: 1001 })
    end for
    rx.direct = []
    rxLinkDisconnect(rx)
    rxStore(rx)
end sub

' ------------------------------------------------------------------ what happened

sub rxOpened(rx as object, now as longinteger, socket as integer)
    rx.now = now
    rxLinkOpened(rx, socket)
    rxAfter(rx)
end sub

' code is 0 when there was none.
sub rxClosed(rx as object, now as longinteger, socket as integer, code as integer)
    rx.now = now
    at = rxDirectAt(rx, socket)
    if at >= 0
        rx.direct.Delete(at)
        rxSocketLost(rx, socket)
    else
        rxLinkClosed(rx, socket, code)
    end if
    rxAfter(rx)
end sub

' A sender has connected to this device's own port. Gives the name of its socket, or 0 when there is no room.
function rxAcceptDirect(rx as object, now as longinteger) as integer
    rx.now = now
    if rx.direct.Count() >= 32
        ' The one that nobody uses, and has been silent the longest, makes room.
        oldest = invalid
        for each direct in rx.direct
            used = false
            for each channel in rx.channels
                if channel.socket = direct.socket then used = true
            end for
            if not used
                if oldest = invalid then oldest = direct
                if direct.heardAt < oldest.heardAt then oldest = direct
            end if
        end for
        if oldest = invalid then return 0
        rxCloseDirect(rx, oldest.socket, 4008)
    end if
    ' Direct sockets have odd numbers, and the relay's have even ones.
    socket = rx.nextDirect
    rx.nextDirect = socket + 2
    rx.direct.push({ socket: socket, heardAt: now })
    return socket
end function

sub rxText(rx as object, now as longinteger, socket as integer, text as string)
    rx.now = now
    at = rxDirectAt(rx, socket)
    if at < 0
        if socket = rx.link.socket and text = "pong" then rx.link.pongBy = invalid
    else if text = "ping"
        rx.direct[at].heardAt = now
        rx.out.push({ what: "send", socket: socket, text: "pong" })
    else
        rxCloseDirect(rx, socket, 4000)
    end if
    rxAfter(rx)
end sub

sub rxBinary(rx as object, now as longinteger, socket as integer, b as object)
    rx.now = now
    at = rxDirectAt(rx, socket)
    envelope = envelopeDecode(b)
    if at >= 0
        rx.direct[at].heardAt = now
        if envelope <> invalid
            rxEnvelope(rx, socket, envelope)
        else if b.Count() > 65536
            rxCloseDirect(rx, socket, 4009)
        else
            rxCloseDirect(rx, socket, 4000)
        end if
    else if envelope <> invalid
        rxLinkEnvelope(rx, socket, envelope)
    end if
    rxAfter(rx)
end sub

' status is 0 when there was no answer, and retryAfter in seconds.
sub rxPosted(rx as object, now as longinteger, id as integer, status as integer, retryAfter as integer, body as string)
    rx.now = now
    rxLinkPosted(rx, id, status, retryAfter, body)
    rxAfter(rx)
end sub

' Four times a second or so.
sub rxTick(rx as object, now as longinteger)
    rx.now = now
    rxLinkTick(rx)
    rxStageTick(rx)
    if rx.policy.rotateCode and now >= rx.offerMade + 3600000& then rxReplaceOffer(rx)
    if rxBudgetRefill(rx.budget, now) then rx.dirty = true
    rxDropOld(rx.exchanges, now)
    rxDropOld(rx.handshakes, now)
    for i = rx.direct.Count() - 1 to 0 step -1
        if rx.direct[i].heardAt + 90000& <= now then rxCloseDirect(rx, rx.direct[i].socket, 4002)
    end for
    rxExpireSilent(rx)
    i = 0
    while i < rx.channels.Count()
        if rxIsDead(rx.channels[i], now) then rxDropChannel(rx, rx.channels[i]) else i = i + 1
    end while
    if rx.prompt <> invalid
        if rx.prompt.until <= now then rxTurnDown(rx, "timeout")
    end if
    for i = rx.guests.Count() - 1 to 0 step -1
        since = rx.guests[i].idleSince
        if since <> invalid
            if since + 600000& <= now then rxEndGrant(rx, rx.guests[i].id)
        end if
    end for
    rxAfter(rx)
end sub

' One piece of work that nobody waits for yet: half of a typed code's key exchange, or a key pair for the
' next handshake. Call it while nothing else is waiting. Gives whether there was anything to do.
function rxIdle(rx as object) as boolean
    for each exchange in rx.exchanges
        if exchange.psk = invalid
            rxExchangeKey(exchange)
            return true
        end if
    end for
    if rx.ephemerals.Count() < 3
        rx.ephemerals.push(rxNewKeyPair())
        return true
    end if
    return false
end function

function rxNewKeyPair() as object
    secret = randomBytes(32)
    return { secret: secret, public: x25519Public(secret) }
end function

function rxTakeEphemeral(rx as object) as object
    if rx.ephemerals.Count() > 0 then return rx.ephemerals.Shift()
    return rxNewKeyPair()
end function

' The end of every call: what follows from what has changed.
sub rxAfter(rx as object)
    rxAskNext(rx)
    for each guest in rx.guests
        casts = false
        if rx.session <> invalid then casts = rx.session.owner = guest.id
        if casts
            guest.idleSince = invalid
        else if guest.idleSince = invalid
            guest.idleSince = rx.now
        end if
    end for
    rxRegisterCode(rx)
    rxPublish(rx)
    rxShowOffer(rx)
    if rx.dirty
        rxStore(rx)
    end if
end sub

' ------------------------------------------------------------------ sockets

function rxDirectAt(rx as object, socket as integer) as integer
    for i = 0 to rx.direct.Count() - 1
        if rx.direct[i].socket = socket then return i
    end for
    return -1
end function

sub rxCloseDirect(rx as object, socket as integer, code as integer)
    at = rxDirectAt(rx, socket)
    if at >= 0 then rx.direct.Delete(at)
    rx.out.push({ what: "close", socket: socket, code: code })
    rxSocketLost(rx, socket)
end sub

sub rxSocketLost(rx as object, socket as integer)
    for each channel in rx.channels
        if channel.socket = socket and channel.lostAt = invalid then channel.lostAt = rx.now
    end for
end sub

function rxIsRelayed(channel as object) as boolean
    return (channel.socket and 1) = 0
end function

sub rxRelayIs(rx as object, state as string)
    if rx.relayState <> state
        rx.relayState = state
        rx.out.push({ what: "relay", state: state })
    end if
end sub

' The relay cannot be reached, whatever the reason.
sub rxRelayLost(rx as object)
    for each channel in rx.channels
        if rxIsRelayed(channel) and channel.lostAt = invalid then channel.lostAt = rx.now
    end for
end sub

' Signed in, perhaps again (section 9.5).
sub rxRelayBack(rx as object, peers as object)
    rxRelayIs(rx, "online")
    rx.codeAt = rx.now
    for each channel in rx.channels
        here = false
        for each peer in peers
            if kindOf(peer) = "text" then here = here or peer = channel.peer
        end for
        if here and rxIsRelayed(channel)
            channel.socket = rx.link.socket
            channel.lostAt = invalid
            rxSayStanding(rx, channel)
            if channel.standing = "accepted" then rxSayStatus(rx, channel, invalid)
        end if
    end for
end sub

sub rxPeer(rx as object, id as string, online as boolean)
    for each channel in rx.channels
        if channel.peer = id and rxIsRelayed(channel)
            if online
                channel.socket = rx.link.socket
                channel.lostAt = invalid
            else if channel.lostAt = invalid
                channel.lostAt = rx.now
            end if
        end if
    end for
end sub

sub rxDispatch(rx as object, socket as integer, envelope as object)
    if (socket and 1) = 0
        if rx.link.state <> "online" or rx.link.socket <> socket then return
    else if rxDirectAt(rx, socket) < 0
        return
    end if
    rx.out.push({ what: "send", socket: socket, bytes: envelopeEncode(envelope) })
end sub

sub rxSendTo(rx as object, socket as integer, peer as string, kind as string, ch as object, body as object)
    rxDispatch(rx, socket, { v: 1, from: rx.id, to: peer, type: kind, seq: 0, ch: ch, body: cborEncode(body) })
end sub

' An unauthenticated bye.
sub rxHint(rx as object, socket as integer, peer as string, ch as object, reason as string)
    body = cborMap()
    body["reason"] = reason
    if reason = "rate_limited" then body["retryAfter"] = (rxBudgetWait(rx.budget, rx.now) + 999&) \ 1000&
    if reason = "unsupported" then body["proto"] = [1]
    rxSendTo(rx, socket, peer, "bye", ch, body)
end sub

' One that a stranger can provoke, and so gets once a second at most.
sub rxHintSeldom(rx as object, socket as integer, peer as string, ch as object, reason as string)
    for each id in rx.hinted.Keys()
        if rx.hinted[id] + 1000& <= rx.now then rx.hinted.Delete(id)
    end for
    if rx.hinted.DoesExist(peer) or rx.hinted.Count() >= 256 then return
    rx.hinted[peer] = rx.now
    rxHint(rx, socket, peer, ch, reason)
end sub

sub rxEnvelope(rx as object, socket as integer, envelope as object)
    if envelope.to <> rx.id or envelope.from = rx.id or envelope.ch = invalid then return
    if not isDeviceId(envelope.from) then return
    if envelope.v <> 1 and envelope.type <> "bye"
        rxHintSeldom(rx, socket, envelope.from, envelope.ch, "unsupported")
        return
    end if
    if envelope.type = "msg"
        rxMsg(rx, socket, envelope)
    else if envelope.type = "bye"
        rxChannelHint(rx, envelope.from, envelope.ch)
    else if envelope.type = "pake.a" or envelope.type = "hs.1" or envelope.type = "hs.3"
        ' What a handshake needs is short. More than that is somebody wasting this device's time.
        if envelope.body.Count() > 4096 then return
        body = cborDecodeMap(envelope.body)
        if body = invalid then return
        if envelope.type = "pake.a"
            rxPakeA(rx, socket, envelope.from, envelope.ch, body)
        else if envelope.type = "hs.1"
            rxHs1(rx, socket, envelope.from, envelope.ch, body)
        else
            rxHs3(rx, socket, envelope.from, envelope.ch, body)
        end if
    end if
end sub

' ------------------------------------------------------------------ status

' Everything a status says, for the owner of the session.
function rxStatus(rx as object) as object
    status = { rev: rx.rev, state: "idle", volume: { level: rx.volume.level, muted: rx.volume.muted } }
    session = rx.session
    if session = invalid then return status
    status.state = session.state
    status.session = { sid: session.sid, mode: session.mode, owner: { id: session.owner, name: session.ownerName } }
    status.error = session.error
    media = session.media
    if media = invalid then return status
    shown = { position: 0&, live: media.live and not media.image, seekable: media.seekable and not media.image }
    shown.title = media.title
    shown.poster = media.poster
    shown.mime = media.mime
    if not media.image
        shown.position = media.position
        if session.state = "playing" then shown.position = shown.position + rx.now - media.positionAt
        if media.duration <> invalid
            shown.duration = media.duration
            if shown.position > media.duration then shown.position = media.duration
        end if
    end if
    status.media = shown
    return status
end function

' Sends status when something in it has changed, and now and then while something plays (section 10.5).
sub rxPublish(rx as object)
    status = rxStatus(rx)
    last = rx.published
    elapsed = rx.now - rx.publishedAt
    position = 0&
    expected = 0&
    slack = 0&
    if status.media <> invalid then position = status.media.position
    if last.media <> invalid then expected = last.media.position
    moves = false
    if last.state = "playing" and status.state = "playing" then moves = not rx.session.media.image
    if moves
        ' Where senders think it is by now, give or take what nobody notices.
        expected = expected + elapsed
        slack = 1500&
        if status.media.duration <> invalid
            if expected > status.media.duration then expected = status.media.duration
        end if
    end if
    apart = position - expected
    if apart < 0 then apart = -apart
    changed = apart > slack or rxStatusText(status) <> rxStatusText(last)
    overdue = status.state = "playing" and elapsed >= 9000&
    if not changed and not overdue then return
    ' Four a second at most, and never without the last one: rxTick comes back here.
    if changed and not overdue and elapsed < 250& then return
    rx.rev = rx.rev + 1
    status.rev = rx.rev
    rx.published = status
    rx.publishedAt = rx.now
    for each channel in rx.channels
        if channel.standing = "accepted" then rxSayStatus(rx, channel, invalid)
    end for
    rx.out.push({ what: "status", status: status })
end sub

' Everything but rev and position, to compare.
function rxStatusText(status as object) as string
    text = status.state + "|" + status.volume.level.ToStr() + "|" + FormatJson(status.volume.muted) + "|"
    if status.session <> invalid then text = text + status.session.sid + "|"
    if status.error <> invalid then text = text + status.error.code + "|" + status.error.message + "|"
    if status.media <> invalid
        media = status.media
        for each field in [media.title, media.poster, media.mime]
            if field <> invalid then text = text + field
            text = text + "|"
        end for
        if media.duration <> invalid then text = text + media.duration.ToStr()
        text = text + FormatJson([media.live, media.seekable])
    end if
    return text
end function

' The poster is only for the session's owner.
sub rxSayStatus(rx as object, channel as object, re as dynamic)
    status = rxStatus(rx)
    if status.media <> invalid
        if channel.peer <> rx.session.owner then status.media.poster = invalid
    end if
    rxSay(rx, channel, "status", status, re)
end sub

' What there is to do now. The list is the caller's from here on.
function rxTakeOut(rx as object) as object
    out = rx.out
    rx.out = []
    return out
end function
