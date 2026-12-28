' Tells the network that this display is here (section 7): DNS-SD (RFC 6763) over multicast DNS (RFC 6762). It is as
' much of that as a receiver needs: it announces itself, answers questions about itself, and takes another name when
' someone else has the one it wants.
'
' about: { name, id, host, port, texts }, the last one a list of "key=value". label: the name it goes by.

function announceStart(port as object) as dynamic
    address = CreateObject("roSocketAddress")
    address.SetPort(5353)
    group = CreateObject("roSocketAddress")
    group.SetAddress("224.0.0.251:5353")
    socket = CreateObject("roDatagramSocket")
    if socket = invalid then return invalid
    socket.SetMessagePort(port)
    socket.SetReuseAddr(true)
    if not socket.SetAddress(address) or not socket.JoinGroup(group)
        socket.Close()
        return invalid
    end if
    socket.SetMulticastTTL(255)
    socket.NotifyReadable(true)
    return { socket: socket, id: socket.GetID(), group: group, about: invalid, label: "", taken: 0, left: 0, at: 0&, buffer: bytesNew(9000) }
end function

' What a sender can know before it connects.
function announceTexts(rx as object, fingerprint as string) as object
    texts = ["v=1", "id=" + rx.id, "n=" + rx.name, "fp=" + fingerprint, "c=url"]
    if rx.relay <> invalid then texts.push("r=" + addressText(rx.relay))
    if rx.code <> invalid and rx.budget.left > 0 then texts.push("pc=" + rx.code.public)
    return texts
end function

sub announceStop(voice as object)
    voice.socket.Close()
end sub

' To be called now and then. What has changed is announced twice, a second apart, and the rest every minute.
sub announceTick(voice as object, about as object, now as longinteger)
    if voice.about = invalid or FormatJson(about) <> voice.said
        if voice.about = invalid or voice.about.name <> about.name
            announceLeave(voice)
            voice.taken = 0
        end if
        voice.about = about
        voice.said = FormatJson(about)
        voice.label = announceLabel(about.name, voice.taken)
        voice.left = 2
        voice.at = now
    end if
    if now < voice.at then return
    announceSend(voice, dnsMessage([], dnsRecords(voice.about, voice.label, 120)), voice.group)
    if voice.left > 0 then voice.left = voice.left - 1
    if voice.left > 0 then voice.at = now + 1000& else voice.at = now + 60000&
end sub

' The name is about to change: nobody needs to wait until the old one has run out.
sub announceLeave(voice as object)
    if voice.about <> invalid then announceSend(voice, dnsMessage([], dnsRecords(voice.about, voice.label, 0)), voice.group)
end sub

sub announceHear(voice as object, now as longinteger)
    count = voice.socket.Receive(voice.buffer, 0, 9000)
    if count <= 0 or voice.about = invalid then return
    message = dnsRead(bytesSlice(voice.buffer, 0, count))
    if message = invalid then return
    if message.isAnswer
        if dnsTakesName(message, voice.about, voice.label)
            voice.taken = voice.taken + 1
            voice.label = announceLabel(voice.about.name, voice.taken)
            voice.left = 2
            voice.at = now
        end if
        return
    end if
    from = voice.socket.GetReceivedFromAddress()
    ' Whoever asks from another port is no mDNS speaker, and hears only what is sent back to it.
    direct = from.GetPort() <> 5353
    answer = dnsAnswer(message, voice.about, voice.label, direct)
    if answer = invalid then return
    if direct then announceSend(voice, answer, from) else announceSend(voice, answer, voice.group)
end sub

sub announceSend(voice as object, bytes as object, where as object)
    voice.socket.SetSendToAddress(where)
    voice.socket.Send(bytes, 0, bytes.Count())
end sub

function announceLabel(name as string, taken as integer) as string
    if taken = 0 then return textCut(name, 63)
    ending = " (" + (taken + 1).ToStr() + ")"
    return textCut(name, 63 - Len(ending)) + ending
end function

' ------------------------------------------------------------------ messages

' A name is a list of labels, because the label of a display may have dots in it.
function dnsService() as object
    return ["_contrail", "_tcp", "local"]
end function

function dnsInstance(label as string) as object
    name = [label]
    name.append(dnsService())
    return name
end function

' What there is to say about this display. The top bit of a class says that this record replaces older ones.
function dnsRecords(about as object, label as string, ttl as integer) as object
    host = ["contrail-" + Left(about.id, 8), "local"]
    where = bytesNew()
    for each part in about.host.Split(".")
        where.push(Val(part, 10))
    end for
    texts = bytesNew()
    for each text in about.texts
        b = bytesFromText(text)
        texts.push(b.Count())
        texts.append(b)
    end for
    place = bytesFromList([0, 0, 0, 0, about.port \ 256, about.port and 255])
    place.append(dnsName(host))
    return [
        { name: dnsService(), kind: 12, class: 1, ttl: ttl, data: dnsName(dnsInstance(label)) },
        { name: dnsInstance(label), kind: 33, class: 32769, ttl: ttl, data: place },
        { name: dnsInstance(label), kind: 16, class: 32769, ttl: ttl, data: texts },
        { name: host, kind: 1, class: 32769, ttl: ttl, data: where },
        { name: ["_services", "_dns-sd", "_udp", "local"], kind: 12, class: 1, ttl: ttl, data: dnsName(dnsService()) }
    ]
end function

