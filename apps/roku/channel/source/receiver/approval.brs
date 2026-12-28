' Letting senders in or not (section 8.4). A Roku has a remote, so the question is always answered on it.

sub rxHello(rx as object, channel as object, message as object)
    body = message.body
    name = textClean(body["name"], 64)
    channel.greeted = true
    channel.silentUntil = invalid
    channel.name = name
    channel.kind = body["kind"]
    for each device in rx.paired
        if device.id = channel.peer and (device.name <> name or device.kind <> channel.kind)
            device.name = name
            device.kind = channel.kind
            rx.dirty = true
            rx.out.push({ what: "devices" })
        end if
    end for
    rxSay(rx, channel, "hello", { name: textCut(rx.name, 64), kind: "tv", app: rx.app, proto: [1] }, message.id)
    rxIntroduce(rx, channel)
end sub

' Decides about a sender that has said who it is, or says again what was decided.
sub rxIntroduce(rx as object, channel as object)
    if rxGrant(rx, channel.peer) <> "" then channel.standing = "accepted"
    if channel.standing = "silent"
        if channel.serial <> invalid
            if channel.serial < rx.validFrom
                rxDeny(rx, channel.peer, "expired")
                return
            end if
        end if
        if rx.policy.approval = "allowlist"
            rxDeny(rx, channel.peer, "policy")
            return
        else if rx.policy.approval = "open"
            rxAccept(rx, channel.peer, false)
            return
        end if
        ' In this order, so that the channel hears once, and with the method if it is its turn already.
        rxWait(rx, channel.peer)
        rxAskNext(rx)
        channel.standing = "waiting"
    end if
    rxSayStanding(rx, channel)
    if channel.standing = "accepted"
        rxSay(rx, channel, "caps", rx.caps)
        rxSayStatus(rx, channel, invalid)
    end if
end sub

' Puts a device in the queue. One that is there keeps its place.
sub rxWait(rx as object, device as string)
    for each other in rxWaitingDevices(rx)
        if other = device then return
    end for
    rx.queue.push({ device: device, id: rx.nextPrompt })
    rx.nextPrompt = rx.nextPrompt + 1
end sub

function rxWaitingDevices(rx as object) as object
    devices = []
    if rx.prompt <> invalid then devices.push(rx.prompt.device)
    for each waiting in rx.queue
        devices.push(waiting.device)
    end for
    return devices
end function

' Shows the next prompt, if none is up and the pause between two is over.
sub rxAskNext(rx as object)
    if rx.prompt <> invalid or rx.queue.Count() = 0 or rx.now < rx.quietUntil then return
    waiting = rx.queue.Shift()
    rx.prompt = { device: waiting.device, id: waiting.id, until: rx.now + 60000& }
    name = ""
    kind = "other"
    for each channel in rx.channels
        if channel.peer = waiting.device
            if channel.greeted
                name = channel.name
                kind = channel.kind
            end if
            if channel.standing = "waiting" then rxSayStanding(rx, channel)
        end if
    end for
    rx.out.push({ what: "prompt", id: waiting.id, name: name, kind: kind, seconds: 60, waiting: rx.queue.Count() })
end sub

sub rxClosePrompt(rx as object)
    rx.quietUntil = rx.now + 1000&
    rx.out.push({ what: "promptClosed", id: rx.prompt.id })
    rx.prompt = invalid
end sub

' Takes a device out of the queue, and its prompt off the screen.
sub rxStopWaiting(rx as object, device as string)
    for i = rx.queue.Count() - 1 to 0 step -1
        if rx.queue[i].device = device then rx.queue.Delete(i)
    end for
    if rx.prompt <> invalid
        if rx.prompt.device = device then rxClosePrompt(rx)
    end if
end sub

sub rxSayStanding(rx as object, channel as object)
    if channel.standing = "waiting"
        state = { state: "pending" }
        if rx.prompt <> invalid
            if rx.prompt.device = channel.peer
                state.method = "screen"
                state.timeout = (rx.prompt.until - rx.now + 999&) \ 1000&
            end if
        end if
        rxSay(rx, channel, "pair.state", state)
    else if channel.standing = "accepted"
        rxSay(rx, channel, "pair.state", { state: "accepted", remember: rxGrant(rx, channel.peer) = "paired" })
    end if
end sub

' Lets a device in: for good, or as a guest.
sub rxAccept(rx as object, device as string, remember as boolean)
    greeted = []
    latest = invalid
    for each channel in rx.channels
        if channel.peer = device and channel.greeted
            greeted.push(channel)
            latest = channel
        end if
    end for
    if latest <> invalid
        keys = latest.keys
        entry = { id: device, idk: keys.idk, xpk: keys.xpk, proof: keys.proof, name: latest.name, kind: latest.kind }
        if remember
            entry.pairedAt = rx.now + rx.wallOffset
            entry.seenAt = entry.pairedAt
            rxPair(rx, entry)
        else
            entry.idleSince = rx.now
            rx.guests.push(entry)
        end if
    end if
    rxStopWaiting(rx, device)
    for each channel in greeted
        rxIntroduce(rx, channel)
    end for
end sub

' The registry of a channel is small, so 40 devices are kept, and the one not seen for longest makes room.
sub rxPair(rx as object, entry as object)
    if rx.paired.Count() >= 40
        oldest = rx.paired[0]
        for each device in rx.paired
            if device.seenAt < oldest.seenAt then oldest = device
        end for
        rxForget(rx, oldest.id)
    end if
    rx.paired.push(entry)
    rx.dirty = true
    rx.out.push({ what: "devices" })
end sub

' Refuses a device and closes its channels.
sub rxDeny(rx as object, device as string, reason as string)
    rxStopWaiting(rx, device)
    for i = rx.channels.Count() - 1 to 0 step -1
        channel = rx.channels[i]
        if channel.peer = device
            rxSay(rx, channel, "pair.state", { state: "denied", reason: reason })
            rxSay(rx, channel, "bye", { reason: "done" })
            rx.channels.Delete(i)
        end if
    end for
end sub

' Refuses the device on the screen. The offer goes with it, and so does everyone else who came in on it:
' otherwise one photograph of the code would be good for any number of prompts.
sub rxTurnDown(rx as object, reason as string)
    rxDeny(rx, rx.prompt.device, reason)
    for each device in rxWaitingDevices(rx)
        rxDeny(rx, device, "expired")
    end for
    rx.exchanges = []
    rx.handshakes = []
    rxReplaceOffer(rx)
    rx.validFrom = rx.serial
end sub

' Tells those who came in on an old offer and waited too long that it is over.
sub rxExpireSilent(rx as object)
    for i = rx.channels.Count() - 1 to 0 step -1
        channel = rx.channels[i]
        if channel.silentUntil <> invalid
            if channel.silentUntil <= rx.now
                rxSay(rx, channel, "pair.state", { state: "denied", reason: "expired" })
                rxSay(rx, channel, "bye", { reason: "done" })
                rx.channels.Delete(i)
            end if
        end if
    end for
end sub
