' Ed25519 of RFC 8032. Roku has a component for it, roDSA, but no document says in which form it takes a key,
' and nobody has tried it here. This one is checked against the vectors.

function pointEncode(p as object) as object
    inverse = feInvert(p.z)
    out = feToBytes(feMul(p.y, inverse))
    if feIsNegative(feMul(p.x, inverse)) then out[31] = out[31] or 128
    return out
end function

' invalid for what is not a point, or not written the one right way.
function pointDecode(b as object) as dynamic
    if b.Count() <> 32 then return invalid
    y = CreateObject("roByteArray")
    y.append(b)
    odd = b[31] >= 128
    y[31] = y[31] and 127
    if not feIsCanonical(y) then return invalid
    y = feFromBytes(y)
    square = feSquare(y)
    ratio = feRootOfRatio(feSub(square, feOne()), feAdd(feMul(square, curveConstants().d), feOne()))
    if not ratio.exact then return invalid
    x = ratio.root
    if odd
        if feIsZero(x) then return invalid
        x = feTight(feNeg(x))
    end if
    return { x: x, y: y, z: feOne(), t: feMul(x, y) }
end function

' What a seed stands for: the scalar, the prefix and the public key. Keep it, since the key costs as much as a signature.
function ed25519Key(seed as object) as object
    h = sha512(seed)
    scalar = bytesSlice(h, 0, 32)
    scalar[0] = scalar[0] and 248
    scalar[31] = (scalar[31] and 63) or 64
    scalar = scalarReduce(scalar)
    return { scalar: scalar, prefix: bytesSlice(h, 32, 32), public: pointEncode(pointSum([scalar], [pointBaseTable()])) }
end function

function ed25519Sign(key as object, message as object) as object
    text = CreateObject("roByteArray")
    text.append(key.prefix)
    text.append(message)
    r = scalarReduce(sha512(text))
    out = pointEncode(pointSum([r], [pointBaseTable()]))
    out.append(scalarMulAdd(ed25519Challenge(out, key.public, message), key.scalar, r))
    return out
end function

function ed25519Challenge(r as object, public as object, message as object) as object
    text = CreateObject("roByteArray")
    for i = 0 to 31
        text.push(r[i])
    end for
    text.append(public)
    text.append(message)
    return scalarReduce(sha512(text))
end function

' Strict, as section 3 of the protocol asks: one encoding for everything, and no key of small order.
function ed25519Verify(public as object, message as object, signature as object) as boolean
    if public.Count() <> 32 or signature.Count() <> 64 then return false
    if not scalarIsCanonical(signature, 32) then return false
    a = pointDecode(public)
    if a = invalid then return false
    if pointIsZero(pointDouble(a, 3)) then return false
    s = bytesSlice(signature, 32, 32)
    k = ed25519Challenge(signature, public, message)
    ' R = s B - k A has to come out byte for byte, so an R with another encoding fails by itself.
    r = pointSum([s, k], [pointBaseTable(), pointTable(pointNeg(a))])
    if pointIsZero(pointDouble(r, 3)) then return false
    return bytesEqual(pointEncode(r), bytesSlice(signature, 0, 32))
end function
