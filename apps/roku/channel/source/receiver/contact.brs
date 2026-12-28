' Meeting devices: codes, links and stored keys (sections 8 and 9).

' Where the entry of this device and channel is in a list, or -1.
function rxAt(list as object, from as string, ch as object) as integer
    for i = 0 to list.Count() - 1
        if list[i].peer = from
            if bytesEqual(list[i].ch, ch) then return i
        end if
    end for
    return -1
end function

sub rxDropOld(list as object, now as longinteger)
    for i = list.Count() - 1 to 0 step -1
        if list[i].until <= now then list.Delete(i)
    end for
end sub

function rxInUse(rx as object, from as string, ch as object) as boolean
    return rxAt(rx.handshakes, from, ch) >= 0 or rxAt(rx.channels, from, ch) >= 0
end function

sub rxPakeA(rx as object, socket as integer, from as string, ch as object, body as object)
    if rxAt(rx.exchanges, from, ch) >= 0 or rxInUse(rx, from, ch) then return
    if not fieldIs(body, "y", "bytes") or not fieldIs(body, "code", "text") then return
    if rx.budget.left = 0
        rxHint(rx, socket, from, ch, "rate_limited")
        return
    end if
    right = rx.code <> invalid
    if right then right = rx.code.public = body["code"]
    if not right
        rxHint(rx, socket, from, ch, "bad_code")
        return
    end if
    ' A share that CPace refuses is no guess, and gets no answer.
    peer = cpacePeer(body["y"])
    if peer = invalid then return
    exchange = {
        peer: from, ch: ch, scalar: scalarRandom(), theirs: peer, shareA: body["y"], shareB: invalid, psk: invalid,
        serial: rx.serial, codeSerial: rx.codeSerial, until: rx.now + 10000&
    }
    exchange.shareB = cpaceShare(bytesFromText(rx.code.secret), cpaceChannel(from, rx.id, rx.code.public), ch, exchange.scalar)
    if rx.exchanges.Count() >= 4 then rx.exchanges.Shift()
    rx.exchanges.push(exchange)
    rxSendTo(rx, socket, from, "pake.b", ch, { y: exchange.shareB })
end sub

' The second half of an exchange. It can wait until pake.b is on its way, and is done while the sender works
' on its own half.
sub rxExchangeKey(exchange as object)
    none = CreateObject("roByteArray")
    exchange.psk = pskFrom("code", cpaceKey(exchange.scalar, exchange.theirs, exchange.ch, exchange.shareA, exchange.shareB, none, none))
end sub

sub rxHs1(rx as object, socket as integer, from as string, ch as object, body as object)
    if rxInUse(rx, from, ch) then return
    if not fieldIs(body, "n", "bytes") or not fieldIs(body, "p", "text") then return
    p = body["p"]
    if p = "qr"
        if not rxFirstContact(rx, socket, from, ch, p, pskFrom("qr", rx.secret), body["n"], rx.serial)
            rxHint(rx, socket, from, ch, "bad_code")
        end if
    else if p = "code"
        rxGuess(rx, socket, from, ch, body["n"])
    else if p = "ik"
        rxRecognise(rx, socket, from, ch, body["n"])
    else
        rxHint(rx, socket, from, ch, "unsupported")
    end if
end sub

' An hs.1 with p "code" tests one guess (section 8.3).
sub rxGuess(rx as object, socket as integer, from as string, ch as object, message as object)
    at = rxAt(rx.exchanges, from, ch)
    if at < 0
        rxHint(rx, socket, from, ch, "bad_code")
        return
    end if
    ' Whatever comes of it, the exchange is used up.
    exchange = rx.exchanges[at]
    rx.exchanges.Delete(at)
    if not rxBudgetTake(rx.budget, rx.now)
        rxHint(rx, socket, from, ch, "rate_limited")
        return
    end if
    rx.dirty = true
    if exchange.psk = invalid then rxExchangeKey(exchange)
    ' Kept as a wrong guess first. Pulling the plug now must not make it a free one.
    rxStore(rx)
    if rxFirstContact(rx, socket, from, ch, "code", exchange.psk, message, exchange.serial)
        rxBudgetWasRight(rx.budget, rx.now)
        return
    end if
    if rx.code <> invalid and exchange.codeSerial = rx.codeSerial
        rx.code.wrong = rx.code.wrong + 1
        if rx.code.wrong >= 5
            for i = rx.exchanges.Count() - 1 to 0 step -1
                if rx.exchanges[i].codeSerial = exchange.codeSerial then rx.exchanges.Delete(i)
            end for
            rxReplaceCode(rx)
        end if
    end if
    rxHint(rx, socket, from, ch, "bad_code")
end sub

