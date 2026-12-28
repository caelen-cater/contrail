' The one session a receiver can have (section 11), and the orders to the player.
'
' rx.session: sid, mode, owner (an id), ownerName, title, state, error, media, wantsPlay, ordered (the last
' order to play or pause that the player has not confirmed), seekLater, mediaBy, overAt, stillSince, dataBy.
' rx.session.media: load, title, poster, mime, image, duration, live, seekable, position, positionAt.
'
' Orders: { what: "player", order: "open" | "load" | "play" | "pause" | "seek" | "volume" | "halt" | "close", ... }

sub rxOrder(rx as object, order as object)
    order.what = "player"
    rx.out.push(order)
end sub

function rxIsOver(session as object) as boolean
    return session.state = "ended" or session.state = "error"
end function

function rxNoSession() as object
    return rxRefusal("no_session", "there is no such session")
end function

' ------------------------------------------------------------------ who may do what. invalid is yes

function rxMayUse(rx as object, sid as dynamic) as dynamic
    if rx.session = invalid then return rxNoSession()
    if sid <> invalid
        if sid <> rx.session.sid then return rxNoSession()
    end if
    return invalid
end function

' First the sid, then who asks.
function rxMayOwn(rx as object, from as string, sid as string) as dynamic
    refusal = rxMayUse(rx, sid)
    if refusal <> invalid then return refusal
    if rx.session.owner <> from then return rxRefusal("busy", "someone else is casting", rx.session.ownerName)
    return invalid
end function

' play, pause and seek need something that is still going on.
function rxMayControl(rx as object, sid as dynamic) as dynamic
    refusal = rxMayUse(rx, sid)
    if refusal <> invalid then return refusal
    if rxIsOver(rx.session) or rx.session.media = invalid then return rxNoSession()
    return invalid
end function

function rxMayOpen(rx as object, from as string, body as object) as dynamic
    session = rx.session
    if session <> invalid
        if session.owner = from
            if session.sid = body["sid"] then return invalid
        else if not rxIsOver(session)
            named = false
            if body["takeover"] <> invalid then named = body["takeover"] = session.sid
            if not named then return rxRefusal("busy", "someone else is casting", session.ownerName)
        end if
    end if
    if body["mode"] <> "url" then return rxRefusal("not_supported", "this receiver only plays links")
    return invalid
end function

' ------------------------------------------------------------------ requests

sub rxOpen(rx as object, channel as object, body as object)
    if rx.session <> invalid
        if rx.session.owner = channel.peer and rx.session.sid = body["sid"] then return
        ' The old one goes while the new one stands ready, so that the code stays if the owner does.
        rxEnd(rx, "replaced", rx.session.owner = channel.peer, channel.peer)
    end if
    title = rxTitle(body["title"])
    rx.session = {
        sid: body["sid"], mode: "url", owner: channel.peer, ownerName: channel.name, title: title,
        state: "connecting", error: invalid, media: invalid, wantsPlay: true, ordered: invalid, seekLater: invalid,
        mediaBy: rx.now + 30000&, overAt: invalid, stillSince: invalid, dataBy: invalid
    }
    rxOrder(rx, { order: "open", sid: body["sid"], mode: "url", owner: channel.name, title: title })
end sub

function rxTitle(title as dynamic) as dynamic
    if title = invalid then return invalid
    title = textClean(title, 256)
    if title = "" then return invalid
    return title
end function

