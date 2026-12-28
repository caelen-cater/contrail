sub init()
    m.top.functionName = "receive"
end sub

' The loop: one thing at a time, and what the engine wants done after each.
sub receive()
    ' For the simulator of the tests, which closes the sockets that m holds as soon as nothing else holds m.
    me = m
    me.port = CreateObject("roMessagePort")
    m.top.observeFieldScoped("command", m.port)
    m.span = CreateObject("roTimespan")
    m.before = 0&
    m.sockets = {}
    m.transfers = {}

    if not cipherWorks()
        m.top.news = [{ what: "broken" }]
        onlyCheck()
        return
    end if
    m.server = invalid
    m.voice = invalid
    m.openAt = 0&
    openDoors()
    begin()

    ticked = 0&
    looked = 0&
    while true
        ' With work to do for later, only a moment is waited for something that is due now.
        patience = 200
        if rxIdle(m.rx) then patience = 1
        message = wait(patience, m.port)
        if message <> invalid then handle(message)
        if clock() >= ticked + 200&
            ticked = clock()
            rxTick(m.rx, ticked)
            if m.server <> invalid then serverTidy(m.server, ticked)
            if ticked >= looked + 1000&
                looked = ticked
                lookAtNetwork()
            end if
        end if
        perform()
    end while
end sub

' On a Roku that calculates wrongly there is no receiver, only the check that says what is wrong.
sub onlyCheck()
    while true
        message = wait(0, m.port)
        if type(message) = "roSGNodeEvent"
            command = message.getData()
            if command.do = "check" then tryParts()
        end if
    end while
end sub

' Says after each part what is known by then: on a slow Roku all of them take a while.
sub tryParts()
    times = []
    for part = 0 to cipherParts().Count() - 1
        times.push(cipherStep(part))
        m.top.news = [{ what: "check", times: times }]
    end for
end sub

' ------------------------------------------------------------------ the network that this Roku is in

' The port for senders on the same network, and the announcement. What does not work now may work later: the
' network is often not there yet when a channel starts.
sub openDoors()
    if clock() < m.openAt then return
    m.openAt = clock() + 10000&
    if m.server = invalid then m.server = serverStart(m.port)
    if m.server <> invalid and m.voice = invalid then m.voice = announceStart(m.port)
end sub

' A Roku can get its address late, and another one at any time.
sub lookAtNetwork()
    openDoors()
    places = serverAddresses(m.server).Join(" ")
    if places <> m.places
        m.places = places
        rxSetAddresses(m.rx, clock(), addressesFor(m.rx.relay))
        ' What is joined under one address does not hear what comes to the next.
        if m.voice <> invalid then announceStop(m.voice)
        m.voice = invalid
        m.openAt = 0&
        openDoors()
    end if
    if m.voice = invalid then return
    about = aboutThis()
    if about <> invalid then announceTick(m.voice, about, clock())
end sub

' Milliseconds since the start. The counter of a roTimespan is an Integer, which is full after 24 days.
function clock() as longinteger
    passed = m.span.TotalMilliseconds()
    if passed > 3600000
        m.span.Mark()
        m.before = m.before + passed
        passed = 0
    end if
    return m.before + passed
end function

function wallClock() as longinteger
    time = CreateObject("roDateTime")
    return 1000& * time.AsSeconds() + time.GetMilliseconds()
end function

sub begin()
    section = CreateObject("roRegistrySection", "receiver")
    if section.Exists("entropy") then randomStirText(section.Read("entropy"))
    randomStirText(FormatJson([wallClock(), CreateObject("roDeviceInfo").GetChannelClientId(), CreateObject("roDeviceInfo").GetRandomUUID()]))
    section.Write("entropy", bytesToHex(randomBytes(32)))

    identity = invalid
    if section.Exists("seed") and section.Exists("static")
        identity = identityFrom(bytesFromHex(section.Read("seed")), bytesFromHex(section.Read("static")))
    end if
    if identity = invalid
        seed = randomBytes(32)
        static = randomBytes(32)
        section.Write("seed", bytesToHex(seed))
        section.Write("static", bytesToHex(static))
        section.Delete("state")
        identity = identityFrom(seed, static)
    end if
    section.Flush()
    m.fingerprint = keyFingerprint(identity.idk)

    settings = settingsRead()
    m.places = serverAddresses(m.server).Join(" ")
    kept = invalid
    if section.Exists("state") then kept = section.Read("state")
    relay = relayFrom(settings.relay)
    m.rx = rxNew({
        identity: identity,
        name: settings.name,
        app: "contrail-roku/" + CreateObject("roAppInfo").GetVersion(),
        caps: caps(),
        policy: { approval: settings.approval, rotateCode: true, remember: true },
        relay: relay,
        addresses: addressesFor(relay),
        volume: { level: 100, muted: false },
        typedCodes: true
    }, kept, clock(), wallClock())
    m.top.news = [{ what: "devices", devices: pairedDevices() }]
    perform()
