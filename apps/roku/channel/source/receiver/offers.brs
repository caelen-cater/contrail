' What the display shows to be paired with, and how often someone may guess at it (sections 8.1 and 8.3).

' Replaces everything.
sub rxReplaceOffer(rx as object)
    rx.secret = randomBytes(16)
    rx.serial = rx.serial + 1
    rx.offerMade = rx.now
    rxReplaceCode(rx)
    for each channel in rx.channels
        ' Whoever came in on the old offer and has not said hello may still do so for ten minutes.
        if channel.standing = "silent" and channel.serial <> invalid and channel.silentUntil = invalid
            channel.silentUntil = rx.now + 600000&
        end if
    end for
end sub

' Replaces the typed code and keeps the secret for the QR code. The relay's half changes too: a person with
' the old code is then told at once, at no cost to the budget.
sub rxReplaceCode(rx as object)
    rx.code = invalid
    rx.codeSerial = rx.codeSerial + 1
    rx.codeReplaced = rx.now
    rx.wantNewCode = true
    rx.codeAt = rx.now
    if not rxLinkIsOnline(rx) then rxMakeLocalCode(rx)
end sub

' A code without a relay. Its public half is found through local discovery.
sub rxMakeLocalCode(rx as object)
    if rx.typedCodes and rx.code = invalid
        rx.code = { public: textRandom(2, codeAlphabet()), secret: textRandom(4, codeAlphabet()), fromRelay: false, wrong: 0 }
    end if
end sub

' Asks the relay for a public half, or to keep the one there is, when it is time.
sub rxRegisterCode(rx as object)
    if not rx.typedCodes or not rxLinkIsOnline(rx) or rx.codeInFlight <> invalid or rx.codeAt = invalid then return
    if rx.codeAt > rx.now then return
    rx.codeInFlight = rx.wantNewCode
    rx.wantNewCode = false
    rx.codeAt = invalid
    if rx.codeInFlight then rxLinkAskForCode(rx, invalid) else rxLinkAskForCode(rx, rx.registered)
end sub

sub rxCodeAnswered(rx as object, status as integer, retryAfter as integer, grant as dynamic)
    if rx.codeInFlight = invalid then return
    askedForNew = rx.codeInFlight
    rx.codeInFlight = invalid
    good = kindOf(grant) = "map"
    if good then good = kindOf(grant.code) = "text" and kindOf(grant.ttl) = "int"
    if good then good = isPublicHalf(grant.code) and grant.ttl > 0
    if not good
        rx.wantNewCode = rx.wantNewCode or askedForNew
        wait = rx.codeBackoff
        if status = 429
            wait = 1000& * retryAfter
            if wait < 1000& then wait = 60000&
            if wait > 3600000& then wait = 3600000&
        else if status = 403 or status = 404
            ' This relay has no typed codes.
            wait = 3600000&
        else
            rx.codeBackoff = rx.codeBackoff * 2&
            if rx.codeBackoff > 60000& then rx.codeBackoff = 60000&
        end if
        rx.codeAt = rx.now + wait
        rxMakeLocalCode(rx)
        return
    end if
    rx.codeBackoff = 1000&
    wait = 500& * grant.ttl
    if wait > 3600000& then wait = 3600000&
    rx.codeAt = rx.now + wait
    news = rx.registered = invalid
    if not news then news = rx.registered <> grant.code
    if news then rx.dirty = true
    rx.registered = grant.code
    if rx.wantNewCode
        ' The offer was replaced while this request was on its way.
        rx.codeAt = rx.now
        return
    end if
    same = false
    if rx.code <> invalid then same = rx.code.fromRelay and rx.code.public = grant.code
    if not same
        if rx.code <> invalid then rx.codeSerial = rx.codeSerial + 1
        rx.code = { public: grant.code, secret: textRandom(4, codeAlphabet()), fromRelay: true, wrong: 0 }
    end if
end sub

