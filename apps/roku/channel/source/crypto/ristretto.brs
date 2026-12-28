' ristretto255 of RFC 9496.

function ristrettoEncode(p as object) as object
    k = curveConstants()
    u1 = feMul(feAdd(p.z, p.y), feSub(p.z, p.y))
    u2 = feMul(p.x, p.y)
    root = feRootOfRatio(feOne(), feMul(u1, feSquare(u2))).root
    den1 = feMul(root, u1)
    den2 = feMul(root, u2)
    inverse = feMul(feMul(den1, den2), p.t)
    if feIsNegative(feMul(p.t, inverse))
        x = feMul(p.y, k.rootMinusOne)
        y = feMul(p.x, k.rootMinusOne)
        den = feMul(den1, k.inverseRootAMinusD)
    else
        x = p.x
        y = p.y
        den = den2
    end if
    if feIsNegative(feMul(x, inverse)) then y = feTight(feNeg(y))
    s = feMul(den, feSub(p.z, y))
    if feIsNegative(s) then s = feNeg(s)
    return feToBytes(s)
end function

' invalid for what no point is written as.
function ristrettoDecode(b as object) as dynamic
    if b.Count() <> 32 then return invalid
    if not feIsCanonical(b) or (b[0] and 1) = 1 then return invalid
    s = feFromBytes(b)
    square = feSquare(s)
    u1 = feSub(feOne(), square)
    u2 = feAdd(feOne(), square)
    u2Squared = feSquare(u2)
    v = feTight(feSub(feNeg(feMul(curveConstants().d, feSquare(u1))), u2Squared))
    ratio = feRootOfRatio(feOne(), feMul(v, u2Squared))
    denX = feMul(ratio.root, u2)
    denY = feMul(feMul(ratio.root, denX), v)
    x = feMul(feAdd(s, s), denX)
    if feIsNegative(x) then x = feTight(feNeg(x))
    y = feMul(u1, denY)
    t = feMul(x, y)
    if not ratio.exact or feIsNegative(t) or feIsZero(y) then return invalid
    return { x: x, y: y, z: feOne(), t: t }
end function

' 64 bytes that look random to a point that does, as "element derivation" has it.
function ristrettoFromHash(b as object) as object
    return pointAdd(ristrettoMap(feFromBytes(b)), pointReady(ristrettoMap(feFromBytes(b, 32))))
end function

function ristrettoMap(t as object) as object
    k = curveConstants()
    r = feMul(k.rootMinusOne, feSquare(t))
    u = feMul(feAdd(r, feOne()), k.oneMinusDSquared)
    minusOne = feTight(feNeg(feOne()))
    v = feMul(feSub(minusOne, feMul(r, k.d)), feAdd(r, k.d))
    ratio = feRootOfRatio(u, v)
    s = ratio.root
    c = minusOne
    if not ratio.exact
        s = feMul(s, t)
        if not feIsNegative(s) then s = feTight(feNeg(s))
        c = r
    end if
    n = feSub(feMul(feMul(c, feSub(r, feOne())), k.dMinusOneSquared), v)
    square = feSquare(s)
    w0 = feMul(feAdd(s, s), v)
    w1 = feMul(n, k.rootAdMinusOne)
    w2 = feSub(feOne(), square)
    w3 = feAdd(feOne(), square)
    return { x: feMul(w0, w3), y: feMul(w2, w1), z: feMul(w1, w3), t: feMul(w0, w2) }
end function