function rxLoad(rx as object, from as string, body as object) as dynamic
    refusal = rxMayOwn(rx, from, body["sid"])
    if refusal <> invalid then return refusal
    if body["url"] = invalid then return rxRefusal("bad_request", "the source does not fit the session's mode")
    if not isWebUrl(body["url"]) then return rxRefusal("bad_request", "the URL has to be http or https")
    if body["poster"] <> invalid
        if not isWebUrl(body["poster"]) then return rxRefusal("bad_request", "the poster has to be http or https")
    end if
    mime = body["mime"]
    if mime = invalid
        mime = mimeOfPicture(body["url"])
    else
        known = false
        for each listed in rx.caps["mime"]
            known = known or listed = mimeEssence(mime)
        end for
        if not known then return rxRefusal("format", "this receiver does not play that type")
    end if
    session = rx.session
    title = rxTitle(body["title"])
    if title = invalid then title = session.title
    startAt = 0&
    if body["startAt"] <> invalid then startAt = body["startAt"]
    image = false
    if mime <> invalid then image = Left(mimeEssence(mime), 6) = "image/"
    session.media = {
        load: rx.nextLoad, title: title, poster: body["poster"], mime: mime, image: image,
        duration: invalid, live: false, seekable: false, position: startAt, positionAt: rx.now
    }
    rx.nextLoad = rx.nextLoad + 1
    paused = false
    if body["paused"] <> invalid then paused = body["paused"]
    session.mediaBy = invalid
    session.wantsPlay = not paused
    session.ordered = invalid
    session.seekLater = invalid
    ' From loading to loading is a new start too.
    session.state = "connecting"
    rxEnter(rx, "loading")
    order = { order: "load", load: session.media.load, sid: session.sid, url: body["url"], mime: mime, title: title }
    order.append({ poster: body["poster"], startAt: startAt, paused: paused, image: image })
    rxOrder(rx, order)
    return invalid
end function

function rxPlay(rx as object, sid as dynamic, play as boolean) as dynamic
    refusal = rxMayControl(rx, sid)
    if refusal <> invalid then return refusal
    if rx.session.media.image and not play then return rxRefusal("not_supported", "a still image cannot be paused")
    rx.session.wantsPlay = play
    rxSteer(rx)
    return invalid
end function

function rxSeek(rx as object, sid as dynamic, position as longinteger) as dynamic
    refusal = rxMayControl(rx, sid)
    if refusal <> invalid then return refusal
    media = rx.session.media
    if rx.session.state = "loading" or rx.session.state = "buffering"
        rx.session.seekLater = position
        return invalid
    end if
    if not media.seekable then return rxRefusal("not_supported", "this cannot seek")
    if media.duration <> invalid
        if position > media.duration then position = media.duration
    end if
    rxOrder(rx, { order: "seek", position: position })
    return invalid
end function

function rxVolume(rx as object, body as object) as dynamic
    works = false
    if fieldIs(rx.caps, "volume", "bool") then works = rx.caps["volume"]
    if not works then return rxRefusal("not_supported", "this receiver has no volume")
    if body["level"] <> invalid then rx.volume.level = body["level"]
    if body["muted"] <> invalid then rx.volume.muted = body["muted"]
    rxOrder(rx, { order: "volume", level: rx.volume.level, muted: rx.volume.muted })
    return invalid
end function

' Ends the session and says so to its owner, unless it is what the owner asked for. successor is who opens
' another in its place: then the code stays the same if that is the same device.
sub rxEnd(rx as object, reason as string, asked as boolean, successor = "" as string)
    session = rx.session
    if session = invalid then return
    rx.session = invalid
    rxOrder(rx, { order: "close", sid: session.sid, reason: reason })
    if not asked
        for each channel in rx.channels
            if channel.peer = session.owner and channel.standing = "accepted"
                rxSay(rx, channel, "session.close", { sid: session.sid, reason: reason })
            end if
        end for
    end if
    if rx.policy.rotateCode and successor <> session.owner then rxReplaceOffer(rx)
end sub

' ------------------------------------------------------------------ the player

sub rxEnter(rx as object, state as string)
    session = rx.session
    if session.state = state then return
    session.state = state
    session.stillSince = invalid
    if state = "paused" then session.stillSince = rx.now
    if state = "playing" and session.media <> invalid
        if session.media.image then session.stillSince = rx.now
    end if
    session.dataBy = invalid
    if state = "loading" or state = "buffering" then session.dataBy = rx.now + 30000&
    session.overAt = invalid
    if state = "ended" then session.overAt = rx.now + 3000&
    if state = "error" then session.overAt = rx.now + 10000& else session.error = invalid
    if rxIsOver(session) then session.seekLater = invalid
end sub

sub rxFail(rx as object, code as string, text as string)
    rxEnter(rx, "error")
    rx.session.error = { code: code, message: text }
end sub

' Makes the player do what senders want.
sub rxSteer(rx as object)
    session = rx.session
    if session.state <> "playing" and session.state <> "paused" then return
    if session.media = invalid then return
    if session.media.image then return
    now = session.state = "playing"
    if session.ordered <> invalid then now = session.ordered
    if now = session.wantsPlay then return
    session.ordered = session.wantsPlay
    if session.wantsPlay then rxOrder(rx, { order: "play" }) else rxOrder(rx, { order: "pause" })
