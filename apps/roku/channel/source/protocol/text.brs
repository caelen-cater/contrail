' Text that comes from other devices. All of it works on bytes, because Mid, Len and Asc have not counted
' the same way in every version of the system.

' The code points of UTF-8, or invalid when it is not UTF-8.
function pointsFromUtf8(b as object) as dynamic
    points = []
    i = 0
    size = b.Count()
    while i < size
        first = b[i]
        if first < 128
            points.push(first)
            i = i + 1
        else
            if first >= 194 and first <= 223
                more = 1 : least = 128 : point = first and 31
            else if first >= 224 and first <= 239
                more = 2 : least = 2048 : point = first and 15
            else if first >= 240 and first <= 244
                more = 3 : least = 65536 : point = first and 7
            else
                return invalid
            end if
            if i + more >= size then return invalid
            for j = i + 1 to i + more
                if (b[j] and 192) <> 128 then return invalid
                point = (point << 6) or (b[j] and 63)
            end for
            if point < least or point > 1114111 or (point >= 55296 and point <= 57343) then return invalid
            points.push(point)
            i = i + more + 1
        end if
    end while
    return points
end function

function utf8FromPoints(points as object) as object
    b = CreateObject("roByteArray")
    for each p in points
        if p < 128
            b.push(p)
        else if p < 2048
            b.push(192 or (p >> 6))
            b.push(128 or (p and 63))
        else if p < 65536
            b.push(224 or (p >> 12))
            b.push(128 or ((p >> 6) and 63))
            b.push(128 or (p and 63))
        else
            b.push(240 or (p >> 18))
            b.push(128 or ((p >> 12) and 63))
            b.push(128 or ((p >> 6) and 63))
            b.push(128 or (p and 63))
        end if
    end for
    return b
end function

' At most max bytes of a text, cut between two characters.
function textCut(text as string, max as integer) as string
    b = bytesFromText(text)
    if b.Count() <= max then return text
    while max > 0 and (b[max] and 192) = 128
        max = max - 1
    end while
    return bytesSlice(b, 0, max).ToAsciiString()
end function

' A stranger's text, fit to be shown: no control characters, nothing that turns the writing direction
' around, no spaces at the ends.
function textClean(text as string, max as integer) as string
    kept = []
    for each p in pointsFromUtf8(bytesFromText(textCut(text, 4 * max)))
        if p = 9 or p = 10 or p = 13 then p = 32
        control = p < 32 or (p >= 127 and p < 160)
        turns = p = 8206 or p = 8207 or p = 1564 or (p >= 8232 and p <= 8238) or (p >= 8294 and p <= 8297) or p = 65279
        if not control and not turns and (p <> 32 or kept.Count() > 0) then kept.push(p)
    end for
    return textCut(utf8FromPoints(kept).ToAsciiString(), max).Trim()
end function

function textIsMadeOf(text as string, letters as string) as boolean
    for i = 1 to Len(text)
        if Instr(1, letters, Mid(text, i, 1)) = 0 then return false
    end for
    return true
end function

' size characters, each picked at random.
function textRandom(size as integer, letters as string) as string
    out = ""
    for i = 1 to size
        out = out + Mid(letters, randomBelow(Len(letters)) + 1, 1)
    end for
    return out
end function
