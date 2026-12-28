' X25519 of RFC 7748, as a Montgomery ladder.
'
' Every step does the same work for a 0 and a 1. The interpreter underneath does not promise that this
' takes the same time, so timing is a side channel that this file narrows and does not close.

function x25519Base() as object
    b = bytesNew(32)
    b[0] = 9
    return b
end function

function x25519Public(secret as object) as object
    return x25519(secret, x25519Base())
end function

' 32 bytes, all zero for a point of small order. Whoever calls has to refuse that.
function x25519(secret as object, point as object) as object
    k = CreateObject("roByteArray")
    k.append(secret)
    k[0] = k[0] and 248
    k[31] = (k[31] and 127) or 64

    x1 = feFromBytes(point)
    ' x2, z2 and x3, z3: the points n and n + 1 times.
    xs = [feOne(), x1]
    zs = [feZero(), feOne()]
    last = 0
    for t = 254 to 0 step -1
        bit = (k[t \ 8] >> (t and 7)) and 1
        i = (bit + last) and 1
        last = bit
        x2 = xs[i] : x3 = xs[1 - i]
        z2 = zs[i] : z3 = zs[1 - i]
        a = feAdd(x2, z2)
        b = feSub(x2, z2)
        aa = feSquare(a)
        bb = feSquare(b)
        e = feSub(aa, bb)
        da = feMul(feSub(x3, z3), a)
        cb = feMul(feAdd(x3, z3), b)
        xs = [feMul(aa, bb), feSquare(feAdd(da, cb))]
        zs = [feMul(e, feAdd(aa, feSmall(e, 121665&))), feMul(x1, feSquare(feSub(da, cb)))]
    end for
    return feToBytes(feMul(xs[last], feInvert(zs[last])))
end function
