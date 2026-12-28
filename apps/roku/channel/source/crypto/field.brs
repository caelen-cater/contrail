' Arithmetic modulo p = 2^255 - 19.
'
' An element is an array of ten LongIntegers of 26, 25, 26, 25... bits, lowest first, never negative.
' Three rules keep every intermediate value below 2^63:
'   - what feMul, feSquare, feSmall and feFromBytes return is tight: each limb has at most a few bits too many
'   - feSub takes a tight right side, feSubLoose takes the sum of two tight elements there
'   - the operands of feMul may be sums and differences. Write how many times a tight element each can be:
'     feAdd adds them up, feSub adds 2 and feSubLoose adds 4. The product of the two must stay below 16
'
' Nothing here shifts a LongInteger. Roku documents its shifts for 32 bits only, and an interpreter that
' cuts a LongInteger to 32 bits first would look right in small tests. "\" is exact on 64 bits.

function feZero() as object
    return [0&, 0&, 0&, 0&, 0&, 0&, 0&, 0&, 0&, 0&]
end function

function feOne() as object
    return [1&, 0&, 0&, 0&, 0&, 0&, 0&, 0&, 0&, 0&]
end function

function feAdd(f as object, g as object) as object
    return [f[0] + g[0], f[1] + g[1], f[2] + g[2], f[3] + g[3], f[4] + g[4], f[5] + g[5], f[6] + g[6], f[7] + g[7], f[8] + g[8], f[9] + g[9]]
end function

' f - g + 2p
function feSub(f as object, g as object) as object
    return [f[0] - g[0] + 134217690&, f[1] - g[1] + 67108862&, f[2] - g[2] + 134217726&, f[3] - g[3] + 67108862&, f[4] - g[4] + 134217726&, f[5] - g[5] + 67108862&, f[6] - g[6] + 134217726&, f[7] - g[7] + 67108862&, f[8] - g[8] + 134217726&, f[9] - g[9] + 67108862&]
end function

' f - g + 4p
function feSubLoose(f as object, g as object) as object
    return [f[0] - g[0] + 268435380&, f[1] - g[1] + 134217724&, f[2] - g[2] + 268435452&, f[3] - g[3] + 134217724&, f[4] - g[4] + 268435452&, f[5] - g[5] + 134217724&, f[6] - g[6] + 268435452&, f[7] - g[7] + 134217724&, f[8] - g[8] + 268435452&, f[9] - g[9] + 134217724&]
end function

function feNeg(f as object) as object
    return [134217690& - f[0], 67108862& - f[1], 134217726& - f[2], 67108862& - f[3], 134217726& - f[4], 67108862& - f[5], 134217726& - f[6], 67108862& - f[7], 134217726& - f[8], 67108862& - f[9]]
end function

function feMul(f as object, g as object) as object
    f0 = f[0] : f1 = f[1] : f2 = f[2] : f3 = f[3] : f4 = f[4]
    f5 = f[5] : f6 = f[6] : f7 = f[7] : f8 = f[8] : f9 = f[9]
    g0 = g[0] : g1 = g[1] : g2 = g[2] : g3 = g[3] : g4 = g[4]
    g5 = g[5] : g6 = g[6] : g7 = g[7] : g8 = g[8] : g9 = g[9]
    ' d: twice, because two odd limbs meet half a bit too low each. w: 19 times, because 2^255 is 19.
    d1 = f1 + f1 : d3 = f3 + f3 : d5 = f5 + f5 : d7 = f7 + f7 : d9 = f9 + f9
    w1 = g1 * 19& : w2 = g2 * 19& : w3 = g3 * 19& : w4 = g4 * 19& : w5 = g5 * 19&
    w6 = g6 * 19& : w7 = g7 * 19& : w8 = g8 * 19& : w9 = g9 * 19&

    h0 = f0 * g0 + d1 * w9 + f2 * w8 + d3 * w7 + f4 * w6 + d5 * w5 + f6 * w4 + d7 * w3 + f8 * w2 + d9 * w1
    c = h0 \ 67108864&
    h1 = c + f0 * g1 + f1 * g0 + f2 * w9 + f3 * w8 + f4 * w7 + f5 * w6 + f6 * w5 + f7 * w4 + f8 * w3 + f9 * w2
    c = h1 \ 33554432&
    h2 = c + f0 * g2 + d1 * g1 + f2 * g0 + d3 * w9 + f4 * w8 + d5 * w7 + f6 * w6 + d7 * w5 + f8 * w4 + d9 * w3
    c = h2 \ 67108864&
    h3 = c + f0 * g3 + f1 * g2 + f2 * g1 + f3 * g0 + f4 * w9 + f5 * w8 + f6 * w7 + f7 * w6 + f8 * w5 + f9 * w4
    c = h3 \ 33554432&
    h4 = c + f0 * g4 + d1 * g3 + f2 * g2 + d3 * g1 + f4 * g0 + d5 * w9 + f6 * w8 + d7 * w7 + f8 * w6 + d9 * w5
    c = h4 \ 67108864&
    h5 = c + f0 * g5 + f1 * g4 + f2 * g3 + f3 * g2 + f4 * g1 + f5 * g0 + f6 * w9 + f7 * w8 + f8 * w7 + f9 * w6
    c = h5 \ 33554432&
    h6 = c + f0 * g6 + d1 * g5 + f2 * g4 + d3 * g3 + f4 * g2 + d5 * g1 + f6 * g0 + d7 * w9 + f8 * w8 + d9 * w7
    c = h6 \ 67108864&
    h7 = c + f0 * g7 + f1 * g6 + f2 * g5 + f3 * g4 + f4 * g3 + f5 * g2 + f6 * g1 + f7 * g0 + f8 * w9 + f9 * w8
    c = h7 \ 33554432&
    h8 = c + f0 * g8 + d1 * g7 + f2 * g6 + d3 * g5 + f4 * g4 + d5 * g3 + f6 * g2 + d7 * g1 + f8 * g0 + d9 * w9
    c = h8 \ 67108864&
    h9 = c + f0 * g9 + f1 * g8 + f2 * g7 + f3 * g6 + f4 * g5 + f5 * g4 + f6 * g3 + f7 * g2 + f8 * g1 + f9 * g0
    h0 = (h0 and 67108863&) + (h9 \ 33554432&) * 19&
    return [h0 and 67108863&, (h1 and 33554431&) + h0 \ 67108864&, h2 and 67108863&, h3 and 33554431&, h4 and 67108863&, h5 and 33554431&, h6 and 67108863&, h7 and 33554431&, h8 and 67108863&, h9 and 33554431&]
