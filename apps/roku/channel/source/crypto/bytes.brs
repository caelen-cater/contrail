' Byte strings are roByteArrays everywhere.

function toInteger(x as integer) as integer
    return x
end function

function bytesNew(size = 0 as integer) as object
    b = CreateObject("roByteArray")
    if size > 0 then b[size - 1] = 0
    return b
end function

function bytesFromHex(text as string) as object
    b = CreateObject("roByteArray")
    b.FromHexString(text)
    return b
end function

function bytesToHex(b as object) as string
    return LCase(b.ToHexString())
end function

' UTF-8.
function bytesFromText(text as string) as object
    b = CreateObject("roByteArray")
    b.FromAsciiString(text)
    return b
end function

function bytesFromList(list as object) as object
    b = CreateObject("roByteArray")
    for each x in list
        b.push(x)
    end for
    return b
end function

function bytesSlice(b as object, start as integer, size as integer) as object
    out = CreateObject("roByteArray")
    for i = start to start + size - 1
        out.push(b[i])
    end for
    return out
end function

' Looks at every byte whatever it finds, because some of these are secrets.
function bytesEqual(a as object, b as object) as boolean
    if a.Count() <> b.Count() then return false
    different = 0
    for i = 0 to a.Count() - 1
        different = different or (a[i] - b[i])
    end for
    return different = 0
end function

function bytesAreZero(b as object) as boolean
    any = 0
    for i = 0 to b.Count() - 1
        any = any or b[i]
    end for
    return any = 0
end function

' -1, 0 or 1, byte by byte, the shorter one first.
function bytesCompare(a as object, b as object) as integer
    size = a.Count()
    if b.Count() < size then size = b.Count()
    for i = 0 to size - 1
        if a[i] < b[i] then return -1
        if a[i] > b[i] then return 1
    end for
    if a.Count() < b.Count() then return -1
    if a.Count() > b.Count() then return 1
    return 0
end function

' base64 without padding, and with - and _ for + and /.
function bytesToBase64Url(b as object) as string
    return b.ToBase64String().Replace("+", "-").Replace("/", "_").Replace("=", "")
end function

' invalid when text is not exactly what bytesToBase64Url gives for some bytes.
function bytesFromBase64Url(text as string) as dynamic
    plain = text.Replace("-", "+").Replace("_", "/")
    while (Len(plain) mod 4) <> 0
        plain = plain + "="
    end while
    b = CreateObject("roByteArray")
    b.FromBase64String(plain)
    if bytesToBase64Url(b) <> text then return invalid
    return b
end function

function bytesToBase32(b as object) as string
    letters = "abcdefghijklmnopqrstuvwxyz234567"
    out = ""
    value = 0
    have = 0
    for i = 0 to b.Count() - 1
        value = ((value and 255) * 256) + b[i]
        have = have + 8
        while have >= 5
            have = have - 5
            out = out + Mid(letters, ((value >> have) and 31) + 1, 1)
        end while
    end for
    if have > 0 then out = out + Mid(letters, ((value << (5 - have)) and 31) + 1, 1)
    return out
end function
