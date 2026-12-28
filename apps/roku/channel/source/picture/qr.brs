' QR codes (ISO/IEC 18004): bytes, error correction level M, versions 1 to 10, which is up to 213 bytes.
' Only what a link needs.

' { size, rows } with rows of 0 and 1, or invalid when the text is too long.
function qrEncode(text as string) as dynamic
    data = bytesFromText(text)
    version = 0
    for v = 10 to 1 step -1
        if data.Count() <= qrRoom(v) then version = v
    end for
    if version = 0 then return invalid
    qr = { size: 17 + 4 * version, version: version, rows: [], fixed: [] }
    for y = 0 to qr.size - 1
        row = []
        plain = []
        for x = 0 to qr.size - 1
            row.push(0)
            plain.push(false)
        end for
        qr.rows.push(row)
        qr.fixed.push(plain)
    end for
    qrDrawPatterns(qr)
    qrDrawFormat(qr, 0)
    qrDrawBits(qr, qrCodewords(data, version))

    ' A mask breaks up patterns that confuse a reader. The standard says how to rate the eight.
    best = -1
    chosen = 0
    for mask = 0 to 7
        qrMask(qr, mask)
        qrDrawFormat(qr, mask)
        points = qrPenalty(qr)
        if best < 0 or points < best
            best = points
            chosen = mask
        end if
        ' The same mask again takes it away.
        qrMask(qr, mask)
    end for
    qrMask(qr, chosen)
    qrDrawFormat(qr, chosen)
    return { size: qr.size, rows: qr.rows }
end function

' Level M of table 9: all codewords, error correction codewords in a block, blocks.
function qrShape(version as integer) as object
    return [[26, 10, 1], [44, 16, 1], [70, 26, 1], [100, 18, 2], [134, 24, 2], [172, 16, 4], [196, 18, 4], [242, 22, 4], [292, 22, 5], [346, 26, 5]][version - 1]
end function

' How many bytes of text fit: the rest is the mode, the length and error correction.
function qrRoom(version as integer) as integer
    shape = qrShape(version)
    room = shape[0] - shape[1] * shape[2] - 2
    if version = 10 then room = room - 1
    return room
end function

function qrXor(a as integer, b as integer) as integer
    return (a or b) - (a and b)
end function

function qrCodewords(data as object, version as integer) as object
    shape = qrShape(version)
    dataCount = shape[0] - shape[1] * shape[2]
    ' Four bits for "bytes", then the length in 8 or 16 bits, then the text, half a byte late all the way.
    size = data.Count()
    if version = 10
        head = [64 or (size >> 12), (size >> 4) and 255]
    else
        head = [64 or (size >> 4)]
    end if
    all = head
    held = size and 15
    for each byte in data
        all.push((held << 4) or (byte >> 4))
        held = byte and 15
    end for
    all.push(held << 4)
    filler = 236
    while all.Count() < dataCount
        all.push(filler)
        filler = 253 - filler
    end while

    ' Blocks of nearly the same length, the longer ones last, each with its own error correction. Then the
    ' first of each block, the second of each, and so on.
    generator = qrGenerator(shape[1])
    blocks = []
    corrections = []
    short = dataCount \ shape[2]
    at = 0
    for i = 1 to shape[2]
        length = short
        if i > shape[2] - (dataCount mod shape[2]) then length = short + 1
        block = []
        for j = at to at + length - 1
            block.push(all[j])
        end for
        at = at + length
        blocks.push(block)
        corrections.push(qrRemainder(block, generator))
    end for
    out = []
    for i = 0 to short
        for each block in blocks
            if i < block.Count() then out.push(block[i])
        end for
    end for
    for i = 0 to shape[1] - 1
        for each correction in corrections
            out.push(correction[i])
        end for
    end for
    return out
end function

' Powers and logarithms of 2 in the field of 256 elements that QR codes use.
function qrField() as object
    all = GetGlobalAA()
    if all.qrField = invalid
        powers = []
        logs = []
        logs[255] = 0
        x = 1
        for i = 0 to 254
            powers.push(x)
            logs[x] = i
            x = x * 2
            if x > 255 then x = qrXor(x, 285)
        end for
        all.qrField = { powers: powers, logs: logs }
    end if
    return all.qrField
end function

function qrMultiply(a as integer, b as integer) as integer
    if a = 0 or b = 0 then return 0
    field = qrField()
    return field.powers[(field.logs[a] + field.logs[b]) mod 255]
end function

' (x - 1)(x - 2)(x - 4)... with count factors, without its leading 1, highest first.
function qrGenerator(count as integer) as object
    out = []
    for i = 1 to count - 1
        out.push(0)
    end for
    out.push(1)
    root = 1
    for i = 1 to count
        for j = 0 to count - 1
            out[j] = qrMultiply(out[j], root)
            if j + 1 < count then out[j] = qrXor(out[j], out[j + 1])
        end for
        root = qrMultiply(root, 2)
    end for
    return out
end function

function qrRemainder(block as object, generator as object) as object
    count = generator.Count()
    out = []
    for i = 1 to count
        out.push(0)
    end for
    for each byte in block
        factor = qrXor(byte, out.Shift())
        out.push(0)
        for i = 0 to count - 1
            out[i] = qrXor(out[i], qrMultiply(generator[i], factor))
        end for
    end for
    return out
end function

sub qrSet(qr as object, x as integer, y as integer, dark as integer)
    qr.rows[y][x] = dark
    qr.fixed[y][x] = true
end sub

function qrBit(value as integer, at as integer) as integer
    return (value >> at) and 1
end function