end function

' f squared n times in a row. The loop is in here because reading and building the arrays costs a tenth of it.
function feSquare(f as object, n = 1 as integer) as object
    h0 = f[0] : h1 = f[1] : h2 = f[2] : h3 = f[3] : h4 = f[4]
    h5 = f[5] : h6 = f[6] : h7 = f[7] : h8 = f[8] : h9 = f[9]
    for i = 1 to n
        f0 = h0 : f1 = h1 : f2 = h2 : f3 = h3 : f4 = h4
        f5 = h5 : f6 = h6 : f7 = h7 : f8 = h8 : f9 = h9
        d0 = f0 + f0 : d1 = f1 + f1 : d2 = f2 + f2 : d3 = f3 + f3 : d4 = f4 + f4
        d5 = f5 + f5 : d6 = f6 + f6 : d7 = f7 + f7
        w5 = f5 * 19& : w6 = f6 * 19& : w7 = f7 * 38& : w8 = f8 * 19& : w9 = f9 * 38&

        h0 = f0 * f0 + d1 * w9 + d2 * w8 + d3 * w7 + d4 * w6 + d5 * w5
        c = h0 \ 67108864&
        h1 = c + d0 * f1 + f2 * w9 + d3 * w8 + f4 * w7 + d5 * w6
        c = h1 \ 33554432&
        h2 = c + d0 * f2 + d1 * f1 + d3 * w9 + d4 * w8 + d5 * w7 + f6 * w6
        c = h2 \ 67108864&
        h3 = c + d0 * f3 + d1 * f2 + f4 * w9 + d5 * w8 + f6 * w7
        c = h3 \ 33554432&
        h4 = c + d0 * f4 + d1 * d3 + f2 * f2 + d5 * w9 + d6 * w8 + f7 * w7
        c = h4 \ 67108864&
        h5 = c + d0 * f5 + d1 * f4 + d2 * f3 + f6 * w9 + d7 * w8
        c = h5 \ 33554432&
        h6 = c + d0 * f6 + d1 * d5 + d2 * f4 + d3 * f3 + d7 * w9 + f8 * w8
        c = h6 \ 67108864&
        h7 = c + d0 * f7 + d1 * f6 + d2 * f5 + d3 * f4 + f8 * w9
        c = h7 \ 33554432&
        h8 = c + d0 * f8 + d1 * d7 + d2 * f6 + d3 * d5 + f4 * f4 + f9 * w9
        c = h8 \ 67108864&
        h9 = c + d0 * f9 + d1 * f8 + d2 * f7 + d3 * f6 + d4 * f5
        h0 = (h0 and 67108863&) + (h9 \ 33554432&) * 19&
        h1 = (h1 and 33554431&) + h0 \ 67108864&
        h0 = h0 and 67108863& : h2 = h2 and 67108863& : h3 = h3 and 33554431& : h4 = h4 and 67108863&
        h5 = h5 and 33554431& : h6 = h6 and 67108863& : h7 = h7 and 33554431& : h8 = h8 and 67108863& : h9 = h9 and 33554431&
    end for
    return [h0, h1, h2, h3, h4, h5, h6, h7, h8, h9]
