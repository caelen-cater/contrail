function sha256(b as object) as object
    return hashWith("sha256", b)
end function

function sha512(b as object) as object
    return hashWith("sha512", b)
end function

function hashWith(name as string, b as object) as object
    digest = CreateObject("roEVPDigest")
    digest.Setup(name)
    return bytesFromHex(digest.Process(b))
end function

function hmacSha256(key as object, b as object) as object
    hmac = CreateObject("roHMAC")
    ' OpenSSL takes an empty key for "the key from before", so an empty key is written out. HMAC pads it anyway.
    if key.Count() = 0 then key = bytesNew(64)
    hmac.Setup("sha256", key)
    ' Process gives back an object that belongs to the component. The copy is ours.
    out = CreateObject("roByteArray")
    out.append(hmac.Process(b))
    return out
end function

' HKDF of RFC 5869, for at most 32 bytes.
function hkdfSha256(ikm as object, salt as object, info as object, size as integer) as object
    block = CreateObject("roByteArray")
    block.append(info)
    block.push(1)
    return bytesSlice(hmacSha256(hmacSha256(salt, ikm), block), 0, size)
end function