end sub

' What the player is doing. report: state ("loading", "playing", "paused", "buffering", "ended" or "error"),
' and any of load, position, duration, live, seekable and error { code, message }.
sub rxPlayer(rx as object, now as longinteger, report as object)
    rx.now = now
    rxPlayerReport(rx, report)
    rxAfter(rx)
end sub

sub rxPlayerReport(rx as object, report as object)
    session = rx.session
    if session = invalid then return
    if rxIsOver(session) then return
    media = session.media
    if media = invalid
        ' Nothing is loaded, so there is nothing to report but a failure.
        if report.state = "error" then rxFail(rx, report.error.code, report.error.message)
        return
    end if
    ' A late word about something else.
    if report.load <> invalid
        if report.load <> media.load then return
    end if
    if report.live <> invalid then media.live = report.live
    if report.duration <> invalid then media.duration = report.duration
    if media.live then media.duration = invalid
    if report.seekable <> invalid then media.seekable = report.seekable else media.seekable = media.seekable or media.duration <> invalid
    if report.position <> invalid
        media.position = report.position
    else if session.state = "playing"
        media.position = media.position + rx.now - media.positionAt
    end if
    media.positionAt = rx.now
    if report.state = "error"
        rxFail(rx, report.error.code, report.error.message)
        return
    end if
    if report.state = "playing" or report.state = "paused"
        playing = report.state = "playing"
        moved = (session.state = "playing" or session.state = "paused") and session.state <> report.state
        if session.ordered = invalid
            ' Someone used the remote.
            if moved then session.wantsPlay = playing
        else if session.ordered = playing
            session.ordered = invalid
        end if
    end if
    rxEnter(rx, report.state)
    if (report.state = "playing" or report.state = "paused") and session.seekLater <> invalid
        position = session.seekLater
        session.seekLater = invalid
        if media.seekable then rxOrder(rx, { order: "seek", position: position })
    end if
    rxSteer(rx)
end sub

' Some media data has come.
sub rxPlayerData(rx as object, now as longinteger)
    if rx.session <> invalid
        if rx.session.dataBy <> invalid then rx.session.dataBy = now + 30000&
    end if
end sub

sub rxStageTick(rx as object)
    session = rx.session
    if session = invalid then return
    if session.overAt <> invalid
        if session.overAt <= rx.now
            rxEnd(rx, session.state, false)
            return
        end if
    end if
    late = false
    if session.mediaBy <> invalid then late = session.mediaBy <= rx.now
    if session.stillSince <> invalid then late = late or session.stillSince + 3600000& <= rx.now
    if late
        rxEnd(rx, "timeout", false)
        return
    end if
    if session.dataBy <> invalid
        if session.dataBy <= rx.now
            rxFail(rx, "load_failed", "no data came for 30 seconds")
            rxOrder(rx, { order: "halt", code: "load_failed" })
        end if
    end if
end sub

' ------------------------------------------------------------------ addresses and types

function isWebUrl(url as string) as boolean
    lower = LCase(url)
    size = 0
    if Left(lower, 7) = "http://" then size = 7
    if Left(lower, 8) = "https://" then size = 8
    b = bytesFromText(url)
    if size = 0 or b.Count() > 8192 or b.Count() <= size then return false
    for i = 0 to b.Count() - 1
        if b[i] <= 32 or b[i] = 127 then return false
    end for
    return b[size] <> 47
end function

function mimeEssence(mime as string) as string
    at = Instr(1, mime, ";")
    if at > 0 then mime = Left(mime, at - 1)
    return LCase(mime.Trim())
end function

' Nobody presses stop on a picture, so one has to be known when the sender does not say.
function mimeOfPicture(url as string) as dynamic
    for each mark in ["?", "#"]
        at = Instr(1, url, mark)
        if at > 0 then url = Left(url, at - 1)
    end for
    url = LCase(url)
    types = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif", bmp: "image/bmp" }
    for each ending in types
        if Right(url, Len(ending) + 1) = "." + ending then return types[ending]
    end for
    return invalid
end function
