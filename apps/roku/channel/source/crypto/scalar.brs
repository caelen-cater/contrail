' Arithmetic modulo the order of the group, L = 2^252 + 27742317777372353535851937790883648493.
' A scalar in here is nine limbs of 28 bits, so that 2^252 is exactly where the tenth would begin.

' (a * b + c) mod L. The three are byte strings, little endian, of any length for a.
function scalarMulAdd(a as object, b as object, c as object) as object
    lb = scalarLimbs(scalarReduce(b))
    sum = [0&, 0&, 0&, 0&, 0&, 0&, 0&, 0&, 0&]
    ' Two bytes of a at a time, from the top.
    for i = (a.Count() - 1) \ 2 to 0 step -1
        piece = 1& * a[2 * i]
        if 2 * i + 1 < a.Count() then piece = piece + 256& * a[2 * i + 1]
        for j = 0 to 8
            sum[j] = sum[j] * 65536& + piece * lb[j]
        end for
        sum = scalarFold(sum)
    end for
    lc = scalarLimbs(scalarReduce(c))
    for j = 0 to 8
        sum[j] = sum[j] + lc[j]
    end for
    return scalarBytes(scalarFold(sum))
end function

' A byte string of any length, little endian, mod L: 32 bytes.
function scalarReduce(a as object) as object
    sum = [0&, 0&, 0&, 0&, 0&, 0&, 0&, 0&, 0&]
    for i = (a.Count() - 1) \ 2 to 0 step -1
        piece = 1& * a[2 * i]
        if 2 * i + 1 < a.Count() then piece = piece + 256& * a[2 * i + 1]
        for j = 0 to 8
            sum[j] = sum[j] * 65536&
        end for
        sum[0] = sum[0] + piece
        sum = scalarFold(sum)
    end for
    return scalarBytes(sum)
end function

' Limbs of up to 2^45 to limbs of 28 bits and a value below 2^253, the same mod L.
function scalarFold(sum as object) as object
    carry = 0&
    for j = 0 to 8
        x = sum[j] + carry
        sum[j] = x and 268435455&
        carry = x \ 268435456&
    end for
    ' What is above 2^252 is so many times 2^252 = L - low. Taking that times low away can go below zero,
    ' so one L is added, and 2^46 in each limb keeps "\" away from negative numbers.
    low = [217437165&, 19280293&, 127719000&, 262007343&, 5342&, 0&, 0&, 0&, 0&]
    borrow = 0&
    for j = 0 to 8
        x = sum[j] + low[j] - carry * low[j] + borrow + 70368744177664&
        sum[j] = x and 268435455&
        borrow = x \ 268435456& - 262144&
    end for
    ' The 2^252 of that one L.
    sum[8] = sum[8] + (borrow + 1&) * 268435456&
    return sum
end function

function scalarLimbs(b as object) as object
    limbs = []
    for i = 0 to 8
        at = i * 28
        byte = at \ 8
        value = 0&
        factor = 1&
        for j = byte to byte + 4
            if j < 32 then value = value + b[j] * factor
            factor = factor * 256&
        end for
        if (at and 7) = 4 then value = value \ 16&
        limbs.push(value and 268435455&)
    end for
    return limbs
end function

' The one encoding below L.
function scalarBytes(sum as object) as object
    order = [217437165&, 19280293&, 127719000&, 262007343&, 5342&, 0&, 0&, 0&, 268435456&]
    ' Below 2^253, so below 2 L, with the top limb standing in for two.
    less = []
    borrow = 0&
    for j = 0 to 8
        x = sum[j] - order[j] + borrow + 1073741824&
        less.push(x and 268435455&)
        borrow = x \ 268435456& - 4&
        if j = 8 then less[8] = x - 1073741824&
    end for
    if less[8] >= 0& then sum = less
    out = CreateObject("roByteArray")
    value = 0&
    have = 0
    limb = 0
    for i = 0 to 31
        if have < 8 and limb < 9
            value = value + sum[limb] * (1 << have)
            have = have + 28
            limb = limb + 1
        end if
        out.push(toInteger(value and 255&))
        value = value \ 256&
        have = have - 8
    end for
    return out
end function

function scalarIsCanonical(b as object, start = 0 as integer) as boolean
    order = bytesFromHex("edd3f55c1a631258d69cf7a2def9de1400000000000000000000000000000010")
    for i = 31 to 0 step -1
        if b[start + i] < order[i] then return true
        if b[start + i] > order[i] then return false
    end for
    return false
end function

' A random one. 251 bits are below L without a second look, and no less secret.
function scalarRandom() as object
    b = randomBytes(32)
    b[31] = b[31] and 7
    return b
end function
