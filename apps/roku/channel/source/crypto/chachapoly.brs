' ChaCha20-Poly1305 of RFC 8439.
'
' BrightScript has no exclusive or. (a or b) - (a and b) is the same, and never overflows. Sums of two
' Integers wrap around at 32 bits, which cipherWorks in selfcheck.brs makes sure of on this device.

' The key stream: count blocks of 64 bytes from block number counter.
function chacha20Stream(key as object, nonce as object, counter as integer, count as integer) as object
    k = []
    for i = 0 to 7
        k.push(wordFromBytes(key, i * 4))
    end for
    n0 = wordFromBytes(nonce, 0)
    n1 = wordFromBytes(nonce, 4)
    n2 = wordFromBytes(nonce, 8)
    out = CreateObject("roByteArray")
    out[count * 64 - 1] = 0
    at = 0
    for block = counter to counter + count - 1
        x = [&h61707865, &h3320646E, &h79622D32, &h6B206574, k[0], k[1], k[2], k[3], k[4], k[5], k[6], k[7], block, n0, n1, n2]
        start = [&h61707865, &h3320646E, &h79622D32, &h6B206574, k[0], k[1], k[2], k[3], k[4], k[5], k[6], k[7], block, n0, n1, n2]
        for round = 1 to 10
            chachaQuarter(x, 0, 4, 8, 12)
            chachaQuarter(x, 1, 5, 9, 13)
            chachaQuarter(x, 2, 6, 10, 14)
            chachaQuarter(x, 3, 7, 11, 15)
            chachaQuarter(x, 0, 5, 10, 15)
            chachaQuarter(x, 1, 6, 11, 12)
            chachaQuarter(x, 2, 7, 8, 13)
            chachaQuarter(x, 3, 4, 9, 14)
        end for
        for i = 0 to 15
            w = x[i] + start[i]
            out[at] = w and 255
            out[at + 1] = (w >> 8) and 255
            out[at + 2] = (w >> 16) and 255
            out[at + 3] = (w >> 24) and 255
            at = at + 4
        end for
    end for
    return out
end function

' The masks after ">>" are for a shift that would keep the sign. Roku documents one that does not.
sub chachaQuarter(x as object, ia as integer, ib as integer, ic as integer, id as integer)
    a = x[ia] : b = x[ib] : c = x[ic] : d = x[id]
    a = a + b
    d = (d or a) - (d and a)
    d = (d << 16) or ((d >> 16) and 65535)
    c = c + d
    b = (b or c) - (b and c)
    b = (b << 12) or ((b >> 20) and 4095)
    a = a + b
    d = (d or a) - (d and a)
    d = (d << 8) or ((d >> 24) and 255)
    c = c + d
    b = (b or c) - (b and c)
    b = (b << 7) or ((b >> 25) and 127)
    x[ia] = a : x[ib] = b : x[ic] = c : x[id] = d
end sub

function wordFromBytes(b as object, at as integer) as integer
    return b[at] or (b[at + 1] << 8) or (b[at + 2] << 16) or (b[at + 3] << 24)
end function

