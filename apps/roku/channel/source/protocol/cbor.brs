' CBOR as section 2 of the protocol wants it: deterministic when written, and strict when read.
'
' A map is a roAssociativeArray that minds upper and lower case, so its fields are read with ["name"] and
' never with a dot. What version 1 does not use (null, floats, tags, other simple values, and numbers past
' 2^63) is read as invalid: the field is there, and has no usable value.

function cborMap() as object
    map = CreateObject("roAssociativeArray")
    map.SetModeCaseSensitive()
    return map
end function

' "int", "text", "bytes", "bool", "list", "map" or "nothing".
function kindOf(x as dynamic) as string
    name = LCase(type(x))
    if name = "integer" or name = "roint" or name = "rointeger" or name = "longinteger" or name = "rolonginteger" then return "int"
    if name = "string" or name = "rostring" then return "text"
    if name = "robytearray" then return "bytes"
    if name = "boolean" or name = "roboolean" then return "bool"
    if name = "roarray" then return "list"
    if name = "roassociativearray" then return "map"
    return "nothing"
end function

function cborEncode(x as dynamic) as object
    out = CreateObject("roByteArray")
    cborPut(out, x)
    return out
end function

' cbor(["label", ...]): what the protocol signs, hashes and binds.
function cborLabelled(label as string, parts as object) as object
    list = [label]
    list.append(parts)
    return cborEncode(list)
end function

sub cborPut(out as object, x as dynamic)
    kind = kindOf(x)
    if kind = "int"
        if x < 0 then cborHead(out, 32, -1& - x) else cborHead(out, 0, x)
    else if kind = "text"
        b = bytesFromText(x)
        cborHead(out, 96, b.Count())
        out.append(b)
    else if kind = "bytes"
        cborHead(out, 64, x.Count())
        out.append(x)
    else if kind = "bool"
        if x then out.push(245) else out.push(244)
    else if kind = "list"
        cborHead(out, 128, x.Count())
        for each item in x
            cborPut(out, item)
        end for
    else if kind = "map"
        keys = []
        for each key in x
            if x[key] <> invalid then cborInsert(keys, key)
        end for
        cborHead(out, 160, keys.Count())
        for each key in keys
            cborPut(out, key)
            cborPut(out, x[key])
        end for
    end if
end sub

sub cborHead(out as object, major as integer, n as longinteger)
    if n < 24&
        out.push(major + toInteger(n))
        return
    end if
    if n < 256&
        width = 1 : code = 24
    else if n < 65536&
        width = 2 : code = 25
    else if n < 4294967296&
        width = 4 : code = 26
    else
        width = 8 : code = 27
    end if
    out.push(major + code)
    at = out.Count()
    for i = at + width - 1 to at step -1
        out[i] = toInteger(n and 255&)
        n = n \ 256&
    end for
end sub

' Shorter keys first, then by their bytes. That is the order of the encodings.
sub cborInsert(keys as object, key as string)
    at = keys.Count()
    keys.push(key)
    while at > 0
        if not cborComesFirst(key, keys[at - 1]) then exit while
        keys[at] = keys[at - 1]
        at = at - 1
    end while
    keys[at] = key
end sub

function cborComesFirst(a as string, b as string) as boolean
    if Len(a) <> Len(b) then return Len(a) < Len(b)
    return bytesCompare(bytesFromText(a), bytesFromText(b)) < 0
end function

' The map that these bytes are, whole, or invalid.
function cborDecodeMap(b as object) as dynamic
    reader = { b: b, at: 0, size: b.Count(), bad: false }
    x = cborTake(reader, 0)
    if reader.bad or reader.at <> reader.size or kindOf(x) <> "map" then return invalid
    return x
end function

' The next value. Sets reader.bad when there is none.
function cborTake(reader as object, depth as integer) as dynamic
    if depth > 64 or reader.at >= reader.size
        reader.bad = true
        return invalid
    end if
    first = reader.b[reader.at]
    reader.at = reader.at + 1
    major = first >> 5
    info = first and 31
    n = 1& * info
    huge = false
    if info >= 24
        width = 0
        if info < 28 then width = 1 << (info - 24)
        if width = 0 or reader.at + width > reader.size
            reader.bad = true
            return invalid
        end if
        n = 0&
        huge = width = 8 and reader.b[reader.at] > 127
        if not huge
            for i = reader.at to reader.at + width - 1
                n = n * 256& + reader.b[i]
            end for
        end if
        reader.at = reader.at + width
    end if

    if major = 0
        if huge then return invalid
        if n < 2147483648& then return toInteger(n)
        return n
    else if major = 1
        if huge then return invalid
        return -1& - n
    else if major = 7
        if info = 20 then return false
        if info = 21 then return true
        if info = 24 and n < 32& then reader.bad = true
        return invalid
    else if major = 6
        cborTake(reader, depth + 1)
        return invalid
    end if

    ' A length. Every item takes a byte at least, so none can be more than what is left.
    if huge or n > reader.size - reader.at
        reader.bad = true
        return invalid
    end if
    count = toInteger(n)
    if major = 2 or major = 3
        b = bytesSlice(reader.b, reader.at, count)
        reader.at = reader.at + count
        if major = 2 then return b
        points = pointsFromUtf8(b)
        if points = invalid
            reader.bad = true
            return invalid
        end if
        ' A zero byte could end a text early, and two different keys would look the same.
        for i = 0 to points.Count() - 1
            if points[i] = 0
                points[i] = 65533
                b = invalid
            end if
        end for
        if b = invalid then b = utf8FromPoints(points)
        return b.ToAsciiString()
    else if major = 4
        list = []
        for i = 1 to count
            list.push(cborTake(reader, depth + 1))
            if reader.bad then return invalid
        end for
        return list
    end if
    map = cborMap()
    for i = 1 to count
        key = cborTake(reader, depth + 1)
        if reader.bad or kindOf(key) <> "text"
            reader.bad = true
            return invalid
        end if
        if map.DoesExist(key)
            reader.bad = true
            return invalid
        end if
        value = cborTake(reader, depth + 1)
        if reader.bad then return invalid
        map[key] = value
    end for
    return map
end function

' Whether a field has a value of this kind. What a reader needs, it asks for with this.
function fieldIs(map as object, key as string, kind as string) as boolean
    if kind = "uint"
        if kindOf(map[key]) <> "int" then return false
        return map[key] >= 0
    end if
    return kindOf(map[key]) = kind
end function

' The same for a field that may be missing. One that is there and has another kind is malformed.
function fieldMayBe(map as object, key as string, kind as string) as boolean
    return not map.DoesExist(key) or fieldIs(map, key, kind)
end function
