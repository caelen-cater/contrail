' Channels and the messages in them (sections 9.4 to 10).

' Encrypts and sends a message, unless the sender's socket is gone. re is the id it answers, or invalid.
sub rxSay(rx as object, channel as object, kind as string, body as object, re = invalid as dynamic, id = invalid as dynamic)
    if channel.lostAt <> invalid then return
    sealed = transportSeal(channel.transport, messageEncode({ type: kind, id: id, re: re, body: body }))
    rxDispatch(rx, channel.socket, { v: 1, from: rx.id, to: channel.peer, type: "msg", seq: sealed.seq, ch: channel.ch, body: sealed.body })
end sub

' Answers a request. A message without an id wants no answer.
sub rxReply(rx as object, channel as object, message as object, kind as string)
    if message.id <> invalid then rxSay(rx, channel, kind, {}, message.id)
end sub

sub rxRefuse(rx as object, channel as object, message as object, refusal as object)
    if message.id <> invalid then rxSay(rx, channel, "error", refusal, message.id)
end sub

' What an error message says. owner is the name of whoever is casting, with "busy".
function rxRefusal(code as string, text as string, owner = invalid as dynamic) as object
    return { code: code, message: text, owner: owner }
end function

sub rxMsg(rx as object, socket as integer, envelope as object)
    at = rxAt(rx.channels, envelope.from, envelope.ch)
    if at < 0
        rxHintSeldom(rx, socket, envelope.from, envelope.ch, "unknown_channel")
        return
    end if
    channel = rx.channels[at]
    plain = transportOpen(channel.transport, envelope.seq, envelope.body)
    if plain = invalid then return
    channel.socket = socket
    channel.lostAt = invalid
    channel.heardAt = rx.now
    channel.probeBy = invalid
    channel.halfOpenUntil = invalid
    if channel.fresh
        channel.fresh = false
        for each device in rx.paired
            if device.id = channel.peer
                device.seenAt = rx.now + rx.wallOffset
                rx.dirty = true
            end if
        end for
        rxMakeRoom(rx, channel)
    end if
    message = messageDecode(plain)
    if message = invalid then return
    if rxFieldsAreRight(message.type, message.body)
        rxRead(rx, channel, message)
    else
        rxRefuse(rx, channel, message, rxRefusal("bad_request", "a field of " + message.type + " is missing or malformed"))
    end if
end sub

' Section 10.3, for what a sender may send.
function rxFieldsAreRight(kind as string, body as object) as boolean
    if kind = "hello"
        if not fieldIs(body, "name", "text") or not fieldIs(body, "kind", "text") or not fieldIs(body, "app", "text") then return false
        if not fieldIs(body, "proto", "list") then return false
        for each version in body["proto"]
            if kindOf(version) <> "int" then return false
        end for
        return true
    else if kind = "pair.answer"
        return fieldIs(body, "number", "text")
    else if kind = "caps"
        return fieldIs(body, "modes", "list")
    else if kind = "session.open"
        return isSid(body, "sid") and fieldIs(body, "mode", "text") and fieldMayBe(body, "title", "text") and (not body.DoesExist("takeover") or isSid(body, "takeover"))
    else if kind = "session.close"
        return isSid(body, "sid") and fieldIs(body, "reason", "text")
    else if kind = "media.load"
        if not isSid(body, "sid") or not fieldMayBe(body, "mime", "text") or not fieldMayBe(body, "title", "text") then return false
        if not fieldMayBe(body, "poster", "text") or not fieldMayBe(body, "startAt", "uint") or not fieldMayBe(body, "paused", "bool") then return false
        if fieldIs(body, "url", "text") then return not body.DoesExist("file")
        return fieldIs(body, "file", "map") and not body.DoesExist("url")
    else if kind = "play" or kind = "pause" or kind = "stop"
        return not body.DoesExist("sid") or isSid(body, "sid")
    else if kind = "seek"
        return fieldIs(body, "position", "uint") and (not body.DoesExist("sid") or isSid(body, "sid"))
    else if kind = "volume"
        if not fieldMayBe(body, "level", "uint") or not fieldMayBe(body, "muted", "bool") then return false
        if not body.DoesExist("level") then return body.DoesExist("muted")
        return body["level"] <= 100
    else if kind = "rtc.offer"
        return isSid(body, "sid") and fieldIs(body, "gen", "uint") and fieldIs(body, "sdp", "text")
    else if kind = "rtc.ice"
        return isSid(body, "sid") and fieldIs(body, "gen", "uint") and fieldIs(body, "candidate", "text")
    else if kind = "error"
        return fieldIs(body, "code", "text")
    else if kind = "bye"
        return fieldIs(body, "reason", "text")
    end if
    return true
end function

function isSid(body as object, key as string) as boolean
    if not fieldIs(body, key, "text") then return false
    sid = body[key]
    if Len(sid) < 8 or Len(sid) > 32 then return false
    return textIsMadeOf(sid, "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_")
end function