' Tells the screen what to show, when that has changed.
sub rxShowOffer(rx as object)
    locked = rx.budget.left = 0 and rx.typedCodes
    offer = { what: "offer", code: invalid, site: invalid, url: invalid, problem: invalid }
    if rx.code <> invalid and not locked then offer.code = [rx.code.public, rx.code.secret]
    if rx.relay <> invalid then offer.site = addressSite(rx.relay)
    if rx.relay <> invalid or rx.addresses.Count() > 0 then offer.url = linkBuild(rx.id, rx.relay, rx.addresses, rx.secret)
    if rx.relay = invalid and rx.addresses.Count() = 0
        offer.problem = "unplugged"
    else if locked
        offer.problem = "locked"
    else if rx.relayState = "connecting"
        offer.problem = "connecting"
    else if rx.relayState <> "none" and rx.relayState <> "online"
        offer.problem = "offline"
    end if
    ' A new link now and its code a moment later would only look nervous.
    if offer.problem = invalid and rx.code = invalid and rx.typedCodes and rx.codeReplaced <> invalid
        if rx.now < rx.codeReplaced + 2000& then return
    end if
    text = FormatJson([offer.code, offer.site, offer.url, offer.problem])
    if text <> rx.shown
        rx.shown = text
        rx.out.push(offer)
    end if
end sub

' ------------------------------------------------------------------ the guess budget

' left of 10, streak: wrong guesses with no right one in between, refillAt: when the next one comes back.
function rxBudgetFull() as object
    return { left: 10, streak: 0, refillAt: 0& }
end function

function rxBudgetInterval(budget as object) as longinteger
    if budget.streak >= 100 then return 14400000&
    return 900000&
end function

' Adds what time has given back. Gives whether that was anything.
function rxBudgetRefill(budget as object, now as longinteger) as boolean
    changed = false
    while budget.left < 10 and budget.refillAt <= now
        budget.left = budget.left + 1
        budget.refillAt = budget.refillAt + rxBudgetInterval(budget)
        changed = true
    end while
    return changed
end function

function rxBudgetWait(budget as object, now as longinteger) as longinteger
    if budget.left >= 10 then return rxBudgetInterval(budget)
    if budget.refillAt <= now then return 0&
    return budget.refillAt - now
end function

' Takes a guess, and counts it as wrong until rxBudgetWasRight, so that a power cut in between is no free one.
function rxBudgetTake(budget as object, now as longinteger) as boolean
    rxBudgetRefill(budget, now)
    if budget.left = 0 then return false
    if budget.left = 10 then budget.refillAt = now + rxBudgetInterval(budget)
    budget.left = budget.left - 1
    budget.streak = budget.streak + 1
    if budget.streak = 100 then budget.refillAt = budget.refillAt + 13500000&
    return true
end function

sub rxBudgetWasRight(budget as object, now as longinteger)
    if budget.left < 10 then budget.left = budget.left + 1
    budget.streak = 0
    if budget.refillAt > now + 900000& then budget.refillAt = now + 900000&
end sub

' ------------------------------------------------------------------ what is kept between runs

sub rxStore(rx as object)
    rx.dirty = false
    rx.out.push({ what: "store", text: rxKept(rx) })
end sub

' A text for the registry. It holds no secret: the keys in it are public, and the proofs are too.
function rxKept(rx as object) as string
    paired = []
    for each device in rx.paired
        paired.push([bytesToHex(device.idk), bytesToHex(device.xpk), bytesToHex(device.proof), device.name, device.kind, device.pairedAt, device.seenAt])
    end for
    code = invalid
    if rx.relay <> invalid and rx.registered <> invalid then code = [addressText(rx.relay), rx.registered]
    budget = [rx.budget.left, rx.budget.streak, rxBudgetWait(rx.budget, rx.now)]
    return FormatJson({ v: 1, at: rx.now + rx.wallOffset, budget: budget, paired: paired, code: code })
end function

sub rxRestore(rx as object, kept as dynamic, wall as longinteger)
    if kindOf(kept) <> "text" then return
    kept = ParseJson(kept)
    if kindOf(kept) <> "map" then return
    if kept.v <> 1 then return
    for each device in kept.paired
        idk = bytesFromHex(device[0])
        rx.paired.push({ id: deviceId(idk), idk: idk, xpk: bytesFromHex(device[1]), proof: bytesFromHex(device[2]), name: device[3], kind: device[4], pairedAt: device[5], seenAt: device[6] })
    end for
    if rx.relay <> invalid and kept.code <> invalid
        if kept.code[0] = addressText(rx.relay) then rx.registered = kept.code[1]
    end if
    budget = { left: kept.budget[0], streak: kept.budget[1], refillAt: 0& }
    ' Nothing for the time the device was off when its clock has gone backwards.
    elapsed = wall - kept.at
    if elapsed < 0 then elapsed = 0&
    budget.refillAt = rx.now + kept.budget[2] - elapsed
    rxBudgetRefill(budget, rx.now)
    rx.budget = budget
end sub
