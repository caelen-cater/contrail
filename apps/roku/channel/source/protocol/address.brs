' Addresses of relays (section 5.1) and the link in the QR code (section 8.2).

' { secure, host, port } with port 0 for the usual one, or invalid.
function addressParse(text as string) as dynamic
    text = text.Trim()
    scheme = ""
    at = Instr(1, text, "://")
    if at > 0
        scheme = LCase(Left(text, at - 1))
        text = Mid(text, at + 3)
        if scheme <> "http" and scheme <> "https" then return invalid
    end if
    host = LCase(text)
    port = 0
    at = addressPortAt(text)
    if at > 0
        host = LCase(Left(text, at - 1))
        port = addressPort(Mid(text, at + 1))
        if port = 0 then return invalid
    end if
    if not addressHostIsValid(host) then return invalid
    secure = scheme = "https" or (scheme = "" and not addressIsLoopback(host))
    usual = 80
    if secure then usual = 443
    if port = usual then port = 0
    return { secure: secure, host: host, port: port }
end function

' Where the colon before the port is, or 0. The colons of an IPv6 address are inside its brackets.
function addressPortAt(text as string) as integer
    at = Instr(1, text, "]") + 1
    found = 0
    while true
        at = Instr(at, text, ":")
        if at = 0 then return found
        found = at
        at = at + 1
    end while
    return found
end function

function addressPort(text as string) as integer
    if text = "" or Len(text) > 5 or not textIsMadeOf(text, "0123456789") then return 0
    port = Val(text, 10)
    if port > 65535 then return 0
    return port
end function

function addressHostIsValid(host as string) as boolean
    if host = "[::1]" then return true
    ' An IPv6 relay has to be typed on a television. So far nobody has asked for one.
    if host = "" or Len(host) > 253 then return false
    if not textIsMadeOf(host, "abcdefghijklmnopqrstuvwxyz0123456789-._") then return false
    return Left(host, 1) <> "." and Right(host, 1) <> "." and Instr(1, host, "..") = 0
end function

function addressIsLoopback(host as string) as boolean
    return host = "localhost" or host = "127.0.0.1" or host = "[::1]"
end function

' What is signed, and what a Host header holds.
function addressHostValue(address as object) as string
    if address.port = 0 then return address.host
    return address.host + ":" + address.port.ToStr()
end function

function addressOrigin(address as object) as string
    if address.secure then return "https://" + addressHostValue(address)
    return "http://" + addressHostValue(address)
end function

' The relay host: the form for r in the link.
function addressText(address as object) as string
    if address.secure = addressIsLoopback(address.host) then return addressOrigin(address)
    return addressHostValue(address)
end function

' What to type into a browser. A public name does on its own. Everywhere else browsers try http first.
function addressSite(address as object) as string
    named = Instr(1, address.host, ".") > 0 and Right(address.host, 6) <> ".local"
    named = named and not textIsMadeOf(Right(address.host, 1), "0123456789]")
    if address.secure and named and address.port = 0 then return address.host
    return addressOrigin(address)
end function

function addressSocketUrl(address as object, room as string) as string
    scheme = "ws"
    if address.secure then scheme = "wss"
    return scheme + "://" + addressHostValue(address) + "/v1/ws?room=" + room
end function

' relay is an address or invalid, direct a list of "<address>:<port>".
function linkBuild(device as string, relay as dynamic, direct as object, secret as object) as string
    ' Without a relay the link's host only opens the app.
    origin = "https://contrail.sh"
    r = ""
    if relay <> invalid
        origin = addressOrigin(relay)
        r = addressText(relay)
    end if
    url = origin + "/c/" + device + "?r=" + r
    for each place in direct
        url = url + "&a=" + place
    end for
    return url + "#k=" + bytesToBase64Url(secret)
end function

' Whether a relay stands in somebody's own network. Such a relay has made its own certificate, and nobody else
' can vouch for it: it is taken as it is, which costs nothing that the protocol does not protect by itself.
function addressIsPrivate(address as object) as boolean
    host = address.host
    if addressIsLoopback(host) or Right(host, 6) = ".local" or Instr(1, host, ".") = 0 then return true
    parts = host.Split(".")
    if parts.Count() <> 4 or not textIsMadeOf(host, "0123456789.") then return false
    first = Val(parts[0], 10)
    second = Val(parts[1], 10)
    if first = 10 or first = 127 then return true
    if first = 192 and second = 168 then return true
    if first = 172 and second >= 16 and second <= 31 then return true
    return (first = 169 and second = 254) or (first = 100 and second >= 64 and second <= 127)
end function
