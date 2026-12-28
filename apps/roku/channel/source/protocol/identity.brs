' Who this device is (section 3).

' From two private keys of 32 bytes, as they are kept. invalid when what was kept is damaged.
function identityFrom(idSeed as object, staticKey as object) as dynamic
    if idSeed.Count() <> 32 or staticKey.Count() <> 32 then return invalid
    key = ed25519Key(idSeed)
    xpk = x25519Public(staticKey)
    proof = ed25519Sign(key, cborLabelled("contrail static key v1", [xpk]))
    return { key: key, idk: key.public, xsk: staticKey, xpk: xpk, id: deviceId(key.public), proof: proof }
end function

function deviceId(idk as object) as string
    return Left(bytesToBase32(sha256(cborLabelled("contrail device id v1", [idk]))), 20)
end function

function isDeviceId(text as string) as boolean
    return Len(text) = 20 and textIsMadeOf(text, "abcdefghijklmnopqrstuvwxyz234567")
end function

function keyFingerprint(idk as object) as string
    return bytesToBase64Url(sha256(idk))
end function

' Whether idk vouches for xpk.
function proofIsValid(idk as object, xpk as object, proof as object) as boolean
    if xpk.Count() <> 32 then return false
    return ed25519Verify(idk, cborLabelled("contrail static key v1", [xpk]), proof)
end function

' What a device says about itself inside a handshake (section 9.2).
function identityPayload(identity as object) as object
    return cborEncode({ key: identity.idk, proof: identity.proof })
end function

' The idk from a peer's payload, after every check of section 9.2, or invalid. known is what was stored
' about that peer, or invalid: { idk, xpk }, and proof if it has been checked before.
function identityCheck(payload as object, xpk as object, from as string, known as dynamic) as dynamic
    map = cborDecodeMap(payload)
    if map = invalid then return invalid
    if not fieldIs(map, "key", "bytes") or not fieldIs(map, "proof", "bytes") then return invalid
    idk = map["key"]
    if idk.Count() <> 32 then return invalid
    if deviceId(idk) <> from then return invalid
    if known <> invalid
        if not bytesEqual(known.idk, idk) or not bytesEqual(known.xpk, xpk) then return invalid
        ' The same three byte strings have been checked before, and a check takes as long as a key exchange.
        if known.proof <> invalid
            if bytesEqual(known.proof, map["proof"]) then return { idk: idk, proof: known.proof }
        end if
    end if
    if not proofIsValid(idk, xpk, map["proof"]) then return invalid
    return { idk: idk, proof: map["proof"] }
end function

' sig of relay.auth (section 5.2).
function relayAuthSign(key as object, host as string, room as string, role as string, nonce as object) as object
    return ed25519Sign(key, cborLabelled("contrail relay auth v1", [host, room, role, nonce]))
end function
