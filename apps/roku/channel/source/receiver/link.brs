' The connection to the relay: signing in, staying signed in, and its HTTP API (section 5).
'
' rx.link.state is "idle", "waiting" (until at), "opening", "unknown" (no relay.challenge yet), "signing",
' "online" or "stopped" (the relay refuses this device, and trying again would change nothing).

function rxLinkNew() as object
    return {
        state: "idle", at: 0&, socket: 0, nextSocket: 2, since: 0&, interval: 0&, pingAt: 0&, pongBy: invalid,
        seq: 0&, backoff: 500&, relayTime: 0&, relayTimeAt: 0&,
        token: "", tokenUntil: 0&, refreshAt: invalid, tokenBy: invalid,
        calls: [], nextCall: 1
    }
end function

function rxLinkIsOnline(rx as object) as boolean
    return rx.link.state = "online"
end function

function rxLinkHasSocket(rx as object) as boolean
    state = rx.link.state
    return state = "opening" or state = "unknown" or state = "signing" or state = "online"
end function

sub rxLinkDisconnect(rx as object)
    if rxLinkHasSocket(rx) then rx.out.push({ what: "close", socket: rx.link.socket, code: 1000 })
    rx.link.state = "idle"
    rx.link.token = ""
    rx.link.calls = []
end sub

sub rxLinkOpened(rx as object, socket as integer)
    if rx.link.state = "opening" and rx.link.socket = socket
        rx.link.state = "unknown"
        rx.link.at = rx.now + 10000&
    end if
end sub

sub rxLinkClosed(rx as object, socket as integer, code as integer)
    if rxLinkHasSocket(rx) and rx.link.socket = socket then rxLinkLost(rx, code)
end sub

sub rxLinkLost(rx as object, code as integer)
    link = rx.link
    if link.state = "online" and rx.now >= link.since + 30000& then link.backoff = 500&
    link.tokenBy = invalid
    link.pongBy = invalid
    if code = 4000 or code = 4003
        link.state = "stopped"
        rxRelayLost(rx)
        rxMakeLocalCode(rx)
        rxRelayIs(rx, "refused")
        return
    end if
    base = link.backoff
    if code = 4001 or code = 4008
        if base < 30000& then base = 30000&
        base = base * 2&
    end if
    ' Half of it is chance, so that not every display knocks at once after a restart.
    link.state = "waiting"
    link.at = rx.now + base - (base \ 2&) * randomBelow(1000) \ 1000&
    link.backoff = link.backoff * 2&
    if link.backoff > 30000& then link.backoff = 30000&
    rxRelayLost(rx)
    rxMakeLocalCode(rx)
    if code = 4001 then rxRelayIs(rx, "replaced") else rxRelayIs(rx, "offline")
end sub

' Gives up on the socket by itself.
sub rxLinkAbandon(rx as object)
    rx.out.push({ what: "close", socket: rx.link.socket, code: 1000 })
    rxLinkLost(rx, 0)
end sub

sub rxLinkEnvelope(rx as object, socket as integer, envelope as object)
    if not rxLinkHasSocket(rx) or rx.link.socket <> socket then return
    fromRelay = envelope.from = "relay"
    if fromRelay <> (Left(envelope.type, 6) = "relay.") then return
    if not fromRelay
        if rxLinkIsOnline(rx) then rxEnvelope(rx, socket, envelope)
        return
    end if
    if envelope.v <> 1 then return
    body = cborDecodeMap(envelope.body)
    if body = invalid then return
    if envelope.type = "relay.challenge"
        rxLinkChallenge(rx, body)
    else if envelope.to = rx.id
        rxLinkMessage(rx, envelope.type, body)
    end if
end sub

sub rxLinkChallenge(rx as object, body as object)
    if rx.link.state <> "unknown" then return
    if not fieldIs(body, "nonce", "bytes") or not fieldIs(body, "time", "uint") then return
    if body["nonce"].Count() <> 32 then return
    if fieldIs(body, "proto", "list")
        speaks = false
        for each version in body["proto"]
            if kindOf(version) = "int" then speaks = speaks or version = 1
        end for
        if not speaks
            rx.out.push({ what: "close", socket: rx.link.socket, code: 1000 })
            rxLinkLost(rx, 4000)
            return
        end if
    end if
    rx.link.relayTime = body["time"]
    rx.link.relayTimeAt = rx.now
    ' The address that was dialled, and never the host in the challenge: a relay in the middle could have
    ' copied that one from another relay.
    host = addressHostValue(rx.relay)
    signature = relayAuthSign(rx.identity.key, host, rx.id, "receiver", body["nonce"])
    rx.link.state = "signing"
    rx.link.at = rx.now + 10000&
    rxLinkTell(rx, "relay.auth", { key: rx.identity.idk, role: "receiver", host: host, sig: signature, app: rx.app })
end sub