end function

' f times a small whole number, up to 2^20.
function feSmall(f as object, k as longinteger) as object
    h = [0&, 0&, 0&, 0&, 0&, 0&, 0&, 0&, 0&, 0&]
    c = 0&
    for i = 0 to 8 step 2
        x = f[i] * k + c
        h[i] = x and 67108863&
        x = f[i + 1] * k + x \ 67108864&
        h[i + 1] = x and 33554431&
        c = x \ 33554432&
    end for
    x = h[0] + c * 19&
    h[0] = x and 67108863&
    h[1] = h[1] + x \ 67108864&
    return h
end function

' f ^ (2^250 - 1), and f ^ 11 on the way. Both exponents below begin like this.
function fePow250(f as object) as object
    f2 = feSquare(f)
    f9 = feMul(feSquare(f2, 2), f)
    f11 = feMul(f9, f2)
    a5 = feMul(feSquare(f11), f9)
    a10 = feMul(feSquare(a5, 5), a5)
    a20 = feMul(feSquare(a10, 10), a10)
    a40 = feMul(feSquare(a20, 20), a20)
    a50 = feMul(feSquare(a40, 10), a10)
    a100 = feMul(feSquare(a50, 50), a50)
    a200 = feMul(feSquare(a100, 100), a100)
    return { p250: feMul(feSquare(a200, 50), a50), p11: f11 }
end function

' 1 / f, or 0 for 0.
function feInvert(f as object) as object
    p = fePow250(f)
    return feMul(feSquare(p.p250, 5), p.p11)
end function

' f ^ ((p - 5) / 8)
function fePowRoot(f as object) as object
    return feMul(feSquare(fePow250(f).p250, 2), f)
end function

' 32 bytes from start, little endian. The top bit is not looked at.
function feFromBytes(b as object, start = 0 as integer) as object
    h = []
    at = start * 8
    for i = 0 to 9
        size = 26 - (i and 1)
        value = 0&
        factor = 1&
        byte = at \ 8
        skip = at mod 8
        ' At most 26 + 7 bits, so five bytes.
        for j = byte to byte + 4
            if j - start < 32 then value = value + b[j] * factor
            factor = factor * 256&
        end for
        value = value \ (1& * (1 << skip))
        if size = 26 then h.push(value and 67108863&) else h.push(value and 33554431&)
        at = at + size
    end for
    return h
end function

' The one encoding of f below p, 32 bytes.
function feToBytes(f as object) as object
    h = []
    h.append(f)
    ' Twice around brings any sum or difference below 2^255.
    for turn = 1 to 2
        c = 0&
        for i = 0 to 8 step 2
            x = h[i] + c
            h[i] = x and 67108863&
            x = h[i + 1] + x \ 67108864&
            h[i + 1] = x and 33554431&
            c = x \ 33554432&
        end for
        h[0] = h[0] + c * 19&
    end for
    ' q is 1 when h is p or more: then h + 19 reaches 2^255.
    q = (h[0] + 19&) \ 67108864&
    for i = 1 to 9
        if (i and 1) = 1 then q = (h[i] + q) \ 33554432& else q = (h[i] + q) \ 67108864&
    end for
    h[0] = h[0] + 19& * q

    out = CreateObject("roByteArray")
    out[31] = 0
    value = 0&
    have = 0
    at = 0
    c = 0&
    for i = 0 to 9
        x = h[i] + c
        if (i and 1) = 1
            limb = x and 33554431&
            c = x \ 33554432&
            size = 25
        else
            limb = x and 67108863&
            c = x \ 67108864&
            size = 26
        end if
        value = value + limb * (1 << have)
        have = have + size
        while have >= 8
            out[at] = toInteger(value and 255&)
            value = value \ 256&
            have = have - 8
            at = at + 1
        end while
    end for
    out[at] = toInteger(value and 255&)
    return out
end function

function feIsZero(f as object) as boolean
    return bytesAreZero(feToBytes(f))
end function

' "Negative" as RFC 8032 and RFC 9496 have it: the encoding is odd.
function feIsNegative(f as object) as boolean
    return (feToBytes(f)[0] and 1) = 1
end function

function feEqual(f as object, g as object) as boolean
    return bytesEqual(feToBytes(f), feToBytes(g))
end function

' Whether 32 bytes are an encoding that feToBytes can give.
function feIsCanonical(b as object, start = 0 as integer) as boolean
    if b[start + 31] < 127 then return true
    if b[start + 31] > 127 then return false
    for i = start + 1 to start + 30
        if b[i] <> 255 then return true
    end for
    return b[start] < 237
end function