end sub

' The relay from the settings, or invalid. A Roku without roWebSocket (before OS 16) reaches none: such a
' device speaks only to senders on its own network.
function relayFrom(text as string) as dynamic
    if text = "none" or CreateObject("roWebSocket") = invalid then return invalid
    return addressParse(text)
end function

' The link names this device's own addresses only when there is no relay, to keep the QR code small.
function addressesFor(relay as dynamic) as object
    if relay <> invalid then return []
    return serverAddresses(m.server)
end function

' What a Roku plays from a link (section 10.4). Its volume belongs to the television, and no channel may change it.
function caps() as object
    size = CreateObject("roDeviceInfo").GetDisplaySize()
    return {
        modes: ["url"],
        mime: [
            "video/mp4", "video/quicktime", "video/x-m4v", "video/x-matroska",
            "application/vnd.apple.mpegurl", "application/x-mpegurl", "audio/mpegurl", "application/dash+xml",
            "audio/mpeg", "audio/mp4", "audio/aac", "audio/flac", "audio/x-flac",
            "image/jpeg", "image/png", "image/webp"
        ],
        screen: { width: size.w, height: size.h },
        volume: false
    }
end function

' What the network is told about this display (section 7).
function aboutThis() as dynamic
    rx = m.rx
    addresses = deviceAddresses()
    if addresses.Count() = 0 then return invalid
    return { name: rx.name, id: rx.id, host: addresses.Peek(), port: m.server.number, texts: announceTexts(rx, m.fingerprint) }
end function

function pairedDevices() as object
    list = []
    for each device in m.rx.paired
        list.push({ id: device.id, name: device.name, kind: device.kind, seen: device.seenAt })
    end for
    return list
end function

sub handle(message as object)
    kind = type(message)
    if kind = "roSGNodeEvent"
        obey(message.getData())
    else if kind = "roWebSocketEvent"
        heard(message)
    else if kind = "roSocketEvent"
        if m.voice <> invalid
            if m.voice.id = message.getSocketID()
                announceHear(m.voice, clock())
                return
            end if
        end if
        if m.server = invalid then return
        for each item in serverEvent(m.server, message.getSocketID(), clock())
            heardDirect(item)
        end for
    else if kind = "roUrlEvent"
        answered(message)
    end if
end sub

' ------------------------------------------------------------------ what someone on this side wants

sub obey(command as object)
    rx = m.rx
    if command.do = "answer"
        rxAnswer(rx, clock(), command.id, command.answer)
    else if command.do = "player"
        rxPlayer(rx, clock(), command.report)
    else if command.do = "data"
        rxPlayerData(rx, clock())
    else if command.do = "end"
        rxEndSession(rx, clock())
    else if command.do = "forget"
        rxForgetDevice(rx, clock(), command.id)
    else if command.do = "rotate"
        rxRotate(rx, clock())
        rxResetGuesses(rx, clock())
    else if command.do = "name"
        rxSetName(rx, clock(), command.value)
    else if command.do = "approval"
        rxSetPolicy(rx, clock(), { approval: command.value, rotateCode: true, remember: true })
    else if command.do = "relay"
        relay = relayFrom(command.value)
        rxSetAddresses(rx, clock(), addressesFor(relay))
        rxSetRelay(rx, clock(), relay)
    else if command.do = "check"
        tryParts()
    end if
end sub

' ------------------------------------------------------------------ the relay

sub openSocket(name as integer, url as string)
    socket = CreateObject("roWebSocket")
    socket.SetMessagePort(m.port)
    socket.SetUrl(url)
    trust(socket)
    m.sockets[name.ToStr()] = { socket: socket, id: socket.GetSocketId() }
    socket.Open(0)
end sub

' A relay at home has made its own certificate. Any other has to have a real one.
sub trust(agent as object)
    agent.SetCertificatesFile("common:/certs/ca-bundle.crt")
    if m.rx.relay <> invalid
        if addressIsPrivate(m.rx.relay)
            agent.EnablePeerVerification(false)
            agent.EnableHostVerification(false)
        end if
    end if
end sub

sub heard(event as object)
    id = event.GetSocketId()
    name = 0
    for each key in m.sockets.Keys()
        if m.sockets[key].id = id then name = Val(key, 10)
    end for
    if name = 0 then return
    kind = event.GetType()
    if kind = 1
        rxOpened(m.rx, clock(), name)
    else if kind = 2 or kind = 3
        code = 0
        if kind = 2 then code = event.GetInfo().Code
        ' 1005 and 1006 say that there was no code.
        if code = 1005 or code = 1006 then code = 0
        m.sockets.Delete(name.ToStr())
        rxClosed(m.rx, clock(), name, code)
    else if kind = 5
        rxText(m.rx, clock(), name, event.GetInfo().Text)
    else if kind = 6
        ' When a stranger's bytes arrive is something that nobody can foresee exactly.
        randomStirText(m.span.TotalMicroseconds().ToStr())
        rxBinary(m.rx, clock(), name, event.GetInfo().Data)
    end if
