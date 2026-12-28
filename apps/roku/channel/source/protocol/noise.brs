' Noise, revision 34: XXpsk0 for a first contact and IK for devices that know each other, both with X25519,
' ChaCha20-Poly1305 and SHA-256 (section 9).

function noisePrologue(p as string, sender as string, receiver as string, ch as object) as object
    return cborLabelled("contrail noise v1", [p, sender, receiver, ch])
end function

' A handshake that has not begun. Keys are { secret, public }. s is this side's static key, and rs the public
' half of the other's, if it is known. e is for this handshake only, and can be set as late as before the
' first noiseWrite. Gives invalid when p or psk is not usable.
function noiseStart(p as string, initiator as boolean, prologue as object, s as object, e as dynamic, rs as dynamic, psk as dynamic) as dynamic
    if p = "ik"
        name = "Noise_IK_25519_ChaChaPoly_SHA256"
        steps = [["e", "es", "s", "ss"], ["e", "ee", "se"]]
    else if (p = "qr" or p = "code") and psk <> invalid
        if psk.Count() <> 32 then return invalid
        name = "Noise_XXpsk0_25519_ChaChaPoly_SHA256"
        steps = [["psk", "e"], ["e", "ee", "s", "es"], ["s", "se"]]
    else
        return invalid
    end if
    h = bytesFromText(name)
    if h.Count() > 32
        h = sha256(h)
    else
        while h.Count() < 32
            h.push(0)
        end while
    end if
    noise = { initiator: initiator, steps: steps, at: 0, ck: h, h: h, k: invalid, n: 0&, s: s, e: e, rs: rs, re: invalid, psk: psk, failed: false }
    noiseMixHash(noise, prologue)
    if p = "ik"
        if initiator then noiseMixHash(noise, rs) else noiseMixHash(noise, s.public)
    end if
    return noise
end function

sub noiseMixHash(noise as object, b as object)
    text = CreateObject("roByteArray")
    text.append(noise.h)
    text.append(b)
    noise.h = sha256(text)
end sub

' The first count blocks of HKDF with the chaining key, as Noise has it.
function noiseHkdf(ck as object, ikm as object, count as integer) as object
    key = hmacSha256(ck, ikm)
    out = []
    last = CreateObject("roByteArray")
    for i = 1 to count
        text = CreateObject("roByteArray")
        text.append(last)
        text.push(i)
        last = hmacSha256(key, text)
        out.push(last)
    end for
    return out
end function

sub noiseMixKey(noise as object, ikm as object)
    out = noiseHkdf(noise.ck, ikm, 2)
    noise.ck = out[0]
    noise.k = out[1]
    noise.n = 0&
end sub

' A key exchange that ends the handshake when its result is all zero (section 3).
sub noiseMixDh(noise as object, secret as object, public as object)
    shared = x25519(secret, public)
    if bytesAreZero(shared) then noise.failed = true
    noiseMixKey(noise, shared)
end sub

function noiseSeal(noise as object, plain as object) as object
    out = plain
    if noise.k <> invalid
        out = chachaPolySeal(noise.k, noiseNonce(noise.n), noise.h, plain)
        noise.n = noise.n + 1&
    end if
    noiseMixHash(noise, out)
    return out
end function

function noiseOpen(noise as object, sealed as object) as dynamic
    out = sealed
    if noise.k <> invalid
        out = chachaPolyOpen(noise.k, noiseNonce(noise.n), noise.h, sealed)
        if out = invalid then return invalid
        noise.n = noise.n + 1&
    end if
    noiseMixHash(noise, sealed)
    return out
end function

' The tokens that are the same whether a message is written or read.
sub noiseToken(noise as object, token as string)
    if token = "psk"
        out = noiseHkdf(noise.ck, noise.psk, 3)
        noise.ck = out[0]
        noiseMixHash(noise, out[1])
        noise.k = out[2]
        noise.n = 0&
    else if token = "ee"
        noiseMixDh(noise, noise.e.secret, noise.re)
    else if token = "ss"
        noiseMixDh(noise, noise.s.secret, noise.rs)
    else if (token = "es") = noise.initiator
        noiseMixDh(noise, noise.e.secret, noise.rs)
    else
        noiseMixDh(noise, noise.s.secret, noise.re)
    end if
end sub

' The next handshake message, with a payload that may be empty.
function noiseWrite(noise as object, payload as object) as object
    out = CreateObject("roByteArray")
    for each token in noise.steps[noise.at]
        if token = "e"
            out.append(noise.e.public)
            noiseMixHash(noise, noise.e.public)
            if noise.psk <> invalid then noiseMixKey(noise, noise.e.public)
        else if token = "s"
            out.append(noiseSeal(noise, noise.s.public))
        else
            noiseToken(noise, token)
        end if
    end for
    out.append(noiseSeal(noise, payload))
    noise.at = noise.at + 1
    return out
end function

' The payload of the other side's message, or invalid. After invalid the handshake is of no more use.
function noiseRead(noise as object, message as object) as dynamic
    at = 0
    for each token in noise.steps[noise.at]
        if token = "e"
            if message.Count() < at + 32 then return invalid
            noise.re = bytesSlice(message, at, 32)
            at = at + 32
            noiseMixHash(noise, noise.re)
            if noise.psk <> invalid then noiseMixKey(noise, noise.re)
        else if token = "s"
            if message.Count() < at + 48 then return invalid
            noise.rs = noiseOpen(noise, bytesSlice(message, at, 48))
            at = at + 48
            if noise.rs = invalid then return invalid
        else
            noiseToken(noise, token)
            if noise.failed then return invalid
        end if
    end for
    noise.at = noise.at + 1
    return noiseOpen(noise, bytesSlice(message, at, message.Count() - at))
end function

function noiseIsDone(noise as object) as boolean
    return noise.at = noise.steps.Count() and not noise.failed
end function

' The two keys of a finished handshake, and the numbers of section 9.4.
function noiseTransport(noise as object) as object
    keys = noiseHkdf(noise.ck, CreateObject("roByteArray"), 2)
    if noise.initiator then return { sendKey: keys[0], receiveKey: keys[1], nextSeq: 0&, highest: -1& }
    return { sendKey: keys[1], receiveKey: keys[0], nextSeq: 0&, highest: -1& }
end function

' { seq, body }
function transportSeal(transport as object, plain as object) as object
    seq = transport.nextSeq
    transport.nextSeq = seq + 1&
    return { seq: seq, body: chachaPolySeal(transport.sendKey, noiseNonce(seq), CreateObject("roByteArray"), plain) }
end function

' The plaintext, or invalid for what does not decrypt or is not newer than everything before.
function transportOpen(transport as object, seq as longinteger, sealed as object) as dynamic
    if seq <= transport.highest then return invalid
    plain = chachaPolyOpen(transport.receiveKey, noiseNonce(seq), CreateObject("roByteArray"), sealed)
    if plain <> invalid then transport.highest = seq
    return plain
end function