sub rxRead(rx as object, channel as object, message as object)
    kind = message.type
    accepted = channel.standing = "accepted"
    if kind = "hello"
        rxHello(rx, channel, message)
    else if kind = "ping" or kind = "caps"
        rxReply(rx, channel, message, "ok")
    else if kind = "bye"
        rxDropChannel(rx, channel)
    else if kind = "ok" or kind = "error"
        ' The answer to a ping, which has done its work by arriving.
        return
    else if kind = "pair.answer"
        ' No number is ever asked for here.
        if rxGrant(rx, channel.peer) <> ""
            rxReply(rx, channel, message, "ok")
        else
            rxRefuse(rx, channel, message, rxRefusal("not_supported", "there is no number to give"))
        end if
    else if not accepted
        rxRefuse(rx, channel, message, rxRefusal("not_approved", "this device has not been accepted"))
    else if kind = "status.get"
        rxSayStatus(rx, channel, message.id)
    else if kind = "pair.forget"
        rxReply(rx, channel, message, "ok")
        if rx.session <> invalid
            if rx.session.owner = channel.peer then rxEnd(rx, "done", true)
        end if
        rxForget(rx, channel.peer)
    else
        rxRequest(rx, channel, message)
    end if
end sub

' Requests about the session. The answer goes out before the news that follow from it.
sub rxRequest(rx as object, channel as object, message as object)
    kind = message.type
    body = message.body
    refusal = invalid
    over = ""
    if kind = "session.open"
        refusal = rxMayOpen(rx, channel.peer, body)
    else if kind = "session.close"
        refusal = rxMayOwn(rx, channel.peer, body["sid"])
        over = "done"
    else if kind = "stop"
        refusal = rxMayUse(rx, body["sid"])
        over = "stopped"
    else if kind = "media.load"
        refusal = rxLoad(rx, channel.peer, body)
    else if kind = "play" or kind = "pause"
        refusal = rxPlay(rx, body["sid"], kind = "play")
    else if kind = "seek"
        refusal = rxSeek(rx, body["sid"], body["position"])
    else if kind = "volume"
        refusal = rxVolume(rx, body)
    else if kind = "rtc.offer" or kind = "rtc.ice"
        refusal = rxMayOwn(rx, channel.peer, body["sid"])
        if refusal = invalid then refusal = rxRefusal("not_supported", "this receiver only plays links")
    else
        refusal = rxRefusal("unsupported", "this receiver does not know that request")
    end if
    if refusal <> invalid
        rxRefuse(rx, channel, message, refusal)
        return
    end if
    rxReply(rx, channel, message, "ok")
    if kind = "session.open"
        rxOpen(rx, channel, body)
    else if over <> ""
        ' Its owner needs no news of what it asked for itself.
        rxEnd(rx, over, rx.session.owner = channel.peer)
    end if
end sub

' An unauthenticated bye. Anyone could have written it, and the channel itself knows better.
sub rxChannelHint(rx as object, from as string, ch as object)
    for each list in [rx.exchanges, rx.handshakes]
        at = rxAt(list, from, ch)
        if at >= 0 then list.Delete(at)
    end for
    at = rxAt(rx.channels, from, ch)
    if at < 0 then return
    channel = rx.channels[at]
    if channel.fresh or channel.probeBy <> invalid then return
    channel.probeBy = rx.now + 5000&
    rxSay(rx, channel, "ping", {}, invalid, channel.nextId)
    channel.nextId = channel.nextId + 1
end sub

function rxIsDead(channel as object, now as longinteger) as boolean
    if channel.halfOpenUntil <> invalid
        if channel.halfOpenUntil <= now then return true
    end if
    if channel.probeBy <> invalid
        if channel.probeBy <= now then return true
    end if
    if channel.lostAt <> invalid
        if channel.lostAt + 60000& <= now then return true
    end if
    return false
end function

' Removes a channel that is gone. A device that waited and has no channel left waits no more.
sub rxDropChannel(rx as object, channel as object)
    at = rxAt(rx.channels, channel.peer, channel.ch)
    if at >= 0 then rx.channels.Delete(at)
    for each other in rx.channels
        if other.peer = channel.peer then return
    end for
    rxStopWaiting(rx, channel.peer)
end sub

' Closes every channel of a device.
sub rxDisconnect(rx as object, id as string, reason as string)
    for i = rx.channels.Count() - 1 to 0 step -1
        if rx.channels[i].peer = id
            rxSay(rx, rx.channels[i], "bye", { reason: reason })
            rx.channels.Delete(i)
        end if
    end for
end sub

' Closes channels until there are four for each sender and 24 in all (section 9.5). newest is the one that
' has just opened, or invalid when there has to be room for one more.
sub rxMakeRoom(rx as object, newest as dynamic)
    limit = 24
    if newest = invalid
        limit = 23
    else
        while rxEvict(rx, newest, newest.peer, 4)
        end while
    end if
    while rxEvict(rx, newest, "", limit)
    end while
end sub

' Closes the channel that has been quiet the longest, those not accepted yet first, if there are more than limit.
function rxEvict(rx as object, newest as dynamic, peer as string, limit as integer) as boolean
    count = 0
    quietest = invalid
    for each channel in rx.channels
        if channel.halfOpenUntil = invalid and (peer = "" or channel.peer = peer)
            count = count + 1
            isNewest = false
            if newest <> invalid then isNewest = channel.peer = newest.peer and bytesEqual(channel.ch, newest.ch)
            if not isNewest
                if quietest = invalid
                    quietest = channel
                else
                    accepted = peer = "" and channel.standing = "accepted"
                    other = peer = "" and quietest.standing = "accepted"
                    if (other and not accepted) or (accepted = other and channel.heardAt < quietest.heardAt) then quietest = channel
                end if
            end if
        end if
    end for
    if count <= limit or quietest = invalid then return false
    rxSay(rx, quietest, "bye", { reason: "done" })
    rxDropChannel(rx, quietest)
    return true
end function
