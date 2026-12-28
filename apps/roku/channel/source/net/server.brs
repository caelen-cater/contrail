' The channel's own port, for senders on the same network (section 6): a WebSocket server (RFC 6455) on
' roStreamSocket, with nothing but what the protocol uses.
'
' A connection: socket, id (of roStreamSocket), name (the engine's, 0 before the upgrade), in (bytes that are
' not used yet), out (bytes that are not sent yet), parts (a message in several frames), since, closing.

function serverStart(port as object) as dynamic
    for number = 27272 to 27281
        address = CreateObject("roSocketAddress")
        address.SetPort(number)
        socket = CreateObject("roStreamSocket")
        socket.SetMessagePort(port)
        socket.SetReuseAddr(true)
        if socket.SetAddress(address)
            socket.NotifyReadable(true)
            if socket.Listen(8) and socket.eOK() then return { socket: socket, id: socket.GetID(), number: number, connections: {}, buffer: bytesNew(8192) }
        end if
        socket.Close()
    end for
    return invalid
end function

' This device's addresses. There is none while it has no network.
function deviceAddresses() as object
    list = []
    addresses = CreateObject("roDeviceInfo").GetIPAddrs()
    for each name in addresses
        address = addresses[name]
        if address <> "" and address <> "0.0.0.0" then list.push(address)
    end for
    return list
end function

' The same with the server's port, for the link.
function serverAddresses(server as dynamic) as object
    list = []
    if server = invalid then return list
    for each address in deviceAddresses()
        list.push(address + ":" + server.number.ToStr())
    end for
    return list
end function

' Something happened on one of the sockets. Gives what is to be told to the engine:
' [{ connection, what: "open" | "text" | "binary" | "closed", text, bytes }]
function serverEvent(server as object, id as integer, now as longinteger) as object
    news = []
    if id = server.id
        ' One message can stand for several people at the door.
        while server.socket.IsReadable()
            socket = server.socket.Accept()
            if socket = invalid then return news
            ' More than this at once is nobody watching television.
            if server.connections.Count() >= 40
                socket.Close()
            else
                socket.SetMessagePort(server.socket.GetMessagePort())
                socket.NotifyReadable(true)
                connection = { socket: socket, id: socket.GetID(), name: 0, in: bytesNew(), out: bytesNew(), parts: invalid, since: now, closing: false }
                server.connections[connection.id.ToStr()] = connection
            end if
        end while
        return news
    end if
    connection = server.connections[id.ToStr()]
    if connection = invalid then return news
    if connection.out.Count() > 0 then serverFlush(server, connection)
    if connection.socket.IsReadable()
        count = connection.socket.Receive(server.buffer, 0, 8192)
        if count > 0
            connection.in.append(bytesSlice(server.buffer, 0, count))
            serverRead(server, connection, news)
        else if count = 0 or not connection.socket.eOK()
            serverDrop(server, connection)
            news.push({ connection: connection, what: "closed" })
        end if
    end if
    return news
end function

' Connections that have not become a WebSocket within ten seconds.
sub serverTidy(server as object, now as longinteger)
    for each key in server.connections.Keys()
        connection = server.connections[key]
        if connection.name = 0 and connection.since + 10000& < now then serverDrop(server, connection)
    end for
end sub

sub serverDrop(server as object, connection as object)
    connection.socket.Close()
    server.connections.Delete(connection.id.ToStr())
end sub

sub serverRead(server as object, connection as object, news as object)
    if not connection.DoesExist("upgraded")
        head = serverHead(connection.in)
        if head = invalid
            if connection.in.Count() > 8192 then serverDrop(server, connection)
            return
        end if
        connection.in = bytesSlice(connection.in, head.size, connection.in.Count() - head.size)
        key = head.fields["sec-websocket-key"]
        if head.path <> "/v1/ws" or key = invalid
            serverSend(server, connection, bytesFromText("HTTP/1.1 404 Not Found" + Chr(13) + Chr(10) + "Content-Length: 0" + Chr(13) + Chr(10) + "Connection: close" + Chr(13) + Chr(10) + Chr(13) + Chr(10)))
            serverDrop(server, connection)
            return
        end if
        connection.upgraded = true
        lines = ["HTTP/1.1 101 Switching Protocols", "Upgrade: websocket", "Connection: Upgrade", "Sec-WebSocket-Accept: " + serverAccept(key), "", ""]
        serverSend(server, connection, bytesFromText(lines.Join(Chr(13) + Chr(10))))
        news.push({ connection: connection, what: "open" })
    end if
    while true
        frame = serverFrame(connection)
        if frame = invalid then return
        if frame.refusal <> 0
            serverRefuse(server, connection, frame.refusal, news)
            return
        else if frame.kind = 8
            serverRefuse(server, connection, 1000, news)
            return
        else if frame.kind = 9
            serverWrite(server, connection, 10, frame.body)
        else if frame.kind = 0 or frame.kind = 1 or frame.kind = 2
            if frame.kind <> 0
                connection.parts = { kind: frame.kind, body: frame.body }
            else if connection.parts <> invalid
                ' Each piece may be small and their number endless.
                if connection.parts.body.Count() + frame.body.Count() > 65536
                    serverRefuse(server, connection, 4009, news)
                    return
                end if
                connection.parts.body.append(frame.body)
            end if
            if frame.last and connection.parts <> invalid
                if connection.parts.kind = 1
                    news.push({ connection: connection, what: "text", text: connection.parts.body.ToAsciiString() })
                else
                    news.push({ connection: connection, what: "binary", bytes: connection.parts.body })
                end if
                connection.parts = invalid
            end if
        end if
    end while
end sub

sub serverRefuse(server as object, connection as object, code as integer, news as object)
    serverClose(server, connection, code)
    news.push({ connection: connection, what: "closed" })
end sub

' The path and the fields of a request, and how long all of it is. invalid while there is more to come.
function serverHead(b as object) as dynamic
    size = 0
    for i = 3 to b.Count() - 1
        if b[i] = 10 and b[i - 1] = 13 and b[i - 2] = 10 and b[i - 3] = 13
            size = i + 1
            exit for
        end if
    end for
    if size = 0 then return invalid
    lines = bytesSlice(b, 0, size).ToAsciiString().Split(Chr(13) + Chr(10))
    words = lines[0].Split(" ")
    path = ""
    if words.Count() = 3 and words[0] = "GET" then path = words[1].Split("?")[0]
    fields = {}
    for i = 1 to lines.Count() - 1
        at = Instr(1, lines[i], ":")
        if at > 0 then fields[LCase(Left(lines[i], at - 1))] = Mid(lines[i], at + 1).Trim()
    end for
    return { path: path, fields: fields, size: size }
end function

function serverAccept(key as string) as string
    return hashWith("sha1", bytesFromText(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11")).ToBase64String()
end function

' Takes the next whole frame out of what has come in, or gives invalid. With a refusal, the connection has to be
' closed with that code.
function serverFrame(connection as object) as dynamic
    b = connection.in
    have = b.Count()
    if have < 2 then return invalid
    size = b[1] and 127
    at = 2
    if size = 126
        if have < 4 then return invalid
        size = b[2] * 256 + b[3]
        at = 4
    else if size = 127
        if have < 10 then return invalid
        ' Anything with more than 17 bits is too long, whatever it is exactly.
        size = 1048576
        if b[2] = 0 and b[3] = 0 and b[4] = 0 and b[5] = 0 and b[6] = 0 and b[7] < 2 then size = b[7] * 65536 + b[8] * 256 + b[9]
        at = 10
    end if
    ' What a client sends has to be masked.
    if b[1] < 128 then return { refusal: 4000 }
    ' No envelope is longer.
    if size > 65536 then return { refusal: 4009 }
    if have < at + 4 + size then return invalid
    body = bytesSlice(b, at + 4, size)
    for i = 0 to size - 1
        x = body[i]
        y = b[at + (i and 3)]
        body[i] = (x or y) - (x and y)
    end for
    connection.in = bytesSlice(b, at + 4 + size, have - at - 4 - size)
    return { refusal: 0, last: b[0] >= 128, kind: b[0] and 15, body: body }
end function

' kind: 1 is text, 2 is binary, 8 closes, 10 answers a ping.
sub serverWrite(server as object, connection as object, kind as integer, body as object)
    out = CreateObject("roByteArray")
    out.push(128 or kind)
    size = body.Count()
    if size < 126
        out.push(size)
    else if size < 65536
        out.push(126)
        out.push(size >> 8)
        out.push(size and 255)
    else
        out.append(bytesFromList([127, 0, 0, 0, 0, 0, size >> 16, (size >> 8) and 255, size and 255]))
    end if
    out.append(body)
    serverSend(server, connection, out)
end sub

sub serverClose(server as object, connection as object, code as integer)
    body = CreateObject("roByteArray")
    body.push(code >> 8)
    body.push(code and 255)
    serverWrite(server, connection, 8, body)
    serverDrop(server, connection)
end sub

sub serverSend(server as object, connection as object, b as object)
    connection.out.append(b)
    serverFlush(server, connection)
end sub

' As much as the socket takes now. The rest goes when it says that there is room again.
sub serverFlush(server as object, connection as object)
    size = connection.out.Count()
    sent = connection.socket.Send(connection.out, 0, size)
    if sent < 0 then sent = 0
    connection.out = bytesSlice(connection.out, sent, size - sent)
    connection.socket.NotifyWritable(connection.out.Count() > 0)
    ' Someone who does not read is not waited for.
    if connection.out.Count() > 1048576 then serverDrop(server, connection)
end sub