end sub

sub answered(event as object)
    key = event.GetSourceIdentity().ToStr()
    transfer = m.transfers[key]
    if transfer = invalid then return
    m.transfers.Delete(key)
    status = event.GetResponseCode()
    if status < 0 then status = 0
    wait = 0
    headers = event.GetResponseHeaders()
    if headers <> invalid
        for each name in headers
            if LCase(name) = "retry-after" then wait = Val(headers[name], 10)
        end for
    end if
    rxPosted(m.rx, clock(), transfer.call, status, wait, event.GetString())
end sub

' ------------------------------------------------------------------ senders on the same network

sub heardDirect(item as object)
    connection = item.connection
    if item.what = "open"
        connection.name = rxAcceptDirect(m.rx, clock())
        if connection.name = 0 then serverClose(m.server, connection, 4008)
    else if connection.name = 0
        return
    else if item.what = "text"
        rxText(m.rx, clock(), connection.name, item.text)
    else if item.what = "binary"
        rxBinary(m.rx, clock(), connection.name, item.bytes)
    else
        rxClosed(m.rx, clock(), connection.name, 0)
    end if
end sub

function directNamed(name as integer) as dynamic
    if m.server = invalid then return invalid
    for each key in m.server.connections
        if m.server.connections[key].name = name then return m.server.connections[key]
    end for
    return invalid
end function

' ------------------------------------------------------------------ what the engine wants done

sub perform()
    news = []
    for each item in rxTakeOut(m.rx)
        what = item.what
        if what = "send"
            send(item)
        else if what = "store"
            section = CreateObject("roRegistrySection", "receiver")
            section.Write("state", item.text)
            section.Flush()
        else if what = "open"
            openSocket(item.socket, item.url)
        else if what = "close"
            closeSocket(item.socket, item.code)
        else if what = "post"
            post(item)
        else
            if what = "offer" then item.qr = picture(item.url)
            if what = "devices" then item.devices = pairedDevices()
            news.push(item)
        end if
    end for
    if news.Count() > 0 then m.top.news = news
end sub

sub send(item as object)
    direct = directNamed(item.socket)
    if direct <> invalid
        if item.text <> invalid then serverWrite(m.server, direct, 1, bytesFromText(item.text)) else serverWrite(m.server, direct, 2, item.bytes)
        return
    end if
    entry = m.sockets[item.socket.ToStr()]
    if entry = invalid then return
    if item.text <> invalid then entry.socket.Send(item.text) else entry.socket.Send(item.bytes)
end sub

sub closeSocket(name as integer, code as integer)
    direct = directNamed(name)
    if direct <> invalid
        serverClose(m.server, direct, code)
        return
    end if
    entry = m.sockets[name.ToStr()]
    if entry = invalid then return
    m.sockets.Delete(name.ToStr())
    entry.socket.Close(code, "")
end sub

sub post(item as object)
    transfer = CreateObject("roUrlTransfer")
    transfer.SetMessagePort(m.port)
    transfer.SetUrl(item.url)
    trust(transfer)
    transfer.AddHeader("Content-Type", "application/json")
    transfer.AddHeader("Authorization", "Bearer " + item.token)
    ' It has to be kept, or it ends with this function.
    m.transfers[transfer.GetIdentity().ToStr()] = { transfer: transfer, call: item.id }
    if not transfer.AsyncPostFromString(item.body)
        m.transfers.Delete(transfer.GetIdentity().ToStr())
        rxPosted(m.rx, clock(), item.id, 0, 0, "")
    end if
end sub

' The QR code of a link as a file: { uri, modules, dots }, or invalid. A new name each time, because a picture is
' kept by its name.
function picture(url as dynamic) as dynamic
    if url = invalid then return invalid
    if m.picture <> invalid
        if m.picture.url = url then return m.picture
    end if
    qr = qrEncode(url)
    if qr = invalid then return invalid
    ' Whole dots, as near as they come to a card 270 wide with four modules of margin.
    dots = Int(270 / (qr.size + 8) + 0.5)
    if m.pictures = invalid then m.pictures = 0
    m.pictures = m.pictures + 1
    uri = "tmp:/code-" + m.pictures.ToStr() + ".png"
    if not pngFromLevels(qr.size * dots, trailsFromQr(qr, dots)).WriteFile(uri) then return invalid
    ' The one before the last is not on the screen any more.
    DeleteFile("tmp:/code-" + (m.pictures - 2).ToStr() + ".png")
    m.picture = { url: url, uri: uri, modules: qr.size, dots: dots }
    return m.picture
end function