sub qrDrawPatterns(qr as object)
    size = qr.size
    for i = 0 to size - 1
        qrSet(qr, 6, i, (i + 1) and 1)
        qrSet(qr, i, 6, (i + 1) and 1)
    end for
    ' The three finders with the light line around them.
    for each corner in [[3, 3], [size - 4, 3], [3, size - 4]]
        for dy = -4 to 4
            for dx = -4 to 4
                x = corner[0] + dx
                y = corner[1] + dy
                if x >= 0 and x < size and y >= 0 and y < size
                    far = Abs(dx)
                    if Abs(dy) > far then far = Abs(dy)
                    dark = 1
                    if far = 2 or far = 4 then dark = 0
                    qrSet(qr, x, y, dark)
                end if
            end for
        end for
    end for
    places = [[], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]][qr.version - 1]
    last = size - 7
    ' By number: "for each" keeps its place in the list itself, so two of them over one list get in each other's way.
    for i = 0 to places.Count() - 1
        for j = 0 to places.Count() - 1
            cx = places[i]
            cy = places[j]
            if not ((cx = 6 and cy = 6) or (cx = 6 and cy = last) or (cx = last and cy = 6))
                for dy = -2 to 2
                    for dx = -2 to 2
                        dark = 1
                        if (Abs(dx) = 1 and Abs(dy) < 2) or (Abs(dy) = 1 and Abs(dx) < 2) then dark = 0
                        qrSet(qr, cx + dx, cy + dy, dark)
                    end for
                end for
            end if
        end for
    end for
    if qr.version >= 7
        rest = qr.version
        for i = 1 to 12
            rest = qrXor(rest << 1, (rest >> 11) * 7973)
        end for
        bits = (qr.version << 12) or rest
        for i = 0 to 17
            qrSet(qr, size - 11 + (i mod 3), i \ 3, qrBit(bits, i))
            qrSet(qr, i \ 3, size - 11 + (i mod 3), qrBit(bits, i))
        end for
    end if
end sub

' Level M is 00, so the five bits are the mask alone.
sub qrDrawFormat(qr as object, mask as integer)
    rest = mask
    for i = 1 to 10
        rest = qrXor(rest << 1, (rest >> 9) * 1335)
    end for
    bits = qrXor((mask << 10) or rest, 21522)
    size = qr.size
    for i = 0 to 5
        qrSet(qr, 8, i, qrBit(bits, i))
        qrSet(qr, 5 - i, 8, qrBit(bits, 9 + i))
    end for
    qrSet(qr, 8, 7, qrBit(bits, 6))
    qrSet(qr, 8, 8, qrBit(bits, 7))
    qrSet(qr, 7, 8, qrBit(bits, 8))
    for i = 0 to 7
        qrSet(qr, size - 1 - i, 8, qrBit(bits, i))
    end for
    for i = 8 to 14
        qrSet(qr, 8, size - 15 + i, qrBit(bits, i))
    end for
    qrSet(qr, 8, size - 8, 1)
end sub

' Two columns at a time from the right, up and then down.
sub qrDrawBits(qr as object, words as object)
    at = 0
    total = words.Count() * 8
    right = qr.size - 1
    up = true
    while right >= 1
        if right = 6 then right = 5
        for step1 = 0 to qr.size - 1
            y = step1
            if up then y = qr.size - 1 - step1
            for x = right to right - 1 step -1
                if not qr.fixed[y][x] and at < total
                    qr.rows[y][x] = qrBit(words[at \ 8], 7 - (at and 7))
                    at = at + 1
                end if
            end for
        end for
        up = not up
        right = right - 2
    end while
end sub

sub qrMask(qr as object, mask as integer)
    for y = 0 to qr.size - 1
        row = qr.rows[y]
        fixed = qr.fixed[y]
        for x = 0 to qr.size - 1
            if not fixed[x]
                if mask = 0
                    turn = (x + y) and 1
                else if mask = 1
                    turn = y and 1
                else if mask = 2
                    turn = x mod 3
                else if mask = 3
                    turn = (x + y) mod 3
                else if mask = 4
                    turn = (x \ 3 + y \ 2) and 1
                else if mask = 5
                    turn = (x * y and 1) + (x * y) mod 3
                else if mask = 6
                    turn = ((x * y) + (x * y) mod 3) and 1
                else
                    turn = ((x + y) + (x * y) mod 3) and 1
                end if
                if turn = 0 then row[x] = 1 - row[x]
            end if
        end for
    end for
end sub

function qrPenalty(qr as object) as integer
    size = qr.size
    rows = qr.rows
    points = 0
    dark = 0
    for a = 0 to size - 1
        ' Along row a, and along column a.
        runs = [0, 0]
        lasts = [-1, -1]
        recent = [0, 0]
        for b = 0 to size - 1
            here = [rows[a][b], rows[b][a]]
            dark = dark + here[0]
            for way = 0 to 1
                if here[way] = lasts[way]
                    runs[way] = runs[way] + 1
                    if runs[way] = 5 then points = points + 3
                    if runs[way] > 5 then points = points + 1
                else
                    runs[way] = 1
                    lasts[way] = here[way]
                end if
                ' The last eleven: 1011101 with four light ones before or after it looks like a finder.
                recent[way] = ((recent[way] << 1) or here[way]) and 2047
                if b >= 10 and (recent[way] = 1488 or recent[way] = 93) then points = points + 40
            end for
            if a > 0 and b > 0
                sum = rows[a][b] + rows[a - 1][b] + rows[a][b - 1] + rows[a - 1][b - 1]
                if sum = 0 or sum = 4 then points = points + 3
            end if
        end for
    end for
    ' Ten for every five per cent away from half dark.
    away = Abs(20 * dark - 10 * size * size)
    return points + (away \ (size * size)) * 10
end function