function dnsMessage(questions as object, records as object, id = 0 as integer) as object
    b = bytesFromList([id \ 256, id and 255, 132, 0, 0, questions.Count(), 0, records.Count(), 0, 0, 0, 0])
    for each question in questions
        b.append(dnsName(question.name))
        dnsPush(b, question.kind)
        dnsPush(b, question.class)
    end for
    for each record in records
        b.append(dnsName(record.name))
        dnsPush(b, record.kind)
        dnsPush(b, record.class)
        dnsPush(b, 0)
        dnsPush(b, record.ttl)
        dnsPush(b, record.data.Count())
        b.append(record.data)
    end for
    return b
end function

sub dnsPush(b as object, number as integer)
    b.push(number \ 256)
    b.push(number and 255)
end sub

function dnsName(name as object) as object
    b = bytesNew()
    for each label in name
        text = bytesFromText(label)
        b.push(text.Count())
        b.append(text)
    end for
    b.push(0)
    return b
end function

' The reply to questions, or invalid when none is about this display or the asker knows the answer already.
function dnsAnswer(message as object, about as object, label as string, direct as boolean) as dynamic
    ttl = 120
    if direct then ttl = 10
    all = dnsRecords(about, label, ttl)
    instance = dnsKey(dnsInstance(label))
    wanted = [false, false, false, false, false]
    for each question in message.questions
        name = dnsKey(question.name)
        for i = 0 to 4
            if name = dnsKey(all[i].name) and (question.kind = all[i].kind or question.kind = 255) then wanted[i] = true
        end for
    end for
    for each record in message.records
        if record.kind = 12 and record.target <> invalid
            if record.ttl >= 60 and dnsKey(record.target) = instance then wanted[0] = false
        end if
    end for
    ' Whoever found the display will ask for the rest of it next.
    if wanted[0]
        wanted[1] = true
        wanted[2] = true
    end if
    if wanted[1] then wanted[3] = true
    records = []
    for i = 0 to 4
        if wanted[i] then records.push(all[i])
    end for
    if records.Count() = 0 then return invalid
    if not direct then return dnsMessage([], records)
    for each record in records
        record.class = 1
    end for
    return dnsMessage(message.questions, records, message.id)
end function

' Whether another device says that it goes by this name.
function dnsTakesName(message as object, about as object, label as string) as boolean
    instance = dnsKey(dnsInstance(label))
    host = dnsKey(["contrail-" + Left(about.id, 8), "local"])
    for each record in message.records
        if record.kind = 33 and record.target <> invalid and record.ttl > 0
            if dnsKey(record.name) = instance and dnsKey(record.target) <> host then return true
        end if
    end for
    return false
end function

' For comparing names, in which case does not count.
function dnsKey(name as object) as string
    return LCase(name.Join(Chr(1)))
end function

' { id, isAnswer, questions: [{ name, kind, class }], records: [{ name, kind, ttl, target }] }, or invalid for what is
' no DNS. target: the name that a PTR or an SRV points to.
function dnsRead(b as object) as dynamic
    if b.Count() < 12 then return invalid
    message = { id: 256 * b[0] + b[1], isAnswer: b[2] >= 128, questions: [], records: [] }
    questions = 256 * b[4] + b[5]
    records = 256 * (b[6] + b[8] + b[10]) + b[7] + b[9] + b[11]
    ' An honest message has a few dozen at most.
    if questions > 200 or records > 200 then return invalid
    at = 12
    for i = 1 to questions
        name = dnsNameAt(b, at)
        if name = invalid then return invalid
        at = name.after
        if at + 4 > b.Count() then return invalid
        message.questions.push({ name: name.labels, kind: 256 * b[at] + b[at + 1], class: 256 * (b[at + 2] and 127) + b[at + 3] })
        at = at + 4
    end for
    for i = 1 to records
        name = dnsNameAt(b, at)
        if name = invalid then return invalid
        at = name.after
        if at + 10 > b.Count() then return invalid
        record = { name: name.labels, kind: 256 * b[at] + b[at + 1], ttl: 65535, target: invalid }
        ' Eighteen hours are as good as for ever here.
        if b[at + 4] = 0 and b[at + 5] = 0 then record.ttl = 256 * b[at + 6] + b[at + 7]
        size = 256 * b[at + 8] + b[at + 9]
        at = at + 10
        if at + size > b.Count() then return invalid
        target = invalid
        if record.kind = 12 then target = dnsNameAt(b, at)
        if record.kind = 33 and size > 6 then target = dnsNameAt(b, at + 6)
        if target <> invalid then record.target = target.labels
        message.records.push(record)
        at = at + size
    end for
    return message
end function

' The name at a place, which may go on at an earlier place, and where the message goes on after it.
function dnsNameAt(b as object, start as integer) as dynamic
    labels = []
    at = start
    after = -1
    for steps = 1 to 128
        if at >= b.Count() then return invalid
        size = b[at]
        if size >= 192
            if at + 1 >= b.Count() then return invalid
            if after < 0 then after = at + 2
            at = 256 * (size - 192) + b[at + 1]
        else if size > 63
            return invalid
        else if size = 0
            if after < 0 then after = at + 1
            return { labels: labels, after: after }
        else
            if at + 1 + size > b.Count() then return invalid
            labels.push(bytesSlice(b, at + 1, size).ToAsciiString())
            at = at + 1 + size
        end if
    end for
    return invalid
end function
