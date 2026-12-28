' Envelopes (section 4) and messages (section 10.1).

' { v, from, to, type, seq, ch, body } with ch invalid when it is absent, or invalid.
function envelopeDecode(b as object) as dynamic
    if b.Count() > 65536 then return invalid
    map = cborDecodeMap(b)
    if map = invalid then return invalid
    if not fieldIs(map, "v", "uint") or not fieldIs(map, "seq", "uint") then return invalid
    if not fieldIs(map, "from", "text") or not fieldIs(map, "to", "text") or not fieldIs(map, "type", "text") then return invalid
    if not fieldIs(map, "body", "bytes") or not fieldMayBe(map, "ch", "bytes") then return invalid
    ch = map["ch"]
    if ch <> invalid
        if ch.Count() <> 16 then return invalid
    end if
    return { v: map["v"], from: map["from"], to: map["to"], type: map["type"], seq: map["seq"], ch: ch, body: map["body"] }
end function

function envelopeEncode(envelope as object) as object
    return cborEncode({ v: envelope.v, from: envelope.from, to: envelope.to, type: envelope.type, seq: envelope.seq, ch: envelope.ch, body: envelope.body })
end function

' { type, id, re, body } with id and re invalid when they are absent, or invalid. body is a CBOR map.
function messageDecode(b as object) as dynamic
    map = cborDecodeMap(b)
    if map = invalid then return invalid
    if not fieldIs(map, "type", "text") or not fieldIs(map, "body", "map") then return invalid
    if not fieldMayBe(map, "id", "uint") or not fieldMayBe(map, "re", "uint") then return invalid
    return { type: map["type"], id: map["id"], re: map["re"], body: map["body"] }
end function

function messageEncode(message as object) as object
    return cborEncode({ type: message.type, id: message.id, re: message.re, body: message.body })
end function
