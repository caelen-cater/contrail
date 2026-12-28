' Pictures that are made on the device. A Roku has a component that writes PNG files, but only from what it has
' drawn on a screen of its own, so this writes them byte by byte: white, in four strengths, two bits a dot. The
' node that shows such a picture gives it its colour with blendColor.

' levels(y) is a row: a roByteArray with 0 (clear) to 3 (solid) for each dot.
function pngFromLevels(width as integer, rows as object) as object
    raw = CreateObject("roByteArray")
    for each row in rows
        raw.push(0)
        for x = 0 to width - 1 step 4
            byte = 0
            for i = x to x + 3
                byte = byte << 2
                if i < width then byte = byte or row[i]
            end for
            raw.push(byte)
        end for
    end for

    out = bytesFromHex("89504e470d0a1a0a")
    head = CreateObject("roByteArray")
    pngPutLong(head, width)
    pngPutLong(head, rows.Count())
    head.append(bytesFromHex("0203000000"))
    pngPutChunk(out, "IHDR", head)
    pngPutChunk(out, "PLTE", bytesFromHex("ffffffffffffffffffffffff"))
    pngPutChunk(out, "tRNS", bytesFromHex("0055aaff"))
    pngPutChunk(out, "IDAT", pngStore(raw))
    pngPutChunk(out, "IEND", CreateObject("roByteArray"))
    return out
end function

' zlib without compression: a picture of a few kilobytes that lives in memory.
function pngStore(raw as object) as object
    out = bytesFromHex("7801")
    size = raw.Count()
    at = 0
    while at < size
        length = size - at
        final = 1
        if length > 65535
            length = 65535
            final = 0
        end if
        out.push(final)
        for each n in [length, 65535 - length]
            out.push(n and 255)
            out.push(n >> 8)
        end for
        out.append(bytesSlice(raw, at, length))
        at = at + length
    end while
    a = 1
    b = 0
    for each byte in raw
        a = (a + byte) mod 65521
        b = (b + a) mod 65521
    end for
    out.push(b >> 8)
    out.push(b and 255)
    out.push(a >> 8)
    out.push(a and 255)
    return out
end function

sub pngPutLong(out as object, n as integer)
    for shift = 24 to 8 step -8
        out.push((n >> shift) and 255)
    end for
    out.push(n and 255)
end sub

sub pngPutChunk(out as object, name as string, data as object)
    body = bytesFromText(name)
    body.append(data)
    pngPutLong(out, data.Count())
    out.append(body)
    pngPutLong(out, pngSum(body))
end sub

' CRC-32.
function pngSum(b as object) as integer
    all = GetGlobalAA()
    if all.pngTable = invalid
        table = []
        for n = 0 to 255
            c = n
            for k = 1 to 8
                half = (c >> 1) and &h7FFFFFFF
                if (c and 1) = 1 then c = (half or &hEDB88320) - (half and &hEDB88320) else c = half
            end for
            table.push(c)
        end for
        all.pngTable = table
    end if
    table = all.pngTable
    c = &hFFFFFFFF
    for each byte in b
        low = c and 255
        t = table[(low or byte) - (low and byte)]
        rest = (c >> 8) and &h00FFFFFF
        c = (t or rest) - (t and rest)
    end for
    return not c
end function