' The one-time authenticator over parts, which are each padded to 16 bytes, as the AEAD has them.
function poly1305(key as object, parts as object) as object
    r0 = poly1305Limb(key, 0, 1&, 67108863&)
    r1 = poly1305Limb(key, 3, 4&, 67108611&)
    r2 = poly1305Limb(key, 6, 16&, 67092735&)
    r3 = poly1305Limb(key, 9, 64&, 66076671&)
    r4 = poly1305Limb(key, 12, 256&, 1048575&)
    s1 = r1 * 5& : s2 = r2 * 5& : s3 = r3 * 5& : s4 = r4 * 5&
    h0 = 0& : h1 = 0& : h2 = 0& : h3 = 0& : h4 = 0&
    for each part in parts
        size = part.Count()
        for at = 0 to size - 1 step 16
            block = part
            i = at
            if at + 16 > size
                block = bytesSlice(part, at, size - at)
                block[15] = 0
                i = 0
            end if
            h0 = h0 + ((block[i] or (block[i + 1] << 8) or (block[i + 2] << 16) or (block[i + 3] << 24)) and 67108863)
            h1 = h1 + (((block[i + 3] >> 2) or (block[i + 4] << 6) or (block[i + 5] << 14) or (block[i + 6] << 22)) and 67108863)
            h2 = h2 + (((block[i + 6] >> 4) or (block[i + 7] << 4) or (block[i + 8] << 12) or (block[i + 9] << 20)) and 67108863)
            h3 = h3 + (((block[i + 9] >> 6) or (block[i + 10] << 2) or (block[i + 11] << 10) or (block[i + 12] << 18)) and 67108863)
            h4 = h4 + (block[i + 13] or (block[i + 14] << 8) or (block[i + 15] << 16)) + 16777216
            d0 = h0 * r0 + h1 * s4 + h2 * s3 + h3 * s2 + h4 * s1
            d1 = h0 * r1 + h1 * r0 + h2 * s4 + h3 * s3 + h4 * s2 + d0 \ 67108864&
            d2 = h0 * r2 + h1 * r1 + h2 * r0 + h3 * s4 + h4 * s3 + d1 \ 67108864&
            d3 = h0 * r3 + h1 * r2 + h2 * r1 + h3 * r0 + h4 * s4 + d2 \ 67108864&
            d4 = h0 * r4 + h1 * r3 + h2 * r2 + h3 * r1 + h4 * r0 + d3 \ 67108864&
            h0 = (d0 and 67108863&) + (d4 \ 67108864&) * 5&
            h1 = (d1 and 67108863&) + h0 \ 67108864&
            h0 = h0 and 67108863&
            h2 = d2 and 67108863&
            h3 = d3 and 67108863&
            h4 = d4 and 67108863&
        end for
    end for
    ' Once more around, and then h + 5 decides whether h is 2^130 - 5 or more.
    c = h1 \ 67108864& : h1 = h1 and 67108863&
    h2 = h2 + c : c = h2 \ 67108864& : h2 = h2 and 67108863&
    h3 = h3 + c : c = h3 \ 67108864& : h3 = h3 and 67108863&
    h4 = h4 + c : c = h4 \ 67108864& : h4 = h4 and 67108863&
    h0 = h0 + c * 5& : c = h0 \ 67108864& : h0 = h0 and 67108863&
    h1 = h1 + c
    q = (h4 + (h3 + (h2 + (h1 + (h0 + 5&) \ 67108864&) \ 67108864&) \ 67108864&) \ 67108864&) \ 67108864&
    h0 = h0 + q * 5&
    ' Plus the second half of the key, modulo 2^128, byte by byte.
    limbs = [h0, h1, h2, h3, h4]
    out = CreateObject("roByteArray")
    value = 0&
    have = 0
    c = 0&
    limb = 0
    for i = 0 to 15
        if have < 8 and limb < 5
            value = value + limbs[limb] * (1 << have)
            have = have + 26
            limb = limb + 1
        end if
        c = c + (value and 255&) + key[16 + i]
        value = value \ 256&
        have = have - 8
        out.push(toInteger(c and 255&))
        c = c \ 256&
    end for
    return out
end function

' 26 bits of r with the bits taken out that the RFC wants out.
function poly1305Limb(key as object, at as integer, divisor as longinteger, mask as longinteger) as longinteger
    value = key[at] + key[at + 1] * 256& + key[at + 2] * 65536& + key[at + 3] * 16777216&
    return (value \ divisor) and mask
end function

function chachaPolyTag(stream as object, ad as object, sealed as object) as object
    sizes = CreateObject("roByteArray")
    for each size in [ad.Count(), sealed.Count()]
        for i = 1 to 8
            sizes.push(size and 255)
            size = size >> 8
        end for
    end for
    return poly1305(stream, [ad, sealed, sizes])
end function

' The first block of the stream is for the authenticator, and the message starts at the second.
sub chachaPolyMix(stream as object, b as object, size as integer)
    for i = 0 to size - 1
        x = b[i]
        y = stream[64 + i]
        b[i] = (x or y) - (x and y)
    end for
end sub

function chachaPolySeal(key as object, nonce as object, ad as object, plain as object) as object
    size = plain.Count()
    stream = chacha20Stream(key, nonce, 0, 1 + (size + 63) \ 64)
    out = CreateObject("roByteArray")
    out.append(plain)
    chachaPolyMix(stream, out, size)
    out.append(chachaPolyTag(stream, ad, out))
    return out
end function

' invalid when it was not sealed with this key, nonce and associated data.
function chachaPolyOpen(key as object, nonce as object, ad as object, sealed as object) as dynamic
    size = sealed.Count() - 16
    if size < 0 then return invalid
    out = bytesSlice(sealed, 0, size)
    ' The authenticator first: a stranger's bytes cost no more key stream than one block.
    first = chacha20Stream(key, nonce, 0, 1)
    if not bytesEqual(chachaPolyTag(first, ad, out), bytesSlice(sealed, size, 16)) then return invalid
    if size = 0 then return out
    first.append(chacha20Stream(key, nonce, 1, (size + 63) \ 64))
    chachaPolyMix(first, out, size)
    return out
end function

' The nonce of Noise: four zero bytes, and the number in eight, little endian.
function noiseNonce(n as longinteger) as object
    out = bytesNew(12)
    for i = 4 to 11
        out[i] = toInteger(n and 255&)
        n = n \ 256&
    end for
    return out
end function