sub rxLinkMessage(rx as object, kind as string, body as object)
    link = rx.link
    if kind = "relay.ready" and link.state = "signing"
        if not fieldIs(body, "token", "text") or not fieldIs(body, "expires", "uint") or not fieldIs(body, "ping", "uint") then return
        ' A little early, so that a slow network does not make it late, but no more than every 15 seconds
        ' unless the relay wants that.
        interval = 900& * body["ping"]
        usual = 1000& * body["ping"]
        if usual > 15000& then usual = 15000&
        if interval < usual then interval = usual
        if interval < 500& then interval = 500&
        if interval > 3600000& then interval = 3600000&
        link.state = "online"
        link.since = rx.now
        link.interval = interval
        link.pingAt = rx.now + interval
        link.pongBy = invalid
        peers = []
        if fieldIs(body, "peers", "list") then peers = body["peers"]
        rxRelayBack(rx, peers)
        rxLinkToken(rx, body)
    else if link.state <> "online"
        return
    else if kind = "relay.token"
        if fieldIs(body, "token", "text") and fieldIs(body, "expires", "uint") then rxLinkToken(rx, body)
    else if kind = "relay.peer"
        if fieldIs(body, "id", "text") and fieldIs(body, "online", "bool") then rxPeer(rx, body["id"], body["online"])
    end if
end sub

' How long a token lasts follows from the relay's clock, never from this device's (section 5.4).
sub rxLinkToken(rx as object, body as object)
    link = rx.link
    link.token = body["token"]
    link.tokenUntil = link.relayTimeAt + body["expires"] - link.relayTime
    left = link.tokenUntil - rx.now
    wait = left - left \ 4&
    if wait < 1000& then wait = 1000&
    link.refreshAt = rx.now + wait
    link.tokenBy = invalid
    for each call in link.calls
        if not call.sent then rxLinkSendCall(rx, call)
    end for
end sub

sub rxLinkRefresh(rx as object)
    if rxLinkIsOnline(rx) and rx.link.tokenBy = invalid
        rx.link.tokenBy = rx.now + 10000&
        rxLinkTell(rx, "relay.token", {})
    end if
end sub

sub rxLinkTell(rx as object, kind as string, body as object)
    rx.link.seq = rx.link.seq + 1&
    b = envelopeEncode({ v: 1, from: rx.id, to: "relay", type: kind, seq: rx.link.seq, ch: invalid, body: cborEncode(body) })
    rx.out.push({ what: "send", socket: rx.link.socket, bytes: b })
end sub

' Asks for a public half: a new one, or to keep the one there is.
sub rxLinkAskForCode(rx as object, renew as dynamic)
    body = "{}"
    if renew <> invalid then body = FormatJson({ renew: renew })
    call = { id: rx.link.nextCall, body: body, until: rx.now + 15000&, sent: false, repeated: false }
    rx.link.nextCall = call.id + 1
    rx.link.calls.push(call)
    if rx.link.token <> "" and rx.link.tokenUntil > rx.now then rxLinkSendCall(rx, call) else rxLinkRefresh(rx)
end sub

sub rxLinkSendCall(rx as object, call as object)
    call.sent = true
    rx.out.push({ what: "post", id: call.id, url: addressOrigin(rx.relay) + "/v1/pair/code", token: rx.link.token, body: call.body })
end sub

sub rxLinkPosted(rx as object, id as integer, status as integer, retryAfter as integer, body as string)
    calls = rx.link.calls
    for i = 0 to calls.Count() - 1
        call = calls[i]
        if call.id = id and call.sent
            if status = 401 and not call.repeated and rxLinkIsOnline(rx)
                call.repeated = true
                call.sent = false
                rx.link.token = ""
                rxLinkRefresh(rx)
            else
                calls.Delete(i)
                grant = invalid
                if status = 200 then grant = ParseJson(body)
                rxCodeAnswered(rx, status, retryAfter, grant)
            end if
            return
        end if
    end for
end sub

sub rxLinkTick(rx as object)
    link = rx.link
    now = rx.now
    if link.state = "waiting"
        if link.at <= now
            link.socket = link.nextSocket
            link.nextSocket = link.socket + 2
            link.state = "opening"
            link.at = now + 15000&
            rx.out.push({ what: "open", socket: link.socket, url: addressSocketUrl(rx.relay, rx.id) })
        end if
    else if link.state = "opening" or link.state = "unknown" or link.state = "signing"
        if link.at <= now then rxLinkAbandon(rx)
    else if link.state = "online"
        late = false
        if link.pongBy <> invalid then late = link.pongBy <= now
        if late
            rxLinkAbandon(rx)
        else if link.pingAt <= now
            link.pingAt = now + link.interval
            if link.pongBy = invalid then link.pongBy = now + 10000&
            rx.out.push({ what: "send", socket: link.socket, text: "ping" })
        end if
    end if
    if rxLinkIsOnline(rx)
        if link.tokenBy <> invalid
            if link.tokenBy <= now
                link.tokenBy = invalid
                link.refreshAt = now + 10000&
            end if
        else if link.refreshAt <> invalid
            if link.refreshAt <= now then rxLinkRefresh(rx)
        end if
    end if
    for i = link.calls.Count() - 1 to 0 step -1
        if link.calls[i].until <= now
            link.calls.Delete(i)
            rxCodeAnswered(rx, 0, 0, invalid)
        end if
    end for
end sub