' Reads an hs.1 and answers it. false when it does not decrypt.
function rxFirstContact(rx as object, socket as integer, from as string, ch as object, p as string, psk as object, message as object, serial as integer) as boolean
    noise = noiseStart(p, false, noisePrologue(p, from, rx.id, ch), { secret: rx.identity.xsk, public: rx.identity.xpk }, invalid, invalid, psk)
    if noiseRead(noise, message) = invalid then return false
    noise.e = rxTakeEphemeral(rx)
    answer = noiseWrite(noise, identityPayload(rx.identity))
    ' The other side's key was one that gives everybody the same result.
    if noise.failed then return false
    if rx.handshakes.Count() >= 8 then rx.handshakes.Shift()
    rx.handshakes.push({ peer: from, ch: ch, noise: noise, serial: serial, until: rx.now + 10000& })
    rxSendTo(rx, socket, from, "hs.2", ch, { n: answer })
    return true
end function

sub rxHs3(rx as object, socket as integer, from as string, ch as object, body as object)
    at = rxAt(rx.handshakes, from, ch)
    if at < 0 or not fieldIs(body, "n", "bytes") then return
    ' Right or wrong, this is the end of the handshake.
    pending = rx.handshakes[at]
    rx.handshakes.Delete(at)
    payload = noiseRead(pending.noise, body["n"])
    if payload = invalid then return
    who = identityCheck(payload, pending.noise.rs, from, rxKnown(rx, from))
    if who = invalid then return
    rxMakeRoom(rx, invalid)
    channel = rxNewChannel(rx, socket, from, ch, pending.noise, who)
    channel.serial = pending.serial
    if pending.serial <> rx.serial then channel.silentUntil = rx.now + 600000&
    rx.channels.push(channel)
end sub

' An hs.1 with p "ik". It may be a replay, so nothing but a half-open channel comes of it (section 9.3).
sub rxRecognise(rx as object, socket as integer, from as string, ch as object, message as object)
    known = rxKnown(rx, from)
    if known = invalid
        rxHint(rx, socket, from, ch, "unpaired")
        return
    end if
    noise = noiseStart("ik", false, noisePrologue("ik", from, rx.id, ch), { secret: rx.identity.xsk, public: rx.identity.xpk }, invalid, invalid, invalid)
    payload = noiseRead(noise, message)
    if payload = invalid then return
    who = identityCheck(payload, noise.rs, from, known)
    if who = invalid then return
    noise.e = rxTakeEphemeral(rx)
    answer = noiseWrite(noise, CreateObject("roByteArray"))
    if noise.failed then return
    open = 0
    oldest = -1
    for i = rx.channels.Count() - 1 to 0 step -1
        if rx.channels[i].halfOpenUntil <> invalid
            open = open + 1
            oldest = i
        end if
    end for
    if open >= 8 then rx.channels.Delete(oldest)
    channel = rxNewChannel(rx, socket, from, ch, noise, who)
    channel.halfOpenUntil = rx.now + 10000&
    rx.channels.push(channel)
    rxSendTo(rx, socket, from, "hs.2", ch, { n: answer })
end sub

' lostAt: since when the sender's socket is gone. fresh: nothing has been decrypted on it yet. serial: the
' offer that a first contact came in on. standing: "silent" (no hello yet), "waiting" or "accepted".
function rxNewChannel(rx as object, socket as integer, peer as string, ch as object, noise as object, who as object) as object
    return {
        peer: peer, ch: ch, socket: socket, keys: { id: peer, idk: who.idk, xpk: noise.rs, proof: who.proof },
        transport: noiseTransport(noise), nextId: 1, lostAt: invalid, heardAt: rx.now, fresh: true,
        halfOpenUntil: invalid, serial: invalid, silentUntil: invalid, probeBy: invalid,
        standing: "silent", greeted: false, name: "", kind: "other"
    }
end function

' The entry of a paired device or a guest, or invalid.
function rxKnown(rx as object, id as string) as dynamic
    for each device in rx.paired
        if device.id = id then return device
    end for
    for each guest in rx.guests
        if guest.id = id then return guest
    end for
    return invalid
end function

' "paired", "guest" or "" for a stranger.
function rxGrant(rx as object, id as string) as string
    known = rxKnown(rx, id)
    if known = invalid then return ""
    if known.DoesExist("pairedAt") then return "paired"
    return "guest"
end function

sub rxForget(rx as object, id as string)
    for i = rx.paired.Count() - 1 to 0 step -1
        if rx.paired[i].id = id then rx.paired.Delete(i)
    end for
    for i = rx.guests.Count() - 1 to 0 step -1
        if rx.guests[i].id = id then rx.guests.Delete(i)
    end for
    rx.dirty = true
    rx.out.push({ what: "devices" })
    rxDisconnect(rx, id, "forgotten")
end sub

sub rxEndGrant(rx as object, id as string)
    for i = rx.guests.Count() - 1 to 0 step -1
        if rx.guests[i].id = id
            rx.guests.Delete(i)
            rxDisconnect(rx, id, "expired")
        end if
    end for
end sub
